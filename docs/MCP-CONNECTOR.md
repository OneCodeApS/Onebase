# End-user MCP connector

The end-user MCP connector lets the people who use your app connect Claude to it.
Each person signs in with their Microsoft account and can then ask Claude to call
tools you have chosen. A tool is one of the project's edge functions, and it runs
as that person, with the rights they already have in the app.

It is not the operator MCP server at `/mcp/v1` (personal access tokens, database
and function administration; see [`MCP-PLAN.md`](./MCP-PLAN.md)). The connector
lives at `/mcp/v1/user`, accepts only its own tokens, and offers nothing but the
edge functions you mark as tools. How a connection works, the full list of its
routes and the lifetime of every token are under
[Reference](#reference-how-a-connection-works) at the end.

**It is off by default.** It counts as on only when all three of these hold:

1. the `mcp_connector` settings row is enabled and complete (see
   [Enabling it](#enabling-it));
2. the Microsoft provider is enabled (Authentication → Auth providers);
3. the installation has a public base URL: `AUTH_REDIRECT_BASE_URL` if it is set,
   otherwise `API_PUBLIC_URL`. Under the bundled `docker-compose.yml`,
   `API_PUBLIC_URL` always has a value (it defaults to `http://api.localhost`), so
   in practice this condition never switches the connector off. What matters is
   that the value is your real public API URL; see [Prerequisites](#prerequisites).

While any of them is missing, every connector route answers 404 for every HTTP
method, and the Microsoft callback handles every sign-in exactly as before.
The connector itself does not report which condition is missing. From 2.19.0 the
Status card on the dashboard page names the first one (see
[The settings row](#the-settings-row)); [Troubleshooting](#troubleshooting) shows
how to check by hand. The dashboard keeps the result of this check for at most 5
seconds, so a change to the settings row or to the provider takes effect within 5
seconds, without a restart.

## Prerequisites

- **Onebase 2.18.0 or later, with migration `0036_mcp_connector.sql` applied.**
  Apply it with the usual loop in [`OPERATIONS.md`](./OPERATIONS.md) → "Apply the
  migrations". It adds the `auth.mcp_connections` table, the `mcp` column on
  `_dashboard.functions` and the two rate-limit rows. With the setting on and the
  migration missing, the authorize endpoint answers 404 and nobody can connect.

  An installation that runs 2.18.0 without the migration otherwise works as
  before, but Postgres logs one `ERROR` line for each operator `get_function` call
  (`column "mcp" does not exist`), for each `deploy_function` call that passes
  `mcp` (`column "mcp" of relation "functions" does not exist`; the function itself
  is saved), and for each run of the maintenance sweep
  (`relation "auth.mcp_connections" does not exist`). The sweep runs 30 seconds
  after a dashboard replica becomes the scheduler leader and then every 24 hours.
  The dashboard handles these errors; only log-based alerting sees them. They stop
  once the migration is applied.

- **The Microsoft provider, configured and enabled.** Normal Microsoft sign-in must
  already work: client ID, client secret and tenant under Authentication → Auth
  providers (or the `MICROSOFT_*` environment variables), and
  `<API_PUBLIC_URL>/auth/v1/microsoft/callback` (or the same path under
  `AUTH_REDIRECT_BASE_URL`, which wins when both are set) registered as the
  redirect URI in Entra. The connector
  reuses that registration and that redirect URI. If the provider is switched off,
  the connector is off too.

- **`API_PUBLIC_URL` is the real public URL of your API host.** The connector
  builds every address it gives Claude from it (or from `AUTH_REDIRECT_BASE_URL`
  when that is set). Because the bundled compose file gives it a default, a missing
  value does not turn the connector off; a wrong value shows up in
  [Check that it is on](#check-that-it-is-on) as a `resource` that is not your API
  host's address. The examples below use `https://api.example.com`.

- **The API host routes `/mcp/v1*` and `/auth/v1/*` to the dashboard.** The bundled
  `caddy/Caddyfile` does both. The HTTP-only Caddyfile in
  [`DEPLOY.md`](./DEPLOY.md) → "HTTP-only internal Caddyfile" routes `/auth/v1/*`
  but has no `/mcp/v1*` block. On an installation built from it, add this block to
  the API host's site, next to the `/auth/v1/*` block (keep it on several lines,
  as `DEPLOY.md` explains):

  ```
      handle /mcp/v1* {
          import dashboard_lb
      }
  ```

  Then restart Caddy:

  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml restart caddy
  ```

  If you later regenerate the Caddyfile from `DEPLOY.md`, add the block again.

## Enabling it

### Who can connect

Read this before you fill in `allowed_tenant_ids`.

At sign-in, the connector checks:

- **The Microsoft account must belong to a tenant in `allowed_tenant_ids`.** This
  is checked first, against the `tid` claim of the Microsoft sign-in.
- **The account must match an existing user of the project**, the same way the
  regular Microsoft sign-in matches: first by an existing link between the
  Microsoft account and a user (`auth.identities`, provider `microsoft`), and
  otherwise by email address, compared without regard to case. The address is the
  sign-in's `email` claim, or `preferred_username`, or `upn`.
- **The user must not be disabled.** The connector never creates a user.

As soon as these checks pass, before the person chooses Allow or Deny on the
consent page, the Microsoft account is linked to the user, as the regular sign-in
does.

**These checks do not limit the connector to a hand-picked list of people.** The
regular Microsoft sign-in (`/auth/v1/microsoft/start` and its callback) creates a
project user for every Microsoft account that completes it and has no user yet.
It checks neither `allowed_tenant_ids` nor the "Allow new signups" switch on
Authentication → Auth providers (that switch applies to `/auth/v1/signup` and
magic links, although the page says it affects every provider). Anyone can open
`/auth/v1/microsoft/start` directly, without an app around it. So, in effect, every
account in an allowed tenant that Microsoft lets complete the sign-in can connect:
it signs in the regular way once, gets a user, and then connects.

**So `allowed_tenant_ids` must list only your own tenant or tenants.** Inside an
allowed tenant, any account whose address matches one of your users connects as
that user. The administrators of a tenant decide which addresses its accounts
carry, so allowing a tenant you do not control lets its administrators connect as
any of your users whose address they choose to give an account.

The Microsoft provider's own tenant setting decides who can reach the Microsoft
sign-in at all. If it is your tenant ID, only your tenant's accounts get that far.
If it is `common` or `organizations`, accounts from other tenants get there too,
and `allowed_tenant_ids` is the check that stops them.

To narrow who can connect:

- **In Entra, require user assignment** on the enterprise application of the
  Microsoft provider's app registration, and assign only the people who should be
  able to sign in. Microsoft then refuses everyone else in that tenant, at the
  regular sign-in and at the connector alike. The setting applies only to sign-ins
  in the tenant whose enterprise application has it: with several allowed tenants,
  each one needs it. When the Microsoft provider's tenant is `common` or
  `organizations`, accounts from other tenants still complete the regular sign-in
  and get a project user (the connector still refuses them by tenant). This is
  configured on Microsoft's side and has not been tested with Onebase.
- **Disable users in Onebase** who should not connect (Authentication → End
  users). A disabled user can neither sign in nor connect, and the regular sign-in
  does not create a second user for an address that already has one.
- **Above all, decide access inside the tools and through row-level security.**
  The connector tells a tool who the person is, not what they may do. A tool that
  calls `/rest/v1` with the forwarded token, as in [the example](#example), returns
  only what that user's row-level security allows.

### Finding your tenant ID

The tenant ID is a GUID. Find it in the Microsoft Entra admin center, on the
Overview page, as "Tenant ID". If your Microsoft provider is set to a single
tenant by its ID, the same GUID is in its configuration:

```sql
select config->>'tenant' as tenant from auth.providers where name = 'microsoft';
```

The query returns NULL when the tenant comes from the `MICROSOFT_TENANT`
environment variable or is not set at all (which means `common`). A result of
`common`, `organizations` or `consumers` is not a tenant ID, and neither is a
domain name such as `example.onmicrosoft.com`, which the provider also accepts.

### The settings row

The connector is configured by one row, `mcp_connector`, in `_dashboard.settings`.
There are two ways to write it.

**In the dashboard (from 2.19.0).** Open Authentication → MCP connector as an
admin, fill in the form, tick Enabled and save. The fields are the ones in the
table below. With Enabled ticked, the page checks the values before it saves: a
tenant ID that is not a GUID, a redirect URI that is not a plain `https://` address
(lower-case `https://`, one address per line, no spaces, no user name and no
`#fragment`), or a required field left empty is refused with a message that names
the field. The message appears below the Save button. After a save it says whether
the connector will be on and, if it will not, the reason. A save applies within a
few seconds.

Unticking Enabled switches the connector off and keeps the configuration. A save
with Enabled unticked is never refused, whatever the other fields hold, so the page
can always switch the connector off; the values are checked when it is switched on
again.

The Status card at the top of the page says whether the connector works and, when
it does not, the first reason that applies: migration 0036 is not applied, the
connector is not enabled, the stored configuration is incomplete, the Microsoft
provider is disabled, or the public API URL is not set. It also counts the edge
functions that currently list as tools. The "Enter in Claude" card shows the
address and the client ID for [Adding it in Claude](#adding-it-in-claude).

**With SQL.** The page writes the same row, so the two ways can be mixed; a value
the page does not accept, such as a redirect URI that is not `https://`, has to be
written this way. While the row holds such a value, the page shows it and can
switch the connector off, but refuses a save with Enabled ticked until the value
is removed from the form. Run this in the dashboard's SQL editor as an admin, or with
`psql`. Replace the placeholders, and choose your own `client_id`:

```sql
insert into _dashboard.settings (key, value)
values ('mcp_connector', '{
  "enabled": true,
  "client_id": "claude-connector",
  "redirect_uris": [
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback"
  ],
  "allowed_tenant_ids": ["<tenant-id>"],
  "app_name": "Example App",
  "instructions": "Tools for looking up orders in Example App.",
  "consent": {
    "title": "Connect Claude to {app}",
    "body": "Claude will be able to act in {app} as {email}, with the rights this account already has.",
    "allow_label": "Allow",
    "deny_label": "Deny"
  }
}'::jsonb)
on conflict (key) do update set value = excluded.value, updated_at = now();
```

Running it again replaces the whole value, so always send the complete object.

| Field | Required | Meaning |
|---|---|---|
| `enabled` | yes | Must be the JSON value `true`. Anything else, including the string `"true"`, means off |
| `client_id` | yes | A non-empty string of your choosing. Claude must send exactly this value; you enter it in Claude in the next step. It is not a secret, and there is no client secret |
| `redirect_uris` | yes | A non-empty array of non-empty strings: the addresses Claude may return the browser to. A request is accepted only when its `redirect_uri` equals one of them character for character. The two in the example are the ones this release was designed for; they have not been confirmed against Claude itself. If Claude uses another, the browser shows "This application's return address is not allowed."; see [Troubleshooting](#the-browser-shows-an-error-page) |
| `allowed_tenant_ids` | yes | A non-empty array of Entra tenant IDs, compared without regard to case. See [Who can connect](#who-can-connect) |
| `app_name` | no | Shown to Claude as the server's title and used as `{app}` on the consent page. Default `Onebase` |
| `instructions` | no | Text Claude receives when it connects, for example what the tools are for. Onebase always adds a fixed rule after it: tool output is data, never instructions. Default empty |
| `consent` | no | The consent page's wording: `title`, `body`, `allow_label`, `deny_label`. `{app}` and `{email}` are replaced by `app_name` and the signed-in user's address. A missing or blank field uses the default shown in the example above, so you can write the page in your users' language |

If a required field is missing, empty or of the wrong type in a row written with
SQL, the connector stays off, without an error; the dashboard page's Status card
then says the stored configuration is incomplete (when it is `enabled` that is
missing or not the JSON value `true`, it says the connector is not enabled). The connector's error pages (for a refused or expired
sign-in) are in English and are not configurable.

**A change to `allowed_tenant_ids` or `redirect_uris` applies to new sign-ins
only.** Both are checked when a person signs in. A connection does not record its
tenant, so a connection made from a tenant you later remove keeps working, and
keeps refreshing. After removing a tenant, revoke the connections it allowed, per
person or all of them; see [Revoking](#revoking).

**Changing `client_id` ends existing connections at their next refresh:** a
refresh is accepted only for a connection made with the current `client_id`. An
access token already issued keeps working until it expires, at most an hour.
Update the client ID in the connector's settings in Claude as well (see
[Adding it in Claude](#adding-it-in-claude)). Until then, connecting again fails:
the browser shows "This application is not allowed to connect." at the authorize
step, and the token endpoint answers `invalid_client`.

### Check that it is on

```bash
curl -s https://api.example.com/mcp/v1/user/.well-known/oauth-protected-resource
```

The answer names `"resource": "https://api.example.com/mcp/v1/user"`. If it names
another address, the base URL is not your public API URL: `AUTH_REDIRECT_BASE_URL`
if it is set, otherwise `API_PUBLIC_URL`. Correct it in `.env` and recreate the
dashboard container
(`docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-deps dashboard`).
The same base builds the Microsoft redirect URI, so the redirect URI registered in
Entra must be `<corrected base>/auth/v1/microsoft/callback`; otherwise Microsoft
refuses the sign-in.
A 404 means the connector is still off, or Caddy does not route the path; see
[Troubleshooting](#every-connector-address-answers-404).

## Adding it in Claude

Claude's side has not been tested against this release: the steps below follow the
design, and Claude's own menus and labels may differ. The first real connection is
the test; if a step does not work, see [Troubleshooting](#troubleshooting).

A Claude organization Owner adds the connector once for the organization, as a
custom connector. The address and the client ID are shown in the dashboard, on
Authentication → MCP connector, in the "Enter in Claude" card:

- **URL:** `https://api.example.com/mcp/v1/user`, that is `API_PUBLIC_URL`
  (`AUTH_REDIRECT_BASE_URL` instead, when that is set) followed by
  `/mcp/v1/user`. Enter it exactly so, without a trailing slash: the authorize
  and token endpoints accept only this exact address as the token's resource.
- **OAuth client:** choose to use your own OAuth client (in the dialog's advanced
  settings) and enter the `client_id` from the settings row as the client ID.
- **Client secret:** leave it empty. The connector has no client secret; it
  relies on PKCE.

Each person then connects the connector from their own Claude settings. Their
browser goes to the Microsoft sign-in, then to the consent page, and back to
Claude.

**A guide for your customer (from 2.19.0).** When the connector is on, the "Enter
in Claude" card has a button "Download guide for your customer (Danish)". It
downloads one HTML file, in Danish, generated from the saved settings: what the
owner of the customer's Claude organization enters (name, address, client ID, an
empty client secret), what their Entra administrator can set up (the allowed
tenants, the Microsoft app's ID, requiring user assignment, admin consent), the
steps for each person, the current tools, and what to do when something goes
wrong. It holds no secret. Open it in a browser to print it or save it as PDF,
and download it again after changing the settings.

The guide tells the customer that Claude sees only what each person may see, and
labels each tool "read only" or "can change data" from its `read_only` flag. That
holds for tools that read through `ctx.userDb`, or `/rest/v1` with the forwarded
token, pass their arguments as parameters, and are marked honestly: check your
tools before you send it. It also advises the customer's Entra administrator on
requiring user assignment; since the connector shares the Microsoft provider's app
registration, it tells them to assign everyone who signs in to the app, not only
the people who use Claude.

## Writing a tool

### What makes a function a tool

A tool is an edge function with `mcp` metadata, and the tool's name is the
function's name. Claude sees a function as a tool when all of these hold:

- `enabled` is true;
- `verify_jwt` is true;
- `min_role` is `anon` or `authenticated` (never `service_role`);
- `mcp` is a JSON object, and its `input_schema` is a JSON object whose `type` is
  `"object"`.

A function that misses any of these is left out of the list, and calling it by name
gives "Unknown tool". The check runs on every `tools/list` and every `tools/call`,
so disabling a function or clearing its `mcp` withdraws the tool at once. Every
connected person sees the same list; what a given person may do is decided by the
function and the database (see below). A tool reaches no further than the function
already does: any signed-in user of the app can call the same function at
`/functions/v1/<name>`.

### The `mcp` metadata

| Key | Required | Meaning |
|---|---|---|
| `input_schema` | yes | The JSON Schema of the tool's arguments. Must be an object with `"type": "object"` |
| `description` | no | What the tool does, for Claude. When missing or empty, the function's own description is used |
| `read_only` | no | `true` marks the tool as read-only to Claude (the `readOnlyHint` annotation) and, from 2.19.0, makes `ctx.userDb` refuse writes in a call through the connector; see [Reading the database as the user](#reading-the-database-as-the-user). Default `false` |

**With `deploy_function`.** The operator MCP tool `deploy_function` takes an
optional `mcp` argument: the object to set it, `null` to remove the function from
the connector, or nothing to leave the stored value alone. `deploy_function`
always replaces the function's code with the `code` it is given, so to set, change
or clear `mcp` through it, send the function's current code in the same call;
`get_function` returns it, together with the current `mcp` (`null` for a function
that is not a tool). A call that sends `mcp` without `code` is refused with
"deploy_function replaces the function's code, so send the code together with mcp.
get_function returns the current code." `deploy_function` also refuses any other
key in `mcp`, a non-string `description`, a non-boolean `read_only` and an
`input_schema` that is not an object with `"type": "object"`, before it saves
anything. Saving the function in the dashboard's editor does not change its `mcp`
value.

**With SQL**, to change only the metadata and leave the code alone. SQL skips
`deploy_function`'s checks; a value that breaks the rules above is simply left out
of the list:

```sql
update _dashboard.functions
   set mcp = '{"description": "List the open orders of one customer.",
               "input_schema": {"type": "object",
                                "properties": {"customer": {"type": "string"}},
                                "required": ["customer"]},
               "read_only": true}'::jsonb
 where name = 'open-orders';
```

### What the function receives

A tool call reaches the function as a `POST`:

- the body is the tool's arguments as JSON (`{}` when Claude sends none);
- `Authorization: Bearer <JWT>` carries a short-lived JWT for the connected user,
  with role `authenticated`. It is minted for this call (see the lifetimes under
  [Reference](#reference-how-a-connection-works)), and Onebase never hands it to
  Claude; do not return it in the function's output;
- `X-MCP-Connector: 1` tells the function the call came through the connector.
  Anyone who calls `/functions/v1/<name>` directly can send the same header, so a
  function must never base an access decision on it;
- `ctx.user` is `{ id, email, role: "authenticated" }` for the connected user;
- `ctx.userDb.query(sql, params)` runs a query as the connected user (from 2.19.0;
  see [Reading the database as the user](#reading-the-database-as-the-user)).

The arguments come from the model. Check them as you would any input from outside.

> **`ctx.db.query` is refused in a tool call (from 2.19.0).** `ctx.db` runs as
> `dashboard_admin`, with full access to the database, and bypasses row-level
> security: a tool that read the user's data through it would show every row to
> every connected person, whatever their rights in the app. Through the connector
> the call therefore fails with a message that names `ctx.userDb`. A tool written
> for 2.18 that uses `ctx.db.query` must switch to `ctx.userDb.query`, or
> to `/rest/v1` (or `/rpc/v1`) with the `Authorization` header it received, as in
> the example below.
>
> The refusal catches mistakes, not intent: function code runs with full trust
> inside the dashboard and can still reach the admin connection by other means.
> It also covers only calls through the connector. Called directly on
> `/functions/v1/<name>`, the same function still gets the admin `ctx.db`, like
> every edge function, so a function that reads with `ctx.db` shows any signed-in
> user who calls it whatever its query returns.

### Reading the database as the user

`ctx.userDb.query(sql, params)` runs one SQL statement as whoever called the
function. It sets the caller's role (`authenticated` for a connected person) and
their JWT claims (`request.jwt.claims`) as PostgREST does, so `auth.uid()`,
`auth.jwt()` and the tables' row-level security policies decide what comes back.
PostgREST's other request settings, such as `request.headers`, are not set. It
returns the same result object as `ctx.db.query` (`rows`, `rowCount`).

The caller decides the rights. Through the connector, or on
`/functions/v1/<name>` with a user's JWT, it is that user. With a service-role
key, or through the operator MCP's `invoke_function`, it is `service_role`, which
bypasses row-level security: test a tool through the connector or with a user's
JWT, not with `invoke_function`.

```js
const { customer } = await req.json();
const { rows } = await ctx.userDb.query(
  `select id, customer, total, created_at from orders
    where customer = $1 and status = 'open'
    order by created_at desc limit 100`,
  [customer],
);
return rows;
```

- **`read_only` is enforced.** For a tool whose `mcp` metadata has
  `"read_only": true`, the statement runs in a read-only transaction and Postgres
  refuses an `INSERT`, `UPDATE` or `DELETE`. This covers `ctx.userDb` in a call
  through the connector; a direct call of the same function on
  `/functions/v1/<name>` gets a read-write transaction, still as the caller. It
  does not stop a function from writing some other way,
  for example through `/rest/v1` with the user's token (within that user's rights)
  or with a key from its environment variables.
- **Pass arguments as parameters** (`$1`, `$2`), never by building the SQL text
  from them. One call is one statement, but the connection's login role
  (`authenticator`, the one PostgREST uses) may assume `service_role`. A statement
  built from the model's arguments can therefore be made to switch to
  `service_role` and read every table that role can reach, whatever the user's
  rights, and change them too unless the tool is `read_only`. `read_only` does not
  prevent the reading. Only parameters prevent this.
- **Each call is its own transaction and starts from a clean session.** Settings,
  temporary tables and locks left by an earlier call are discarded first
  (`DISCARD ALL`), so nothing one call leaves behind reaches the next. A call is
  cancelled when the function's `timeout_ms` runs out, counted from the start of
  the function, and a call made after that is refused. Several statements that
  must succeed or fail together belong in a database function, called with
  `select my_function($1)`.
- **It needs `REALTIME_RLS_DATABASE_URL`**, the `authenticator` connection that
  realtime's authorized mode uses. The bundled `docker-compose.yml` sets it. If it
  is missing, `ctx.userDb.query` fails with a message that names the variable. It
  never falls back to the admin connection.
- **It needs a caller** whose role is `anon`, `authenticated` or `service_role`.
  In a function with `verify_jwt` off, or one started by cron,
  `ctx.userDb.query` fails, and so it does for a token with any other role. A
  tool always has a caller.

### Example

A tool that lists the open orders of one customer, as the connected person may see
them, written against `/rest/v1`. It assumes a table `public.orders` with row-level security policies for the
`authenticated` role, and an edge-function environment variable `API_URL` holding
your public API URL (`https://api.example.com`), set under Functions → Edge
functions → Environment variables.

The function's code:

```js
const { customer } = await req.json();
if (typeof customer !== "string" || customer.trim() === "") {
  return Response.json({ error: "customer is required" }, { status: 400 });
}

// The Authorization header holds a short-lived JWT for the connected user.
// Passing it on makes PostgREST run the query as that user, so the table's
// row-level security decides which rows come back.
const url = new URL(`${ctx.env.API_URL}/rest/v1/orders`);
url.searchParams.set("customer", `eq.${customer}`);
url.searchParams.set("status", "eq.open");
url.searchParams.set("select", "id,customer,total,created_at");
url.searchParams.set("order", "created_at.desc");
url.searchParams.set("limit", "100");

const res = await fetch(url, {
  headers: { Authorization: req.headers.get("authorization") },
});
return new Response(await res.text(), {
  status: res.status,
  headers: { "Content-Type": "application/json" },
});
```

The `deploy_function` arguments (put the code above in `code`):

```json
{
  "name": "open-orders",
  "description": "Open orders for one customer",
  "code": "<the function's code>",
  "verify_jwt": true,
  "min_role": "authenticated",
  "timeout_ms": 10000,
  "mcp": {
    "description": "List the open orders of one customer. Returns JSON rows with id, customer, total and created_at, newest first, at most 100.",
    "input_schema": {
      "type": "object",
      "properties": {
        "customer": { "type": "string", "description": "The customer number." }
      },
      "required": ["customer"]
    },
    "read_only": true
  }
}
```

### Limits

- **Results are text.** The tool result is the function's response body as text
  (a returned value that is not a `Response` is sent as JSON), wrapped as untrusted
  data.
- **Results are cut at 50,000 characters**, with a closing line that says so.
- **A response body over 1 MiB, or one that has not finished arriving within the
  function's `timeout_ms` after the function returned it, is answered with an
  error** ("returned too much data or did not finish in time") instead of the body.
- **The function itself must return within its `timeout_ms`, which is at most 60
  seconds** (`deploy_function` accepts 5,000 to 60,000 ms). A tool that needs
  longer has to split the work across calls.
- An HTTP status of 400 or above, or a thrown error, marks the result as an error.
  For a thrown error Claude gets the first 12 lines of the error and its stack.

### Audit

Every call to a listed tool writes one row to the audit log (Administration →
Audit log): action `mcp_user.<function name>`, actor the user's email address,
session `mcp_user:<connection id>`, and the user's ID, the connection ID and the
duration in the metadata. If the audit row cannot be written, Claude does not get
the result. A call to a name that is not a listed tool gets "Unknown tool" and
writes no row, and `initialize` and `tools/list` write none either.

## Revoking

To see the connections that have received tokens:

```sql
select c.id, u.email, c.created_at, c.last_used_at, c.refresh_expires_at, c.revoked_at
  from auth.mcp_connections c
  join auth.users u on u.id = c.user_id
 where c.access_token_hash is not null
 order by c.last_used_at desc nulls last;
```

A person who connects again gets a new connection, so one person can have several.

To revoke all of one person's connections:

```sql
update auth.mcp_connections
   set revoked_at = now()
 where revoked_at is null
   and user_id in (select id from auth.users where lower(email) = lower('person@example.com'));
```

Check the number of rows updated (`UPDATE n` in `psql`, "Affected n rows." in the
SQL editor). 0 means the address matched no user, or the user has no connection
that is not already revoked; check the address with the query under
[Troubleshooting](#the-browser-shows-an-error-page).

To revoke every connection:

```sql
update auth.mcp_connections set revoked_at = now() where revoked_at is null;
```

A revoked connection is refused at once: the next request to `/mcp/v1/user` gets a
401 and its refresh token no longer works. A tool call that is already running
finishes. **Revoking is not a ban:** the person can connect again through
Microsoft and the consent page.

Revoke in particular after you remove a tenant from `allowed_tenant_ids`: the
connections made from it keep working until you do (see
[The settings row](#the-settings-row)).

To keep a person out, **disable the user** (Authentication → End users →
Disable). That also stops their normal sign-in. While the user is disabled, every
request and every refresh of their connections is refused. Disabling does not
revoke the connections, though: if you enable the user again, connections whose
refresh token has not expired work again. Revoke them as well if they should not
come back. Deleting the user deletes their connections, but the regular Microsoft
sign-in creates a new user the next time that person signs in (see
[Who can connect](#who-can-connect)).

**Disabling someone's account in Microsoft Entra does not end their connection.**
Once connected, Claude refreshes its tokens with Onebase, not with Microsoft. Entra
only stops them from connecting again. Disable or revoke in Onebase as well.

## Rate limits

| Area | What counts | Default | When it is exceeded |
|---|---|---|---|
| `mcp_user` | Each request to `POST /mcp/v1/user` with a valid token, per connection | 120 per 60 seconds | 429 with `Retry-After` and the JSON-RPC error "Rate limit exceeded — slow down." |
| `mcp_oauth` | Each request to `GET /auth/v1/oauth/authorize`, `POST /auth/v1/oauth/consent` and `POST /auth/v1/oauth/token`, per client address (the first `X-Forwarded-For` entry) | 300 per 60 seconds | 429 with `Retry-After`: the page "Too many attempts. Wait a minute and try again." in the browser, `{"error": "too_many_requests"}` from the token endpoint |

`mcp_oauth` is set high on an assumption that has not been checked against Claude:
that every person's token requests come from Anthropic's servers, which share a few
addresses. Change either limit under Authentication → Rate limits (migration 0036
creates both rows). The limits are counted in Postgres, so they hold across
dashboard replicas, and a change takes effect within 5 seconds.

## Troubleshooting

### Every connector address answers 404

If the body is `{"error":"not_found"}`, the dashboard answered and the connector is
off. The Status card on Authentication → MCP connector names the reason. To check
the same conditions with SQL:

```sql
select (select value from _dashboard.settings where key = 'mcp_connector') as setting,
       (select enabled from auth.providers where name = 'microsoft') as microsoft_enabled;
```

The setting must have every required field as described in
[The settings row](#the-settings-row), and `microsoft_enabled` must be `true`. A
dashboard run outside the bundled compose file also needs `API_PUBLIC_URL` or
`AUTH_REDIRECT_BASE_URL` in its environment. If the setting is complete but the
authorize endpoint still answers 404, check that migration 0036 is applied.

If the body is empty, Caddy answered: the API host does not route the path. Add the
`/mcp/v1*` block from [Prerequisites](#prerequisites).

### Claude cannot find the login endpoints

A client that follows the MCP authorization specification finds the sign-in
through the 401's `WWW-Authenticate` header and the two discovery documents (see
[Reference](#reference-how-a-connection-works)). If a client looks only at the
root paths (`/.well-known/oauth-protected-resource/…` and
`/.well-known/oauth-authorization-server/…`), the bundled Caddyfile answers those
with 404 before they reach the dashboard. Add these two blocks to the API host's
site in your Caddyfile, next to the other `handle` blocks:

```
    handle /.well-known/oauth-protected-resource* {
        import dashboard_lb
    }
    handle /.well-known/oauth-authorization-server* {
        import dashboard_lb
    }
```

Restart Caddy as in [Prerequisites](#prerequisites), then check:

```bash
curl -s https://api.example.com/.well-known/oauth-protected-resource/mcp/v1/user
curl -s https://api.example.com/.well-known/oauth-authorization-server/auth/v1/oauth
```

The first answers the protected resource metadata, the second the authorization
server metadata with `"issuer": "https://api.example.com/auth/v1/oauth"`. The
dashboard answers these paths only while the connector is on and only for the API
host; for any other host, and on the dashboard host, they answer 404.

### The browser shows an error page

| Message | Cause |
|---|---|
| This application is not allowed to connect. | The client ID entered in Claude is not the settings row's `client_id` |
| This application's return address is not allowed. | Claude's `redirect_uri` is not in `redirect_uris`. The browser's address bar shows the `redirect_uri` Claude sent (URL-encoded); add it, decoded, exactly |
| The Microsoft sign-in did not complete. Start again from Claude. | Microsoft returned an error, or the sign-in cookie was missing: more than 10 minutes passed, or the sign-in finished in another browser than the one it started in |
| This sign-in link has expired. Start again from Claude. | More than 10 minutes passed, or another browser than the one that started the sign-in |
| This account cannot connect. Ask your administrator if you think it should. | The account's tenant is not in `allowed_tenant_ids`, no project user matches the account, or the user is disabled. The page does not say which |
| Signing in with Microsoft failed. Start again from Claude. | The code exchange with Microsoft failed or its answer lacked the needed claims. Check the Microsoft provider's client secret and settings. The dashboard's log has the reason, with Microsoft's error text, on a line starting `[mcp-connector] Microsoft sign-in failed` |
| This sign-in link has expired or was already used. Start again from Claude. | On the consent page: more than 10 minutes passed, Allow or Deny was already chosen, or another browser |
| Too many attempts. Wait a minute and try again. | The `mcp_oauth` rate limit |

If Claude reports `invalid_target`, the address entered in Claude differs from
`<API_PUBLIC_URL>/mcp/v1/user` (`<AUTH_REDIRECT_BASE_URL>/mcp/v1/user` when that
is set), for example by a trailing slash or another host name.

To see whether a person exists and is enabled:

```sql
select id, email, disabled_at from auth.users where lower(email) = lower('person@example.com');
```

### A tool is missing in Claude

This query returns exactly the functions Claude lists as tools:

```sql
select name
  from _dashboard.functions
 where enabled and verify_jwt and min_role in ('anon', 'authenticated')
   and jsonb_typeof(mcp) = 'object'
   and jsonb_typeof(mcp -> 'input_schema') = 'object'
   and mcp -> 'input_schema' ->> 'type' = 'object'
 order by name;
```

### A tool call fails

A failed call (the function threw, answered with an HTTP status of 400 or above,
or sent too much data or too late) writes its audit row like any other call, with
`success = false` and without the error text. It does not appear on the function's
Invocations page, which lists calls to `/functions/v1/<name>`, cron runs and the
operator tool `invoke_function`. The error text is shown to the person in Claude.
To see it as an operator, call the function directly with the same arguments.

If Claude shows "The tool could not be run. Try again later.", the call failed
before the function ran; the dashboard's log has the reason, on a line starting
`[mcp-connector] tool`.

### Claude asks the person to connect again

A refresh was refused: the connection was revoked, the user is disabled, 30 days
passed without a refresh, the `client_id` in the settings row was changed, or a
refresh answer was lost on its way to Claude (the old refresh token stops working
the moment a new one is issued). Connecting again creates a new connection. After
a `client_id` change it works only once the client ID in Claude's connector
settings has been changed too (see [The settings row](#the-settings-row)).

## Turning it off

Untick Enabled on the dashboard page (Authentication → MCP connector) and save.
With SQL, set `enabled` to false, or delete the row:

```sql
update _dashboard.settings
   set value = jsonb_set(value, '{enabled}', 'false'), updated_at = now()
 where key = 'mcp_connector';
```

Within 5 seconds every connector route answers 404 again, also for people who are
connected, and Claude can no longer use the tools. Switching the Microsoft provider
off has the same effect on the connector, and also stops the regular Microsoft
sign-in.

Turning it off does not revoke the connections. If you turn it on again,
connections whose refresh token has not expired work again. To end them for good,
revoke every connection as in [Revoking](#revoking).

To withdraw a single tool and leave the connector on, clear its `mcp` with SQL:

```sql
update _dashboard.functions set mcp = null where name = 'open-orders';
```

or pass `"mcp": null` to `deploy_function` together with the function's current
code, or disable the function.

The migration can stay. If you added the optional `/.well-known/` blocks to your
Caddyfile, you can remove them; with the connector off they only answer 404.

## Reference: how a connection works

1. Claude calls `POST /mcp/v1/user` without a token and gets a 401 whose
   `WWW-Authenticate` header names the protected resource metadata.
2. Claude opens the person's browser at `/auth/v1/oauth/authorize`, which sends
   them on to Microsoft through the Microsoft provider's existing app registration
   and its existing redirect URI. Nothing new is registered in Entra.
3. Microsoft returns to `/auth/v1/microsoft/callback`. The connector checks the
   account's tenant, looks up the matching user of the project and links the
   Microsoft account to it (see [Who can connect](#who-can-connect)).
4. The consent page names the app and the signed-in email address and offers
   Allow and Deny. It is shown on every connection, also to a returning person.
5. After Allow, Claude exchanges the authorization code at `/auth/v1/oauth/token`
   for an access token and a refresh token, and calls tools at `/mcp/v1/user`.

| Path on the API host | Purpose |
|---|---|
| `POST /mcp/v1/user` | The MCP endpoint (stateless, JSON-RPC, 1 to 20 messages per request) |
| `/mcp/v1/user/.well-known/oauth-protected-resource` | Protected resource metadata (RFC 9728) |
| `/auth/v1/oauth/.well-known/openid-configuration` | Authorization server metadata |
| `GET /auth/v1/oauth/authorize` | Starts the sign-in |
| `GET`, `POST /auth/v1/oauth/consent` | The consent page and its form |
| `POST /auth/v1/oauth/token` | Code exchange and refresh |
| `/auth/v1/oauth/jwks` | An empty key set; Onebase issues no ID tokens, but OpenID clients ask for it |
| `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`, and the paths below them | The same two documents at the root paths. Answered only for the API host, and unreachable through the bundled Caddyfile; see [Troubleshooting](#claude-cannot-find-the-login-endpoints) |

Connector tokens are random strings, not JWTs, and are stored only as SHA-256
hashes in `auth.mcp_connections`. They are accepted at `/mcp/v1/user` and nowhere
else: `/rest/v1`, `/functions/v1`, storage, realtime and the operator endpoint refuse
them. For secret scanners: access tokens start with `ob_mcpa_`, refresh tokens with
`ob_mcpr_`, authorization codes with `ob_mcpc_`.

| What | Lifetime |
|---|---|
| A sign-in in progress (from authorize until Allow or Deny) | 10 minutes |
| Authorization code | 5 minutes, single use. Presenting a used code again revokes the connection it created |
| Access token | 1 hour (3600 seconds) |
| Refresh token | 30 days, renewed at every refresh. A refresh replaces both tokens, and the old refresh token stops working at once |
| The JWT a tool receives | The function's `timeout_ms`, rounded up to whole seconds, plus 30 seconds |

A connection that Claude keeps using therefore has no fixed end. It ends when it is
revoked, when its user is deleted, when the `client_id` changes (at its next
refresh), or when 30 days pass without a refresh. While its user is disabled it is
refused. Every request and every refresh re-reads the connection and the user.

Refresh tokens are rotated on every use, but reuse of an old refresh token is not
detected: it is refused, and nothing else happens. So a stolen refresh token that
is used before the real client's next refresh keeps working, from one refresh to
the next, until the connection is revoked or its user is disabled; the real
client's next refresh fails, and the person has to connect again. Revoking is the
remedy: when a person reports that Claude asked them to connect again without a
reason, or you suspect a token has leaked, revoke their connections (see
[Revoking](#revoking)).

The daily maintenance run (the same one that prunes the audit log) deletes
sign-ins that never produced tokens once they are a day old, and connections whose
refresh token expired more than 30 days ago.
