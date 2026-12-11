import type { QueryResultRow } from "pg";
import { pool } from "@/lib/db";
import { hashToken, isMissingSchemaObject, newToken, TOKEN_PREFIX, verifyPkce } from "./pure";

// The only module that reads or writes auth.mcp_connections. Codes and tokens
// are stored as SHA-256 hex only; plaintext leaves this module once, to the caller.

export type ConnectorAuth = { connectionId: string; userId: string; email: string };
export type TokenSet = { accessToken: string; refreshToken: string; expiresIn: number };

const ACCESS_TTL_SECONDS = 3600;

// Alias `c` everywhere: auth.users has a created_at column too.
const PENDING = `c.revoked_at IS NULL AND c.code_hash IS NULL AND c.created_at > now() - interval '10 minutes'`;

// Connection ids reach us from the state parameter and form fields; a malformed
// one must be "not found", not a uuid cast error (500).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Before migration 0036 the table is missing: that means "nothing found", never
// a 500. isMissingSchemaObject needs the raw pg error, so it is checked here.
async function query<R extends QueryResultRow>(sql: string, params: unknown[]): Promise<R[]> {
  try {
    return (await pool().query<R>(sql, params)).rows;
  } catch (e) {
    if (isMissingSchemaObject(e)) return [];
    throw e;
  }
}

// Returns null only when the table is missing (migration 0036 not applied).
// The browser token (kept in a cookie, never in a URL) ties the rest of the flow
// to the browser that started it; the login nonce cannot, because it travels in
// the same URL as the connection id. The same token later serves the consent step.
export async function createPendingConnection(input: {
  clientId: string;
  redirectUri: string;
  resource: string | null;
  codeChallenge: string;
  clientState: string | null;
  userAgent: string | null;
  ip: string | null;
}): Promise<{ id: string; browserToken: string } | null> {
  const browserToken = newToken("consent");
  const rows = await query<{ id: string }>(
    `INSERT INTO auth.mcp_connections
       (client_id, redirect_uri, resource, code_challenge, client_state, user_agent, ip, consent_token_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      input.clientId,
      input.redirectUri,
      input.resource,
      input.codeChallenge,
      input.clientState,
      input.userAgent,
      input.ip,
      hashToken(browserToken),
    ],
  );
  const id = rows[0]?.id;
  return id ? { id, browserToken } : null;
}

export async function pendingMatchesBrowser(connectionId: string, browserToken: string): Promise<boolean> {
  if (!UUID_RE.test(connectionId)) return false;
  const rows = await query(
    `SELECT 1 FROM auth.mcp_connections c
      WHERE c.id = $1 AND c.user_id IS NULL AND c.consent_token_hash = $2 AND ${PENDING}`,
    [connectionId, hashToken(browserToken)],
  );
  return rows.length === 1;
}

export async function bindUser(connectionId: string, userId: string, browserToken: string): Promise<boolean> {
  if (!UUID_RE.test(connectionId)) return false;
  const rows = await query<{ id: string }>(
    `UPDATE auth.mcp_connections c
        SET user_id = $2
      WHERE c.id = $1 AND c.user_id IS NULL AND c.consent_token_hash = $3 AND ${PENDING}
      RETURNING c.id`,
    [connectionId, userId, hashToken(browserToken)],
  );
  return rows.length === 1;
}

export async function getPendingForConsent(
  connectionId: string,
  consentToken: string,
): Promise<{ redirectUri: string; clientState: string | null; email: string } | null> {
  if (!UUID_RE.test(connectionId)) return null;
  const rows = await query<{ redirect_uri: string; client_state: string | null; email: string }>(
    `SELECT c.redirect_uri, c.client_state, u.email
       FROM auth.mcp_connections c
       JOIN auth.users u ON u.id = c.user_id
      WHERE c.id = $1 AND c.consent_token_hash = $2 AND ${PENDING}`,
    [connectionId, hashToken(consentToken)],
  );
  const row = rows[0];
  return row ? { redirectUri: row.redirect_uri, clientState: row.client_state, email: row.email } : null;
}

export async function issueCode(
  connectionId: string,
  consentToken: string,
): Promise<{ code: string; redirectUri: string; clientState: string | null } | null> {
  if (!UUID_RE.test(connectionId)) return null;
  const code = newToken("code");
  // One statement: clearing consent_token_hash is what makes a second Allow fail.
  const rows = await query<{ redirect_uri: string; client_state: string | null }>(
    `UPDATE auth.mcp_connections c
        SET code_hash = $3,
            code_expires_at = now() + interval '5 minutes',
            consent_token_hash = NULL
      WHERE c.id = $1 AND c.user_id IS NOT NULL AND c.consent_token_hash = $2 AND ${PENDING}
      RETURNING c.redirect_uri, c.client_state`,
    [connectionId, hashToken(consentToken), hashToken(code)],
  );
  const row = rows[0];
  return row ? { code, redirectUri: row.redirect_uri, clientState: row.client_state } : null;
}

export async function denyConnection(
  connectionId: string,
  consentToken: string,
): Promise<{ redirectUri: string; clientState: string | null } | null> {
  if (!UUID_RE.test(connectionId)) return null;
  const rows = await query<{ redirect_uri: string; client_state: string | null }>(
    `DELETE FROM auth.mcp_connections c
      WHERE c.id = $1 AND c.user_id IS NOT NULL AND c.consent_token_hash = $2 AND ${PENDING}
      RETURNING c.redirect_uri, c.client_state`,
    [connectionId, hashToken(consentToken)],
  );
  const row = rows[0];
  return row ? { redirectUri: row.redirect_uri, clientState: row.client_state } : null;
}

// A code presented twice means it leaked: revoke whatever it produced (RFC 6749 §4.1.2).
async function revoke(connectionId: string): Promise<void> {
  await query(
    `UPDATE auth.mcp_connections SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
    [connectionId],
  );
}

export async function exchangeCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<TokenSet | null> {
  const rows = await query<{
    id: string;
    client_id: string;
    redirect_uri: string;
    code_challenge: string;
    used: boolean;
    live: boolean;
    user_ok: boolean;
  }>(
    `SELECT c.id, c.client_id, c.redirect_uri, c.code_challenge,
            c.code_used_at IS NOT NULL AS used,
            c.code_expires_at > now() AS live,
            u.id IS NOT NULL AND u.disabled_at IS NULL AS user_ok
       FROM auth.mcp_connections c
       LEFT JOIN auth.users u ON u.id = c.user_id
      WHERE c.code_hash = $1`,
    [hashToken(input.code)],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.used) {
    await revoke(row.id);
    return null;
  }
  // A failed attempt leaves the code unused, so the legitimate client can still redeem it.
  if (
    !row.live ||
    !row.user_ok ||
    row.client_id !== input.clientId ||
    row.redirect_uri !== input.redirectUri ||
    !verifyPkce(input.codeVerifier, row.code_challenge)
  ) {
    return null;
  }

  const accessToken = newToken("access");
  const refreshToken = newToken("refresh");
  // `code_used_at IS NULL` in the same statement: of two simultaneous exchanges only one matches.
  const updated = await query<{ id: string }>(
    `UPDATE auth.mcp_connections
        SET code_used_at = now(),
            access_token_hash = $2, access_expires_at = now() + make_interval(secs => $4),
            refresh_token_hash = $3, refresh_expires_at = now() + interval '30 days'
      WHERE id = $1 AND code_used_at IS NULL AND revoked_at IS NULL
      RETURNING id`,
    [row.id, hashToken(accessToken), hashToken(refreshToken), ACCESS_TTL_SECONDS],
  );
  if (updated.length !== 1) {
    // Lost the race to another exchange of the same code: that is a second use too.
    await revoke(row.id);
    return null;
  }
  return { accessToken, refreshToken, expiresIn: ACCESS_TTL_SECONDS };
}

export async function rotateTokens(refreshToken: string, clientId: string): Promise<TokenSet | null> {
  const accessToken = newToken("access");
  const nextRefresh = newToken("refresh");
  // A single UPDATE that matches on the old hash: a concurrent rotation re-checks
  // the WHERE against the row the winner wrote, finds a new hash and gets no row.
  const rows = await query<{ id: string }>(
    `UPDATE auth.mcp_connections c
        SET access_token_hash = $3, access_expires_at = now() + make_interval(secs => $5),
            refresh_token_hash = $4, refresh_expires_at = now() + interval '30 days'
      WHERE c.refresh_token_hash = $1
        AND c.revoked_at IS NULL
        AND c.refresh_expires_at > now()
        AND c.client_id = $2
        AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.user_id AND u.disabled_at IS NULL)
      RETURNING c.id`,
    [hashToken(refreshToken), clientId, hashToken(accessToken), hashToken(nextRefresh), ACCESS_TTL_SECONDS],
  );
  return rows.length === 1
    ? { accessToken, refreshToken: nextRefresh, expiresIn: ACCESS_TTL_SECONDS }
    : null;
}

export async function verifyAccessToken(plaintext: string): Promise<ConnectorAuth | null> {
  if (!plaintext.startsWith(TOKEN_PREFIX.access)) return null;
  const rows = await query<{ id: string; user_id: string; email: string }>(
    `SELECT c.id, c.user_id, u.email
       FROM auth.mcp_connections c
       JOIN auth.users u ON u.id = c.user_id
      WHERE c.access_token_hash = $1
        AND c.revoked_at IS NULL
        AND c.access_expires_at > now()
        AND u.disabled_at IS NULL`,
    [hashToken(plaintext)],
  );
  const row = rows[0];
  return row ? { connectionId: row.id, userId: row.user_id, email: row.email } : null;
}

// Best-effort freshness marker: a failed update must not fail the request.
export function touchConnection(connectionId: string): void {
  pool()
    .query(`UPDATE auth.mcp_connections SET last_used_at = now() WHERE id = $1`, [connectionId])
    .catch(() => {});
}

// Daily sweep: handshakes that never produced tokens, and grants whose refresh
// token died more than 30 days ago.
export async function pruneConnections(): Promise<void> {
  await query(
    `DELETE FROM auth.mcp_connections
      WHERE (access_token_hash IS NULL AND created_at < now() - interval '1 day')
         OR refresh_expires_at < now() - interval '30 days'`,
    [],
  );
}
