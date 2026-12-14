# Connector tools run as the user: `ctx.userDb`

Status: approved by the owner on 2026-12-14 (short design).

## Intent

The end-user MCP connector (2.18.0) promises that a connected person acts with
their own rights. That holds for a tool that calls `/rest/v1` with the forwarded
JWT. It does not hold for `ctx.db.query`, which runs as `dashboard_admin` and
bypasses row-level security: one careless tool shows every row to every connected
person. The platform should make the safe way the easy way, and stop the unsafe
one at the connector.

## Goals

- A database handle for edge functions that runs as the caller:
  `ctx.userDb.query(sql, params)`.
- A tool cannot reach the admin handle through the connector.
- A tool marked `read_only` cannot write through `ctx.userDb`.

## Non-goals

- No opt-out for a tool that needs admin access. Add one when someone needs it.
- No control over what a function does with `fetch`, its environment variables or
  a key it holds.
- No change to which functions list as tools.

## Anti-goals

- Any change for an existing function. `ctx.db` behaves as today on every path
  except a tool call through the connector.
- A fallback to the admin connection when the user-scoped one is unavailable.

## Approaches

1. **Scope `ctx.db` for calls through the connector only.** Rejected: the same
   function can be called directly on `/functions/v1/<name>` by any signed-in
   user, and there `ctx.db` would still be admin. A tool written against the
   scoped handle would leak on the direct path.
2. **Decide by the function's `mcp` metadata, read in `getFunction`.** Rejected:
   it changes the query that every edge-function call of every installation runs,
   and it has to cope with installations without migration 0036.
3. **A new handle plus a block (chosen).** `ctx.userDb` behaves the same on every
   path. Through the connector `ctx.db` is refused, so a tool that uses the admin
   handle fails the first time it is tried from Claude and cannot go live by
   mistake.
4. **A built-in generic read tool instead of code per tool.** Rejected: larger,
   and the answers are less targeted than purpose-built lookups.

## Design

- `ctx.userDb.query(sql, params)` runs one statement in its own transaction, the
  way PostgREST would run a request: on the `authenticator` connection
  (`REALTIME_RLS_DATABASE_URL`, a role without BYPASSRLS, the one realtime's
  authorized mode already uses), with the role set to the caller's JWT role,
  `request.jwt.claims` set to the caller's verified claims, and
  `statement_timeout` set to the function's `timeout_ms`. It returns the same
  result object as `ctx.db.query`.
- It has its own small pool, created on first use. An installation whose
  functions never call `ctx.userDb` opens no new connection.
- Without a caller (cron, `verify_jwt` off) or without the connection configured,
  the call rejects with a message that says why. It never uses the admin pool.
- It always uses the extended query protocol, so one call is one statement.
- Through the connector, `ctx.db.query` rejects with a message that names
  `ctx.userDb`. For a tool marked `read_only`, the `ctx.userDb` transaction is
  `READ ONLY`, so Postgres refuses a write.
- Direct calls, cron and the operator's `invoke_function`: `ctx.db` is unchanged.

## Limits, to be documented

- The block catches mistakes, not intent. A function can still use a service key
  from its environment, or write through `/rest/v1` with the user's token (within
  that user's row-level security).
- `authenticator` may assume `service_role`. A tool that builds SQL text from its
  arguments can therefore be made to switch to `service_role` inside its one
  statement and read every table that role can reach, and change them unless the
  tool is `read_only`; `read_only` does not prevent the reading. Arguments belong
  in parameters. The real fix, a separate login role that may assume only `anon`
  and `authenticated`, is a follow-up.
- A `service_role` caller (a service-role key, the operator's `invoke_function`)
  runs `ctx.userDb` as `service_role`, which bypasses row-level security.
- `read_only` is enforced for `ctx.userDb` through the connector only. A direct
  call to the same function gets a read-write transaction, still as the caller.

## Checks

- Unit tests for the claims the handle runs with, the refusals, and the exact
  statements it sends (on a fake pool).
- The connector's integration script gains a table with row-level security and
  two tools: a connected user sees only their own rows; `ctx.db` is refused
  through the connector; a write is refused in a `read_only` tool and allowed,
  within row-level security, in another; two statements in one call are refused;
  a direct call applies the same row-level security through `ctx.userDb` and
  leaves `ctx.db` as it was.
- The existing checks of that script, the storage and realtime scripts, the build
  and the type check pass unchanged.

## Docs

The connector guide's "What the function receives" and its warning, the starter
code and the help line of the function editor, the operator MCP's documentation
text, the connection note in the operations guide, the changelog. Version 2.20.0,
changed by the owner on 2026-12-14: released together with the settings page as
2.19.0, which had not been released yet.

## Changed after the final review (2026-12-14)

- Every call starts with `DISCARD ALL`, its own round trip before the transaction:
  pooled connections otherwise carried session state (settings, temporary tables,
  advisory locks, `LISTEN`) into the next call, also another user's.
- `statement_timeout` is the time left before the function's deadline (start of
  the function plus `timeout_ms`), and a call made after the deadline is refused
  without running. The function's own timeout does not stop its code.
- The limits above are stated precisely, in the design and in the guide.
- In the changelog the refusal of `ctx.db` is listed as Breaking.
- Asked for by the owner after the review: `ctx.userDb` accepts only the roles
  `anon`, `authenticated` and `service_role` (Postgres would also accept `none`
  and `authenticator`, which run as `authenticator`), and both `authenticator`
  pools, this one and realtime's, log an error on an idle connection instead of
  leaving it to Node as an uncaught exception.

## Left to the builder

Wording, the pool's size, and the names of the test objects.
