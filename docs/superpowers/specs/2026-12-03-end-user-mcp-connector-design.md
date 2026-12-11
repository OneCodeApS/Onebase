# End-user MCP connector — design

Date: 2026-12-03 · Status: approach chosen 2026-12-03, plan in
`docs/superpowers/plans/2026-12-10-end-user-mcp-connector.md` · Target version: 2.18.0

## Intent

The feature lets an organisation's staff use their Onebase app from Claude
(claude.ai web and desktop): they log in with their Microsoft account and work
with the rights they already have in the app. The first kind of tool is
read-only lookups; those tools are edge functions in the project's own
repository. This document covers the platform part: what Onebase needs so that any Onebase project can expose a few
project-specific tools to Claude, per user, safely.

Onebase already has an MCP server at `/mcp/v1`, but it is for operators: it
authenticates with a personal access token and exposes database, function and
storage administration. End users must never get that surface. They need a
second, much narrower endpoint.

Only one customer needs this today, while several customers run Onebase. The
feature therefore ships switched off and must change nothing on an
installation that does not switch it on.

## Goals

1. A Claude organization Owner can add one custom connector (a URL and a
   client ID) and each user connects with their existing Microsoft login.
2. Every tool call runs as the signed-in end user. The platform supplies a
   verified identity; the user's rights in the database apply.
3. A project exposes a tool by marking one of its edge functions as a tool.
   No platform release is needed to add or change a tool.
4. Nothing is required from the customer's Microsoft administrator: the
   existing app registration and its single redirect URI are reused.
5. Switched off by default. With the feature off, every new route answers
   404 and the existing Microsoft login behaves exactly as today.

## Non-goals (first version)

- Dashboard pages for the connector (settings, list of connections, tool
  editor). Activation is one settings row; tool metadata travels with the
  function deploy.
- Dynamic client registration, client ID metadata documents, client secrets,
  more than one client.
- Platform-level scopes or per-tool permissions. The function decides what the
  user may do.
- A token revocation endpoint. Revocation is by disabling the user or by SQL.
- MCP resources, prompts, sessions, server-sent streams, file transfer.
- Connector login with password or magic link. Microsoft only.
- A listing in Anthropic's connector directory.
- The customer's own tools. They are written and deployed in the customer's
  repository.

## Anti-goals

These would make the feature a failure even if it works:

- Anthropic's servers holding a credential that is valid anywhere other than
  the end-user MCP endpoint. The connector must not receive an ordinary user
  JWT: that would be a key to the whole REST, storage and realtime API.
- Any behaviour change, new required environment variable, or Caddy step on an
  installation that leaves the feature off.
- A tool running without a verified end-user identity, or with operator
  rights the user does not have.
- The connector creating user accounts.

## Constraints found in the code

- **Edge functions run with admin database access.** `executeFunction`
  (`dashboard/lib/functions.ts`) gives function code `ctx.db.query` on the
  `dashboard_admin` pool, which bypasses RLS. The caller's rights only apply
  if the function goes through PostgREST with the caller's token, or checks
  `ctx.user` itself.
- **One JWT secret covers everything.** User JWTs are HS256 signed with
  `PGRST_JWT_SECRET` (`dashboard/lib/auth-jwt.ts`). PostgREST, realtime,
  storage and edge functions all accept any token signed with it. A connector
  token must therefore not be a JWT signed with that secret.
- **Microsoft has one registered redirect URI**,
  `${authRedirectBase()}/auth/v1/microsoft/callback`. A second callback URL
  would need a change in the customer's Entra, which we cannot make. The
  connector login has to pass through the existing callback route.
- **The existing callback returns tokens in a URL fragment** to an allowlisted
  `return_to`, and creates a user when none matches. Neither fits an OAuth
  authorization-code flow.
- **Caddy answers 404 for unknown paths on the API host**
  (`caddy/Caddyfile`). Only `/auth/v1/*`, `/mcp/v1*`, `/functions/v1/*`,
  `/rest/v1/*`, `/rpc/v1/*`, `/realtime*` and the storage paths are routed.
  Root `/.well-known/*` is not.
- **Changing the bundled Caddyfile is costly for every operator.** Per
  `docs/OPERATIONS.md`, installations keep a local Caddyfile with
  `skip-worktree`; a release that changes the bundled file makes `git pull`
  abort and needs manual resolution plus a Caddy restart.
- **`dashboard/middleware.ts` redirects unknown paths to `/login`.** Any new
  public path outside `/auth/v1/` and `/mcp/v1/` needs an exemption.
- **The operator MCP core is reusable but typed to operators.**
  `handleMcpMessage` (`dashboard/lib/mcp/server.ts`) takes a `ToolContext`
  holding a `TokenAuth`, reads tools from a static registry and audits with
  the dashboard role.
- **The audit log's `actor_id` references `_dashboard.users`.** End users live
  in `auth.users`, so their id cannot go in that column.
- **A release with a `Database` section is a "major upgrade" for operators**
  (backup, apply migrations). This feature needs one additive migration, so
  every installation that upgrades past this version applies it. That is the
  routine path, but it is not zero.
- **An installation may run the new image before it applies the migration.**
  No existing query may start reading the new column or table.
  `getFunction` and `listFunctions` stay as they are; the connector reads the
  new column in its own queries, and `get_function` must tolerate the column
  being absent.
- **Installations run their own Caddyfile.** The HTTP-only variant in
  `docs/DEPLOY.md` has no `/mcp/v1` handle at all, so an installation built
  from it only serves the operator MCP if someone added the line. Checked on
  2026-12-03 on a running installation built from that Caddyfile:
  `/mcp/v1/user` and `/auth/v1/oauth/…` reach the dashboard, root paths stop
  at Caddy.
- Repository rules: every change is recorded in `CHANGELOG.md` and the version
  in `dashboard/package.json` is bumped (`CLAUDE.md`).

## Approaches

**1. Built into Onebase, switched off by default (chosen).** Onebase acts as
the OAuth authorization server towards Claude and puts the existing Microsoft
login behind it. Tokens for the connector are Onebase's own and only valid on
the end-user MCP endpoint. Costs: new public endpoints in the platform that
every customer's installation carries (inert when off), and one migration.

**2. A small service next to Onebase.** A separate process speaks OAuth and
MCP and calls Onebase. It leaves the platform untouched, but it must hold
`PGRST_JWT_SECRET` to act as users (a key that can mint access as anyone), and
it needs its own redirect URI in the customer's Entra, which we have no access
to.

**3. Use Microsoft Entra directly as the authorization server.** No OAuth code
of our own, but Claude would hold Microsoft tokens, the customer's Entra
administrator would have to create and consent to a new app registration with
Claude's redirect URI, and the endpoint would still have to map Entra tokens
to Onebase users.

Chosen by the user on 2026-12-03: approach 1, because it asks nothing of the
customer's IT and no signing key leaves the platform.

## Design

### Overview

```
Claude (Anthropic servers)                Onebase API host                       Microsoft
        |  POST /mcp/v1/user (no token)        |                                     |
        |------------------------------------->|                                     |
        |  401 + resource_metadata URL         |                                     |
        |<-------------------------------------|                                     |
        |  GET metadata (resource, auth server)|                                     |
        |------------------------------------->|                                     |
  user's browser                               |                                     |
        |  GET /auth/v1/oauth/authorize        |                                     |
        |------------------------------------->|  302 to Microsoft (existing app)    |
        |-------------------------------------------------------------------------->|
        |  GET /auth/v1/microsoft/callback     |                                     |
        |------------------------------------->|  connector branch: resolve user     |
        |  consent page  ->  Allow             |                                     |
        |------------------------------------->|  302 to Claude with ?code           |
Claude  |  POST /auth/v1/oauth/token (PKCE)    |                                     |
        |------------------------------------->|  connector access + refresh token   |
        |  POST /mcp/v1/user (Bearer)          |                                     |
        |------------------------------------->|  tools/list, tools/call as the user |
```

All paths live under prefixes Caddy already routes.

### Switch and settings

One row in `_dashboard.settings`, key `mcp_connector` (read with
`getSetting`). No row, or `enabled: false`, means off.

```json
{
  "enabled": true,
  "client_id": "claude-example-app",
  "redirect_uris": [
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback"
  ],
  "allowed_tenant_ids": ["<entra-tenant-guid>"],
  "app_name": "Example App",
  "instructions": "Optional text shown to the model at initialize.",
  "consent": { "title": "", "body": "", "allow_label": "", "deny_label": "" }
}
```

- `client_id`, `redirect_uris` and `allowed_tenant_ids` are required when
  enabled; if any is missing or empty the feature behaves as off.
- The `consent` strings are optional operator copy with built-in English
  fallbacks, following the magic-link error page: the platform hosts apps in
  several languages.
- When off: every route below answers 404, and the Microsoft callback never
  takes the connector branch.

### Discovery

Claude finds the login endpoints from two JSON documents.

- **Protected resource metadata** (RFC 9728): `resource` is exactly
  `${base}/mcp/v1/user`, `authorization_servers` is
  `["${base}/auth/v1/oauth"]`, `bearer_methods_supported` is `["header"]`.
  Served at `${base}/mcp/v1/user/.well-known/oauth-protected-resource`; the
  401 from the MCP endpoint names that URL in
  `WWW-Authenticate: Bearer resource_metadata="…"`.
- **Authorization server metadata** (RFC 8414): `issuer`
  `${base}/auth/v1/oauth`, `authorization_endpoint`, `token_endpoint`,
  `response_types_supported: ["code"]`,
  `grant_types_supported: ["authorization_code", "refresh_token"]`,
  `code_challenge_methods_supported: ["S256"]`,
  `token_endpoint_auth_methods_supported: ["none"]`. No
  `registration_endpoint`. Served at
  `${base}/auth/v1/oauth/.well-known/openid-configuration`.

  That address is the only one a client can reach without a Caddy change, and
  clients read it as an OpenID Connect document. The MCP TypeScript SDK
  refuses such a document unless it also has `jwks_uri`,
  `subject_types_supported` and `id_token_signing_alg_values_supported`. The
  document therefore carries those three as well (`["public"]`, `["RS256"]`,
  and a `jwks_uri` pointing at a route that returns an empty key set). Onebase
  issues no ID tokens; the fields exist only so the document parses.

`base` is `authRedirectBase()`.

The same two documents are also served by catch-all routes at the root
well-known paths (`/.well-known/oauth-protected-resource/…`,
`/.well-known/oauth-authorization-server/…`,
`/.well-known/openid-configuration/…`), with a middleware exemption. They
answer only when the request's host is the API host, so they add nothing to
the dashboard host. The bundled Caddyfile is **not** changed, so on the API
host they stay unreachable by default. They exist so that, if Claude turns
out to look only at the root paths, the installation that uses the connector
can add two `handle` lines to its own Caddyfile and retry without waiting for
a new build. This is a hedge against the one part that cannot be verified
before a real test against claude.ai.

### Login flow

**`GET /auth/v1/oauth/authorize`** (opened in the user's browser by Claude)

1. Feature on and Microsoft provider enabled, otherwise 404.
2. `client_id` equals the configured one and `redirect_uri` is an exact string
   match with a configured URI. If not: a plain 400 page, never a redirect.
3. `response_type=code`, `code_challenge` present,
   `code_challenge_method=S256`; `resource`, if sent, equals
   `${base}/mcp/v1/user`. Failures redirect to `redirect_uri` with the
   matching OAuth error and the client's `state`.
4. Store a pending connection (client id, redirect URI, challenge, resource,
   the client's `state`), valid for 10 minutes.
5. Set a browser token cookie (`mcp_consent`, its hash stored on the pending
   connection) so that only the browser that started the flow can finish it:
   the nonce travels in the same URL as the connection id and cannot do that.
6. Set the existing `auth_ms_nonce` cookie and redirect to Microsoft through
   `microsoftAuthorizeUrl`, with a state that carries the nonce and the
   pending connection's id in a shape the callback can tell apart from today's
   `nonce.base64url(return_to)`.

**`GET /auth/v1/microsoft/callback`** (existing route, new branch)

A state in today's two-part shape is handled exactly as now. When the state
names a pending connection and the feature is on:

1. Validate the nonce against the cookie, require the browser token cookie
   to match the pending connection, then exchange the code and read the
   profile as today. The connector branch has its own function for these
   steps. The existing path's code is not moved or edited: the owner required
   on 2026-12-10 that nothing in the existing login changes, and that path
   cannot be regression-tested without a real Microsoft sign-in.
2. The sign-in's tenant (`tid` in the ID token) must be in
   `allowed_tenant_ids`.
3. The user must already exist and not be disabled. **The connector branch
   never creates a user.**
4. Bind the user to the pending connection, set a short-lived HttpOnly
   `SameSite=Lax` cookie whose hash is stored on the connection, and redirect
   to the consent page.

Any failure in this branch ends on a plain error page (the user is in a
browser tab opened by Claude); no tokens are issued.

**`GET` and `POST /auth/v1/oauth/consent`**

The page names the app (`app_name`), shows the signed-in email and offers
Allow and Deny. It is always shown, also for a returning user. It sends
`Content-Security-Policy: frame-ancestors 'none'` and escapes every
interpolated value. The POST requires the cookie from step 4 to match the
connection, and the connection to be pending and unexpired.

- Allow: create a single-use authorization code (random, stored hashed, valid
  5 minutes) and redirect to `redirect_uri?code=…&state=…`.
- Deny: delete the pending connection and redirect with
  `error=access_denied`.

The consent step is what stops an attacker from starting a connection in
their own Claude account and having a logged-in victim complete it silently
through Microsoft single sign-on.

**`POST /auth/v1/oauth/token`** (called by Claude's servers, form-encoded,
JSON responses with `Cache-Control: no-store`)

- `grant_type=authorization_code`: the code must exist, be unused and
  unexpired; `client_id` and `redirect_uri` must equal the stored values; and
  `base64url(sha256(code_verifier))` must equal the stored challenge. The code
  is marked used and an access token and a refresh token are issued. The
  code's hash is kept until it expires, so a second attempt with the same code
  is recognised and revokes the connection.
- `grant_type=refresh_token`: the token must match a connection that is not
  revoked or expired and whose user is not disabled. Both tokens are replaced;
  the old refresh token stops working at once (same behaviour as
  `rotateSession`). There is no grace period for the previous token in this
  version. If the staging test shows Claude refreshing twice at once, the fix
  is one extra column holding the previous token's hash for a short time.
- Errors follow RFC 6749 section 5.2 (`invalid_grant`, `invalid_client`,
  `invalid_request`, `unsupported_grant_type`).

### Connector tokens

- Opaque random strings with a recognisable prefix, stored only as SHA-256
  hashes, in the manner of personal access tokens and refresh tokens.
- Access token: 1 hour. Refresh token: 30 days, extended at each rotation.
- Accepted at `/mcp/v1/user` and nowhere else. They are not JWTs, so
  PostgREST, storage, realtime and `/functions/v1` reject them by
  construction.
- Every request re-reads the user: a disabled or deleted user loses access on
  the next call.

### Storage

One new table, `auth.mcp_connections`, one row per connection from the
authorize request until revocation or expiry:

| Column | Purpose |
|---|---|
| `id` | primary key; also the audit session id |
| `client_id`, `redirect_uri`, `resource`, `code_challenge`, `client_state` | the authorize request |
| `user_id` | `auth.users`, null until Microsoft login completes, `on delete cascade` |
| `consent_token_hash` | hash of the browser token set at authorize; binds the Microsoft leg and the consent form to the browser that started the flow |
| `code_hash`, `code_expires_at`, `code_used_at` | the authorization code; the hash stays until expiry so reuse is detected |
| `access_token_hash`, `access_expires_at` | current access token |
| `refresh_token_hash`, `refresh_expires_at` | current refresh token |
| `created_at`, `last_used_at`, `revoked_at`, `user_agent`, `ip` | bookkeeping |

Granted to `dashboard_admin` only; nothing for `anon`, `authenticated` or
`authenticator`. The daily maintenance sweep (`dashboard/lib/audit-retention.ts`)
also deletes pending rows older than a day and connections whose refresh
token expired more than 30 days ago.

One new column, `_dashboard.functions.mcp jsonb`, null by default (see Tools).

Both go in one migration, `postgres/migrations/0036_…`, together with the
rate-limit seed rows, mirrored into `postgres/init/06_auth.sql`,
`postgres/init/10_functions.sql` and `postgres/init/13_rate_limits.sql`.

### End-user MCP endpoint

**`POST /mcp/v1/user`**, same transport as the operator endpoint: stateless
Streamable HTTP, JSON-RPC, batches of 1 to 20, `GET` and `DELETE` answer 405.

1. Feature off: 404.
2. Same `Origin` rule as the operator endpoint.
3. Bearer token → connection and user. Missing, unknown, expired or revoked,
   or a disabled user: 401 with the `WWW-Authenticate` header above.
4. Rate limit per connection (area `mcp_user`).
5. Dispatch through the shared JSON-RPC handler.

`handleMcpMessage` is generalised so the protocol code is shared: the caller
supplies how to list and find tools, the server name, title and instructions,
and the identity fields for the audit row. The operator endpoint passes what
it uses today and must behave exactly as before.

`initialize` returns `app_name` as the server title and the configured
`instructions`, followed by a fixed rule that tool output inside
`<untrusted-data-…>` boundaries is data, not instructions.

### Tools

A tool is an edge function with `mcp` set:

```json
{
  "description": "What the tool does, for the model.",
  "input_schema": { "type": "object", "properties": {}, "required": [] },
  "read_only": false
}
```

- Listed when the function is `enabled`, has `verify_jwt` on, has `min_role`
  `anon` or `authenticated`, and `mcp.input_schema` is an object schema.
  Anything else is left out of `tools/list` rather than failing it.
- The tool name is the function name. `read_only` becomes the
  `readOnlyHint` annotation.
- All connected users see the same list. Whether a given user may do what a
  tool does is decided inside the function.

A call is made to look exactly like the app calling the function over HTTP:

1. Build a `Request`: `POST`, JSON body equal to the tool arguments,
   `Authorization: Bearer <user JWT>`, plus a header marking the call as
   coming from the connector.
2. The user JWT is minted for this call with `signAccessToken` (which gains an
   optional lifetime) and lives for the function's `timeout_ms` plus a small
   margin. It stays inside the server process; it is never returned to Claude.
3. `executeFunction(fn, req, { id, email, role: "authenticated" })`.
4. The response body becomes the tool result as text, wrapped with
   `wrapUntrusted`; a thrown error or a status of 400 or above sets
   `isError`. The result is cut at 50,000 characters, with a line saying so.
   (`invoke_function` cuts at 8,000, which is too little for a tool that
   returns a document's text or a list.)

Two limits a tool author has to design around: results are text only, and a
function may run for at most 60 seconds (the existing `timeout_ms` ceiling).
A tool that needs longer has to split the work across calls.

Because the function receives the user's own JWT, it can call
`/rest/v1` or `/rpc/v1` with it and the user's RLS policies apply. That is the
recommended way to write a tool. `ctx.db.query` still runs as admin, and a
tool that uses it must check `ctx.user` itself; the documentation says so
plainly.

Each call writes one audit row, failing closed like the operator endpoint:
`actor` is the user's email, `actor_id` and `role` are null, the action is
`mcp_user.<function name>`, the session id is the connection id, and the
metadata carries the end-user id and the duration.

**Setting tool metadata.** The operator MCP tool `deploy_function` gains an
optional `mcp` argument (object to set, `null` to clear, omitted to leave
unchanged) and `get_function` returns it. Projects already deploy functions
this way from a `config.json` per function, so tool metadata lives in the
project's repository beside the function code.

### Rate limits

Two new areas with defaults in `dashboard/lib/rate-limit.ts`: `mcp_user`, per
connection, for the MCP endpoint; `mcp_oauth`, per IP, for authorize, consent
and token. The token endpoint's default must allow for all of an
organization's users arriving from Anthropic's shared address range. Both
areas are seeded in the migration, because Admin → Rate limits can only edit
rows that exist.

## Security summary

| Risk | Handling |
|---|---|
| Stolen connector token used against the wider API | Opaque token, valid only on `/mcp/v1/user` |
| Redirect to an attacker | Exact-match redirect URIs from settings; errors before validation never redirect |
| Intercepted authorization code | PKCE S256 required; code single-use, hashed, 5 minutes |
| Victim silently completes an attacker's connection | Consent page on every connection, bound to the browser by cookie, not frameable |
| Sign-in from a foreign Microsoft tenant matching a local email | `tid` must be in `allowed_tenant_ids`; no user creation |
| Former employee | User checked on every request and every refresh |
| Tool acting beyond the user's rights | Function receives the user's JWT; RLS applies through PostgREST; admin queries documented as the function's responsibility |
| Tool output steering the model | `wrapUntrusted` on every result |
| Untraceable actions | One fail-closed audit row per call with the user's email |
| Feature leaking onto other installations | Off without the settings row; all routes 404 |

Residual: a refresh response lost in transit forces the user to reconnect,
because the old refresh token is already invalid.

## Delivery

- `CHANGELOG.md`: `Added` (the connector, how to enable it) and `Database`
  (migration 0036 and the two init scripts). Version 2.18.0.
- A new `docs/MCP-CONNECTOR.md` for operators: the settings row, where to find
  the tenant id, the values to enter in Claude's "Add custom connector" dialog
  (URL `${base}/mcp/v1/user`, "Use your own OAuth client", the client ID, no
  secret), how to mark a function as a tool, how to revoke a user's
  connections by SQL, the prerequisite that the API host routes `/mcp/v1*`
  (as the operator MCP already needs), and the two optional Caddy lines.
- Upgrade impact for installations that do not enable it: the routine
  migration step only. No new environment variables, no Caddyfile change.

## Testing

The dashboard has no unit-test runner; checks are Node scripts run against a
running stack (`dashboard/scripts/*-test.mjs`). One new script in that style
covers: every route answers 404 when off; authorize rejects a wrong client,
redirect URI and missing PKCE; code exchange with a wrong verifier, an expired
code and a reused code; refresh rotation; the 401 header; `tools/list` and
`tools/call` against a sample function, checking that `ctx.user` and the
forwarded JWT identify the right user; a disabled user is refused; a connector
token is refused by `/rest/v1` and `/functions/v1`; and the operator endpoint
still answers as before. The Microsoft leg is skipped in the script by
inserting a consented connection directly.

The end-to-end test is manual: enable on a staging installation, add the
connector in Claude and connect.

## Left to the builder

- File layout of the new routes and library modules, and how the shared parts
  of the two MCP routes are factored.
- The exact state encoding for the Microsoft leg, cookie names, token prefix
  and byte lengths.
- Column types, indexes and constraint names in the migration.
- Whether settings and the tool list are cached for a few seconds.
- Default numbers for the two rate-limit areas.
- Wording of the built-in English consent and error pages.

## Open risks

- **Discovery from claude.ai is untested.** The MCP authorization
  specification (2025-11-25) says a client must use the metadata URL from the
  `WWW-Authenticate` header when present, and for an issuer with a path must
  try `/.well-known/oauth-authorization-server/<path>`, then
  `/.well-known/openid-configuration/<path>`, then
  `<issuer>/.well-known/openid-configuration`. Without a Caddy change only the
  third is reachable, so the default setup relies on Claude following the
  specification to its last step. The root catch-all routes plus two Caddy
  lines are the fallback. Only a real connection attempt proves it.
- **An installation's Microsoft provider configuration decides which tenants
  must be listed.** If users sign in from more than one tenant,
  `allowed_tenant_ids` must list them all.
