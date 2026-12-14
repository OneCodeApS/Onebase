import { Pool, type QueryResult } from "pg";

// ctx.userDb: one query as the function's caller. The connection is the
// `authenticator` login (no BYPASSRLS); inside a transaction the role becomes the
// caller's JWT role and request.jwt.claims their claims, as PostgREST sets them,
// so the tables' row-level security decides what they see.
//
// CRITICAL: REALTIME_RLS_DATABASE_URL must never point at an admin or BYPASSRLS
// role, and this module must never fall back to the dashboard's own pool. Either
// would hand every caller every row.
//
// No `@/` imports and erasable TypeScript only: the unit test imports this file
// with plain Node.

declare global {
  // eslint-disable-next-line no-var
  var __userDbPool: Pool | undefined;
}

export type UserDbCaller = { id: string | null; email: string | null; role: string | null } | null;

export type UserDbOptions = {
  caller: UserDbCaller;
  // The caller's verified JWT payload. Without it the claims are built from `caller`.
  claims?: Record<string, unknown>;
  readOnly: boolean;
  // When the function's time limit runs out (epoch milliseconds).
  deadline: number;
};

const NO_CALLER =
  "ctx.userDb needs a caller with a role. This invocation has none: verify_jwt is off, or it was started by cron.";
const BAD_ROLE =
  "ctx.userDb runs only as anon, authenticated or service_role, and this caller's role is none of them.";
// PostgREST's three roles. authenticator may also set itself or `none`, which
// would run the statement as authenticator, so those are refused here.
const ROLES = new Set(["anon", "authenticated", "service_role"]);
const TIMED_OUT = "ctx.userDb: the function's time limit has passed, so the query was not run.";
const NOT_CONFIGURED =
  "ctx.userDb is not available: REALTIME_RLS_DATABASE_URL is not set. It must point at the authenticator role, never at an admin role.";

// Created on first use, so an installation whose functions never call
// ctx.userDb opens no connection. Direct to Postgres like realtime's pool (the
// same URL), but a pool of its own: a slow tool must not starve realtime's
// per-subscriber checks.
function userDbPool(): Pool {
  if (!globalThis.__userDbPool) {
    const connectionString = process.env.REALTIME_RLS_DATABASE_URL;
    if (!connectionString) throw new Error(NOT_CONFIGURED);
    const created = new Pool({ connectionString, max: 5, idleTimeoutMillis: 30_000 });
    // An idle connection that dies (a Postgres restart, a terminated backend) is
    // reported on the pool, which has already dropped it. Without a listener Node
    // would treat the event as an uncaught exception.
    created.on("error", (e) => console.error("[user-db] idle connection error:", e.message));
    globalThis.__userDbPool = created;
  }
  return globalThis.__userDbPool;
}

// The claims the query runs with. Postgres reads the role from them, and
// auth.uid() / auth.jwt() read the rest, exactly as for a /rest/v1 request.
export function userDbClaims(
  caller: UserDbCaller,
  claims?: Record<string, unknown>,
): Record<string, unknown> & { role: string } {
  const c = claims ?? (caller ? { sub: caller.id, email: caller.email, role: caller.role } : null);
  if (!c || typeof c.role !== "string" || c.role === "") throw new Error(NO_CALLER);
  if (!ROLES.has(c.role)) throw new Error(BAD_ROLE);
  return c as Record<string, unknown> & { role: string };
}

export async function userDbQuery(opts: UserDbOptions, sql: string, params?: unknown[]): Promise<QueryResult> {
  const claims = userDbClaims(opts.caller, opts.claims);
  const client = await userDbPool().connect();
  // The function's own timeout does not stop its code, and waiting for a
  // connection can outlast it: nothing runs as the user after the deadline.
  const left = opts.deadline - Date.now();
  if (left <= 0) {
    client.release();
    throw new Error(TIMED_OUT);
  }
  try {
    // pg-pool hands out the connection released last, so whatever a statement
    // left at session level (settings, temporary tables, advisory locks, LISTEN)
    // would reach the next call, also another user's. Its own round trip: it
    // cannot run inside a transaction. Safe with pg here, because this module
    // sends only unnamed statements, which DEALLOCATE ALL does not affect.
    await client.query("DISCARD ALL");
    await client.query(opts.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    // Transaction-local, so nothing outlives COMMIT or ROLLBACK. Postgres
    // refuses a role that authenticator may not assume. statement_timeout is the
    // time left, at least 1 ms: 0 would mean no limit.
    await client.query(
      "SELECT set_config('role', $1, true), set_config('request.jwt.claims', $2, true), set_config('statement_timeout', $3, true)",
      [claims.role, JSON.stringify(claims), String(left)],
    );
    // The extended protocol also without parameters: one call is one statement,
    // so a COMMIT cannot be appended to leave the transaction and its role.
    // (@types/pg does not declare queryMode; pg has it since 8.11.)
    const statement = { text: sql, values: params ?? [], queryMode: "extended" as const };
    const result = await client.query(statement);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
