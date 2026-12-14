# `ctx.userDb` and the connector's block on `ctx.db` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give edge functions a database handle that runs as the caller (`ctx.userDb`), and refuse the admin handle (`ctx.db`) when a function runs as a tool of the MCP connector.

**Architecture:** A new module `dashboard/lib/user-db.ts` runs one statement per call in a transaction on the `authenticator` connection, with the caller's role and JWT claims set transaction-locally, exactly as PostgREST does for a request. `executeFunction` gains an options argument: the caller's verified claims, and a `connector` marker that swaps `ctx.db.query` for a refusal and makes `ctx.userDb` read-only for tools marked `read_only`. Every other path calls `executeFunction` as before.

**Tech Stack:** Next.js 16 dashboard (TypeScript), `pg` 8.21 (`queryMode: "extended"`), Postgres roles `authenticator` / `anon` / `authenticated` / `service_role`, `node --test` for unit tests, the existing local-only integration script.

**Spec:** `docs/superpowers/specs/2026-12-14-connector-tools-user-db-design.md`

## Global Constraints

- Branch `feat/connector-tools-user-db`, cut from `feat/mcp-connector-settings-page` (pull request 77). Nothing is pushed.
- The repository is public: no customer, person or host names in code, tests, docs or commit messages.
- `ctx.db.query` on every path except a connector tool call must stay the same call as today: `pool().query(sql, params)`.
- `ctx.userDb` never uses the admin pool, also not as a fallback.
- `dashboard/lib/user-db.ts` imports only `pg` (no `@/…` alias) and stays erasable TypeScript, so `node --test` can import it directly. Its pool is created on first use.
- Existing files that may change, and how:
  - `dashboard/lib/functions.ts`: `executeFunction`'s fourth argument, `ctx.userDb`, the connector refusal, the starter code's comment.
  - `dashboard/app/functions/v1/[name]/route.ts`: pass the verified claims to `executeFunction`. Nothing else.
  - `dashboard/lib/mcp-connector/tools.ts`: the `executeFunction` call's fourth argument. Nothing else.
  - `dashboard/scripts/mcp-connector-test.mjs`: new checks, the test table's setup and cleanup, the header comment.
  - `dashboard/lib/mcp/docs-content.ts`, `dashboard/lib/mcp/tools-platform.ts` (the `deploy_function` description string only), `dashboard/app/(app)/admin/functions/[name]/code/_components/CodeEditor.tsx` (the help line only).
  - `docs/MCP-CONNECTOR.md`, `docs/OPERATIONS.md`, `.env.example` (comment only), `CHANGELOG.md`, `dashboard/package.json`, `dashboard/package-lock.json`.
- Not edited: `dashboard/lib/db.ts`, `dashboard/lib/realtime-rls.ts`, `dashboard/lib/cron.ts`, `dashboard/middleware.ts`, `getFunction`'s SQL, any migration.
- Exact messages:
  - `ctx.userDb needs a caller with a role. This invocation has none: verify_jwt is off, or it was started by cron.`
  - `ctx.userDb is not available: REALTIME_RLS_DATABASE_URL is not set. It must point at the authenticator role, never at an admin role.`
  - `ctx.db is not available to a tool called through the MCP connector, because it bypasses the connected user's row-level security. Use ctx.userDb.query(sql, params): it runs as the connected user.`
- Version `2.19.0` → `2.20.0` in `dashboard/package.json` and `dashboard/package-lock.json` (both version fields); `CHANGELOG.md` gets a dated `[2.20.0]` section with an Added and a Changed entry.

## Review Focus

1. A JWT whose role `authenticator` may not assume (anything but `anon`, `authenticated`, `service_role`): Postgres must refuse the switch and the call must reject; nothing may run under another role. Not tested, because the script cannot sign such a token.
2. A query still running when the function's `timeout_ms` passes: `statement_timeout` must cancel it and the client must go back to the pool, so a hung query cannot hold one of the pool's connections. Not tested.
3. An installation without `REALTIME_RLS_DATABASE_URL`: nothing changes at startup or for `ctx.db`; only a `ctx.userDb` call rejects. The unit test covers the message; laziness of the pool is checked by reading.
4. A tool that builds SQL text from its arguments: one call is one statement (tested in Task 2), but a `DO` block can still change role inside it, because `authenticator` may assume `service_role`. The guide must tell authors to pass arguments as parameters. Wording only.
5. Every path that is not a connector tool call (direct call, cron, the operator's `invoke_function`): `ctx.db` is the same call as before. The direct call is tested in Task 2; cron and `invoke_function` are checked by reading, since their calls are not edited.

---

### Task 1: The user-scoped query

**Files:**
- Create: `dashboard/lib/user-db.ts`
- Test: `dashboard/scripts/user-db-unit-test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:

```ts
export type UserDbCaller = { id: string | null; email: string | null; role: string | null } | null;
export type UserDbOptions = {
  caller: UserDbCaller;
  claims?: Record<string, unknown>; // the caller's verified JWT payload
  readOnly: boolean;
  timeoutMs: number;
};
// The claims the query runs with: `claims` as given, else { sub, email, role }
// from `caller`. Throws the "needs a caller with a role" message when there is
// no caller, or no non-empty string role.
export function userDbClaims(caller: UserDbCaller, claims?: Record<string, unknown>): Record<string, unknown> & { role: string };
export function userDbQuery(opts: UserDbOptions, sql: string, params?: unknown[]): Promise<QueryResult>;
```

The pool is cached on `globalThis.__userDbPool` (the same pattern as `__realtimeRlsPool`), so the unit test can put a fake there.

- [ ] **Step 1: Write the failing tests** in `dashboard/scripts/user-db-unit-test.mjs` (`import * as u from "../lib/user-db.ts"`, `node:test`, `node:assert/strict`):

```js
const CALLER = { id: "u1", email: "a@example.com", role: "authenticated" };
const NO_CALLER = /^Error: ctx\.userDb needs a caller with a role\. This invocation has none: verify_jwt is off, or it was started by cron\.$/;

// Records every query; `fail` makes the statement with that text reject.
function fakePool(fail) {
  const sent = []; let released = 0;
  const client = {
    query: async (q, values) => {
      sent.push(typeof q === "string" ? { text: q, values } : q);
      if ((typeof q === "string" ? q : q.text) === fail) throw new Error("boom");
      return { rows: [{ n: 1 }], rowCount: 1 };
    },
    release: () => { released++; },
  };
  return { pool: { connect: async () => client }, sent, released: () => released };
}

test("claims: built from the caller when no payload is given", () => {
  assert.deepEqual(u.userDbClaims(CALLER), { sub: "u1", email: "a@example.com", role: "authenticated" });
});
test("claims: the verified payload is used as it is", () => {
  const payload = { sub: "u1", role: "authenticated", app: { team: 7 }, exp: 1 };
  assert.deepEqual(u.userDbClaims(CALLER, payload), payload);
});
test("claims: no caller, or no role, is refused", () => {
  assert.throws(() => u.userDbClaims(null), NO_CALLER);
  assert.throws(() => u.userDbClaims({ id: "u1", email: null, role: null }), NO_CALLER);
  assert.throws(() => u.userDbClaims(CALLER, { sub: "u1" }), NO_CALLER);
  assert.throws(() => u.userDbClaims(CALLER, { sub: "u1", role: "" }), NO_CALLER);
});
test("query: without the connection configured it rejects and names the variable", async () => {
  delete globalThis.__userDbPool; delete process.env.REALTIME_RLS_DATABASE_URL;
  await assert.rejects(u.userDbQuery({ caller: CALLER, readOnly: false, timeoutMs: 5000 }, "select 1"),
    /^Error: ctx\.userDb is not available: REALTIME_RLS_DATABASE_URL is not set\. It must point at the authenticator role, never at an admin role\.$/);
});
test("query: no caller rejects before a connection is taken", async () => {
  const f = fakePool(); globalThis.__userDbPool = f.pool;
  await assert.rejects(u.userDbQuery({ caller: null, readOnly: false, timeoutMs: 5000 }, "select 1"), NO_CALLER);
  assert.equal(f.sent.length, 0);
});
test("query: one transaction as the caller, the statement in extended mode", async () => {
  const f = fakePool(); globalThis.__userDbPool = f.pool;
  const r = await u.userDbQuery({ caller: CALLER, readOnly: false, timeoutMs: 5000 }, "select $1::int as n", [1]);
  assert.equal(r.rowCount, 1);
  assert.equal(f.sent.length, 4);
  assert.equal(f.sent[0].text, "BEGIN");
  assert.match(f.sent[1].text, /set_config\('role', \$1, true\).*set_config\('request\.jwt\.claims', \$2, true\).*set_config\('statement_timeout', \$3, true\)/s);
  assert.deepEqual(f.sent[1].values, ["authenticated", JSON.stringify({ sub: "u1", email: "a@example.com", role: "authenticated" }), "5000"]);
  assert.deepEqual(f.sent[2], { text: "select $1::int as n", values: [1], queryMode: "extended" });
  assert.equal(f.sent[3].text, "COMMIT");
  assert.equal(f.released(), 1);
});
test("query: read-only opens a READ ONLY transaction; no params still means extended mode", async () => {
  const f = fakePool(); globalThis.__userDbPool = f.pool;
  await u.userDbQuery({ caller: CALLER, readOnly: true, timeoutMs: 5000 }, "select 1");
  assert.equal(f.sent[0].text, "BEGIN READ ONLY");
  assert.deepEqual(f.sent[2], { text: "select 1", values: [], queryMode: "extended" });
});
test("query: a failing statement rolls back, releases the client and rejects with the error", async () => {
  const f = fakePool("select broken"); globalThis.__userDbPool = f.pool;
  await assert.rejects(u.userDbQuery({ caller: CALLER, readOnly: false, timeoutMs: 5000 }, "select broken"), /boom/);
  assert.equal(f.sent.at(-1).text, "ROLLBACK");
  assert.equal(f.released(), 1);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run from the repository root: `node --test dashboard/scripts/user-db-unit-test.mjs`
Expected: FAIL, the module `../lib/user-db.ts` cannot be found.

- [ ] **Step 3: Implement `dashboard/lib/user-db.ts`** with the exports above.

`userDbQuery` validates the claims first, then takes a client from the pool and sends, in order: `BEGIN` or `BEGIN READ ONLY`; one `SELECT` with the three `set_config(…, true)` calls in the order role, `request.jwt.claims`, `statement_timeout` (values: the role, the claims as JSON, `String(timeoutMs)`); the caller's statement as `{ text: sql, values: params ?? [], queryMode: "extended" }`; `COMMIT`. On any error: `ROLLBACK` (its own failure ignored), then rethrow. Always release the client. The pool: `new Pool({ connectionString: process.env.REALTIME_RLS_DATABASE_URL, max: 5, idleTimeoutMillis: 30_000 })`, created on first use; a missing variable throws the "is not available" message. Head the file with a comment that says why it must never be pointed at an admin role.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `node --test dashboard/scripts/user-db-unit-test.mjs`
Expected: 8 tests, 8 pass. Then `npx tsc --noEmit` in `dashboard/`: exit 0.

- [ ] **Step 5: Commit**

```bash
git add dashboard/lib/user-db.ts dashboard/scripts/user-db-unit-test.mjs
git commit -m "Add the user-scoped query behind ctx.userDb"
```

---

### Task 2: `ctx.userDb` in the runtime, the connector's block, docs and version

**Files:**
- Modify: `dashboard/lib/functions.ts`, `dashboard/app/functions/v1/[name]/route.ts`, `dashboard/lib/mcp-connector/tools.ts`
- Modify: `dashboard/lib/mcp/docs-content.ts`, `dashboard/lib/mcp/tools-platform.ts`, `dashboard/app/(app)/admin/functions/[name]/code/_components/CodeEditor.tsx`
- Modify: `docs/MCP-CONNECTOR.md`, `docs/OPERATIONS.md`, `.env.example`, `CHANGELOG.md`, `dashboard/package.json`, `dashboard/package-lock.json`
- Test: `dashboard/scripts/mcp-connector-test.mjs`

**Interfaces:**
- Consumes: `userDbQuery(opts, sql, params)` from Task 1.
- Produces:

```ts
export type ExecOptions = {
  claims?: Record<string, unknown>;   // the caller's verified JWT payload, for ctx.userDb
  connector?: { readOnly: boolean };  // set when the function runs as a connector tool
};
export async function executeFunction(fn: EdgeFunction, req: Request, caller?: FunctionCaller | null, opts?: ExecOptions): Promise<ExecResult>;
```

- [ ] **Step 1: Add the failing integration checks** to section "mcp" of `dashboard/scripts/mcp-connector-test.mjs`, after the check "call audited as the end user" and before "connector token refused by /functions/v1" (the user is disabled further down).

Setup, through the script's `admin` connection: `drop table if exists public.mcpc_test_notes`; create it with `id bigint generated always as identity primary key, owner uuid not null, body text not null`; enable row-level security; `create policy mcpc_test_own on public.mcpc_test_notes for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid())`; `grant select, insert on public.mcpc_test_notes to authenticated`; insert `(TEST_USER_ID, 'mine')` and `(gen_random_uuid(), 'theirs')`. `restoreState` drops the table, and so does the start of the block. The header comment says the script creates and drops this table.

Two functions with the same code, inserted with the block's `insertFn`: `userdb` (the block's `MCP`, which has `read_only: true`) and `userdb-rw` (`{ ...MCP, read_only: false }`):

```js
const b = (await req.json().catch(() => null)) ?? {};
if (b.token) return { authorization: req.headers.get("authorization") };
if (b.admin) return (await ctx.db.query("select count(*)::int as n from public.mcpc_test_notes")).rows[0];
if (b.write) {
  await ctx.userDb.query("insert into public.mcpc_test_notes (owner, body) values ($1, 'written')", [b.owner ?? ctx.user.id]);
  return { wrote: true };
}
if (b.multi) return (await ctx.userDb.query("select 1; select 2")).rows;
const r = await ctx.userDb.query(
  "select body, current_user::text as role, auth.uid()::text as uid from public.mcpc_test_notes order by body");
return { rows: r.rows };
```

Checks (`tool(name, args)` calls through the connector with `TOKEN` and returns the result; `json(res)` parses the object out of the wrapped text the way the echo checks do):

| Label | Passes when |
|---|---|
| `ctx.userDb: the tool sees only the connected user's rows` | `userdb {}` → `rows` is exactly `[{ body: "mine", role: "authenticated", uid: TEST_USER_ID }]` |
| `ctx.db is refused through the connector and the message names ctx.userDb` | `userdb { admin: true }` → `isError` and the text includes `Use ctx.userDb.query(sql, params)` |
| `read_only tool: a write through ctx.userDb is refused by Postgres` | `userdb { write: true }` → `isError` and the text matches `/read-only transaction/` |
| `after a refused write the next call still runs as the user` | `userdb {}` → one row, `mine` |
| `a tool not marked read_only writes as the user` | `userdb-rw { write: true }` → `wrote: true`, and `userdb {}` then returns `mine` and `written` |
| `...but not a row owned by someone else` | `userdb-rw { write: true, owner: <another uuid> }` → `isError`, text matches `/row-level security/` |
| `two statements in one ctx.userDb call are refused` | `userdb { multi: true }` → `isError`, text matches `/multiple commands/` |
| `direct call: ctx.userDb applies the same row-level security` | `POST /functions/v1/mcpc-test-userdb` with the JWT that `userdb { token: true }` returned → 200, bodies are `mine` and `written` only |
| `direct call: ctx.db is unchanged and sees every row` | the same call with `{ admin: true }` → 200 and `n === 3` |

- [ ] **Step 2: Run the script against the dev server and watch the new checks fail**

Run, with the local stack up, `npm run dev` in `dashboard/` and the test environment sourced: `npm run -s test:mcp-connector`
Expected: the 204 existing checks pass; the new checks fail, the first with a TypeError about `ctx.userDb` being undefined, except the last one, which passes already (the direct path is unchanged).

- [ ] **Step 3: Wire it in.**

- `dashboard/lib/functions.ts`: `executeFunction(fn, req, caller = null, opts: ExecOptions = {})`. In `ctx`: `db.query` is today's `pool().query(sql, params)` unless `opts.connector` is set, in which case it is an `async` function that throws the "ctx.db is not available to a tool…" message; `userDb.query(sql, params)` calls `userDbQuery({ caller, claims: opts.claims, readOnly: opts.connector?.readOnly === true, timeoutMs: fn.timeout_ms }, sql, params)`. The starter code's comment gains `ctx.userDb.query` ("Postgres query as the caller: their role and row-level security") below `ctx.db.query`.
- `dashboard/app/functions/v1/[name]/route.ts`: keep the payload `verifyJwtSignature` returned and pass it as `{ claims }`. Nothing else in the file changes.
- `dashboard/lib/mcp-connector/tools.ts`: pass `{ connector: { readOnly: tool.info.readOnly === true }, claims: <the payload of the token signed for this call> }`.

- [ ] **Step 4: Run the script again**

Run: `npm run -s test:mcp-connector`
Expected: RESULT: PASS, 213 checks (204 + 9). Then `node --test dashboard/scripts/user-db-unit-test.mjs dashboard/scripts/mcp-connector-unit-test.mjs`: all pass. `npx tsc --noEmit`: exit 0.

- [ ] **Step 5: Docs.**

- `docs/MCP-CONNECTOR.md`, "What the function receives": `ctx.userDb` is the way to read the database as the connected user; the warning now says that `ctx.db.query` is refused through the connector (from 2.20.0) and why; `read_only` is enforced for `ctx.userDb`; the three limits from the design; `REALTIME_RLS_DATABASE_URL` as a prerequisite for `ctx.userDb`; a short example next to the existing `/rest/v1` one; one sentence under the upgrade notes that a tool written for 2.18 or 2.19 with `ctx.db` now fails through the connector.
- `dashboard/lib/mcp/docs-content.ts`: the functions entry lists `ctx.userDb.query`; the connector entry replaces the `ctx.db` warning with the refusal and `ctx.userDb`.
- `dashboard/lib/mcp/tools-platform.ts`: `deploy_function`'s description names `ctx.userDb.query` beside `ctx.db.query`.
- `CodeEditor.tsx`: the help line lists `ctx.userDb.query`.
- `docs/OPERATIONS.md`: the direct-connection list gains the `ctx.userDb` pool (at most 5 `authenticator` connections per dashboard replica, only once a function has called `ctx.userDb`).
- `.env.example`: the comment above `REALTIME_RLS_DATABASE_URL` says `ctx.userDb` uses it too.
- `CHANGELOG.md`: `## [2.20.0] - 2026-12-14` with **Added** (`ctx.userDb`) and **Changed** (through the connector `ctx.db` is refused; `read_only` enforced for `ctx.userDb`; what a tool written for 2.18/2.19 must change).
- Version `2.20.0` in `dashboard/package.json` and both fields of `dashboard/package-lock.json`.

- [ ] **Step 6: Full verification on the production build**

Run `npm run build` in `dashboard/`: exit 0, 63 routes, the same list as on the base branch. Start the standalone server and run, with the test environment sourced: `npm run -s test:mcp-connector` (213 pass), `npm run -s test:storage-check` (13), `npm run -s test:realtime-rls` (9), and both unit test files. `git diff --stat feat/mcp-connector-settings-page` lists only the files this plan names. Restore `dashboard/next-env.d.ts` and `dashboard/tsconfig.tsbuildinfo` if the tools changed them.

- [ ] **Step 7: Commit**

```bash
git add dashboard/lib dashboard/app dashboard/scripts docs/MCP-CONNECTOR.md docs/OPERATIONS.md .env.example CHANGELOG.md dashboard/package.json dashboard/package-lock.json
git commit -m "Run connector tools as the user: ctx.userDb, and refuse ctx.db through the connector (2.20.0)"
```
