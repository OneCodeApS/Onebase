import { Pool, type QueryResult } from "pg";

// ctx.userDb: one query as the function's caller, the way PostgREST runs a
// request. The connection is the `authenticator` login (no BYPASSRLS); inside a
// transaction the role becomes the caller's JWT role and request.jwt.claims
// their claims, so the tables' row-level security decides what they see.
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
  timeoutMs: number;
};

const NO_CALLER =
  "ctx.userDb needs a caller with a role. This invocation has none: verify_jwt is off, or it was started by cron.";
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
    globalThis.__userDbPool = new Pool({ connectionString, max: 5, idleTimeoutMillis: 30_000 });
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
  return c as Record<string, unknown> & { role: string };
}

export async function userDbQuery(opts: UserDbOptions, sql: string, params?: unknown[]): Promise<QueryResult> {
  const claims = userDbClaims(opts.caller, opts.claims);
  const client = await userDbPool().connect();
  try {
    await client.query(opts.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    // Transaction-local, so nothing outlives COMMIT or ROLLBACK on the pooled
    // connection. Postgres refuses a role that authenticator may not assume.
    await client.query(
      "SELECT set_config('role', $1, true), set_config('request.jwt.claims', $2, true), set_config('statement_timeout', $3, true)",
      [claims.role, JSON.stringify(claims), String(opts.timeoutMs)],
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
