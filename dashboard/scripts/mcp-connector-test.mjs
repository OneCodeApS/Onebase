#!/usr/bin/env node
// End-user MCP connector integration test (migration 0036).
//
// FOR A LOCAL TEST DATABASE ONLY. While it runs, the script replaces the
// Microsoft provider's stored configuration with test values and switches the
// provider off and on (Microsoft sign-in breaks meanwhile), writes an enabled
// `mcp_connector` settings row, and, with PG_SUPERUSER_URL, renames
// auth.mcp_connections and _dashboard.functions.mcp for a moment. The finally
// block puts the settings row and the provider row back and deletes everything
// the script created (all named `mcpc-test-*`, and the table
// `public.mcpc_test_notes`); a killed run cannot. So it
// refuses to start unless the database hosts and the dashboard host are
// localhost, 127.0.0.1 or ::1. MCPC_TEST_ALLOW_REMOTE=1 overrides that.
//
// One file, one section per concern. The DASHBOARD SERVER must be running
// against the same database.
//
// Required env:
//   DATABASE_URL  — the dashboard's own admin connection (role dashboard_admin)
// Optional env:
//   ST_HOST (default 127.0.0.1)  ST_PORT (default 3000)
//   PG_SUPERUSER_URL — owner of migration 0036's objects, for the "before migration" section
//   PGRST_URL — PostgREST's base URL, for the check that it refuses a connector token
//   MCPC_TEST_ALLOW_REMOTE=1 — run against hosts that are not local

import { createHash, randomBytes } from "node:crypto";
import { request as nodeRequest } from "node:http";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";

const BASE = `http://${process.env.ST_HOST ?? "127.0.0.1"}:${Number(process.env.ST_PORT ?? 3000)}`;
const DB = process.env.DATABASE_URL;
if (!DB) {
  console.error("Set DATABASE_URL in the environment.");
  process.exit(2);
}

// Before the first connection or request. The hosts come from pg's own parsing, so a
// host in the query string or PGHOST counts; constructing a client does not connect.
if (process.env.MCPC_TEST_ALLOW_REMOTE !== "1") {
  const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  const targets = [["DATABASE_URL", new pg.Client({ connectionString: DB }).host], ["ST_HOST", new URL(BASE).hostname]];
  if (process.env.PG_SUPERUSER_URL) {
    targets.push(["PG_SUPERUSER_URL", new pg.Client({ connectionString: process.env.PG_SUPERUSER_URL }).host]);
  }
  const remote = targets.filter(([, host]) => !LOCAL.has(host)).map(([name]) => name);
  if (remote.length > 0) {
    console.error(`Refusing to run: ${remote.join(" and ")} ${remote.length > 1 ? "do" : "does"} not point at localhost, 127.0.0.1 or ::1.
This script is for a local test database only. While it runs it replaces the Microsoft
provider's configuration with test values and switches the provider off and on, writes an
enabled mcp_connector setting, and with PG_SUPERUSER_URL renames auth.mcp_connections and
_dashboard.functions.mcp. Set MCPC_TEST_ALLOW_REMOTE=1 to run it anyway.`);
    process.exit(2);
  }
}

const PREFIX = "mcpc-test-";
const SETTING_KEY = "mcp_connector";

const admin = new pg.Client({ connectionString: DB, application_name: "mcp-connector-test" });
await admin.connect();

// The "before migration" section hides migration 0036's table and column under these
// names. A run killed inside it would leave them hidden, so every run first puts them
// back. Each rename runs only while the hidden name exists and the real one does not.
const UNHIDE_0036 = `do $$ begin
  if to_regclass('auth.mcp_connections_hidden') is not null and to_regclass('auth.mcp_connections') is null then
    alter table auth.mcp_connections_hidden rename to mcp_connections;
  end if;
  if exists (select 1 from pg_attribute where attrelid = '_dashboard.functions'::regclass and attname = 'mcp_hidden' and not attisdropped)
     and not exists (select 1 from pg_attribute where attrelid = '_dashboard.functions'::regclass and attname = 'mcp' and not attisdropped) then
    alter table _dashboard.functions rename column mcp_hidden to mcp;
  end if;
end $$`;

// Renaming needs the objects' owner, not the dashboard role.
async function asSuperuser(sql) {
  const su = new pg.Client({ connectionString: process.env.PG_SUPERUSER_URL, application_name: "mcp-connector-test" });
  await su.connect();
  try {
    await su.query("set lock_timeout = '10s'"); // a rename stuck behind a lock fails instead of hanging the run
    await su.query(sql);
  } finally {
    await su.end();
  }
}
if (process.env.PG_SUPERUSER_URL) await asSuperuser(UNHIDE_0036);
else if ((await admin.query(`select to_regclass('auth.mcp_connections_hidden') is not null
    or exists (select 1 from pg_attribute where attrelid = '_dashboard.functions'::regclass
               and attname = 'mcp_hidden' and not attisdropped) as hidden`)).rows[0].hidden) {
  // Only the objects' owner can rename them back; the dashboard role cannot.
  console.error("Objects are still hidden by an interrupted run. Run again with PG_SUPERUSER_URL set to restore them.");
  await admin.end();
  process.exit(2);
}

let failures = 0;
function check(label, condition) {
  console.log(`${condition ? "PASS" : "FAIL"} — ${label}`);
  if (!condition) failures++;
}

const sha256hex = (s) => createHash("sha256").update(s).digest("hex");

const http = (path, init) => fetch(`${BASE}${path}`, init);

const CLIENT = `${PREFIX}client`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const GOOD_SETTING = {
  enabled: true,
  client_id: CLIENT,
  redirect_uris: [REDIRECT],
  allowed_tenant_ids: ["11111111-2222-3333-4444-555555555555"],
  app_name: "MCPC Test App",
  instructions: "Test instructions.",
  consent: { title: "Connect <b>{app}</b>" },
};
const VERIFIER = "z".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

// null deletes the row (feature off); anything else becomes the row's value.
async function setConnectorSetting(value) {
  if (value === null) {
    await admin.query(`DELETE FROM _dashboard.settings WHERE key = $1`, [SETTING_KEY]);
    return;
  }
  await admin.query(
    `INSERT INTO _dashboard.settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [SETTING_KEY, JSON.stringify(value)],
  );
}

// One JSON-RPC POST with a bearer token; returns the parsed response (null on an empty body).
async function rpc(token, method, params = {}, path = "/mcp/v1/user") {
  const res = await http(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  try {
    return await res.json();
  } catch {
    return null;
  }
}

// Flips only the enabled flag, so the finally block's restore stays accurate.
async function setMicrosoftProvider(enabled) {
  await admin.query(`UPDATE auth.providers SET enabled = $1 WHERE name = 'microsoft'`, [enabled]);
}

// Node's fetch does not send an overridden Host header; node:http does.
const httpAsHost = (path, host) => new Promise((resolve, reject) => {
  const u = new URL(BASE);
  const req = nodeRequest({ host: u.hostname, port: u.port, path, headers: { host } }, (res) => {
    let body = "";
    res.on("data", (d) => (body += d));
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, json: () => JSON.parse(body) }));
  });
  req.on("error", reject);
  req.end();
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Saved state, so the finally block can put things back. rows[0] is undefined when a row
// did not exist, which is a real state to restore, so "was it read" is a separate flag.
let stateSaved = false;
let savedSetting;
let savedMicrosoft;

async function saveState() {
  savedSetting = (await admin.query(`SELECT value FROM _dashboard.settings WHERE key = $1`, [SETTING_KEY])).rows[0];
  savedMicrosoft = (await admin.query(`SELECT enabled, config FROM auth.providers WHERE name = 'microsoft'`)).rows[0];
  stateSaved = true;
}

// Each step is independent and must not fail when a table or row is missing.
async function restoreState() {
  const step = (sql, params) => admin.query(sql, params).catch(() => {});
  if (stateSaved) {
    await step(`DELETE FROM _dashboard.settings WHERE key = $1`, [SETTING_KEY]);
    if (savedSetting) {
      await step(`INSERT INTO _dashboard.settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())`, [
        SETTING_KEY,
        JSON.stringify(savedSetting.value),
      ]);
    }
  }
  if (stateSaved) {
    if (savedMicrosoft) {
      await step(`UPDATE auth.providers SET enabled = $1, config = $2::jsonb WHERE name = 'microsoft'`, [
        savedMicrosoft.enabled,
        JSON.stringify(savedMicrosoft.config),
      ]);
    } else {
      // No row before the run: delete one a section created.
      await step(`DELETE FROM auth.providers WHERE name = 'microsoft'`);
    }
  }
  // Before the connections go: the endpoint's rate-limit counters are keyed by connection id.
  await step(`DELETE FROM _dashboard.rate_limit_hits WHERE key IN
    (SELECT 'mcp_user:' || id FROM auth.mcp_connections WHERE client_id LIKE $1)`, [`${PREFIX}%`]);
  await step(`DELETE FROM auth.mcp_connections WHERE client_id LIKE $1`, [`${PREFIX}%`]);
  await step(`DELETE FROM auth.users WHERE email LIKE $1`, [`${PREFIX}%`]);
  await step(`DELETE FROM _dashboard.functions WHERE name LIKE $1`, [`${PREFIX}%`]);
  await step(`DROP TABLE IF EXISTS public.mcpc_test_notes`);
  // The audit rows the token's calls wrote stay: audit_log is an append-only chain.
  await step(`DELETE FROM _dashboard.access_tokens WHERE name LIKE $1`, [`${PREFIX}%`]);
}

try {
  await saveState();

  // section "schema"
  const cols = await admin.query(
    `select column_name from information_schema.columns
      where table_schema='auth' and table_name='mcp_connections'`);
  check("mcp_connections has 20 columns", cols.rowCount === 20);
  const mcpCol = await admin.query(
    `select data_type from information_schema.columns
      where table_schema='_dashboard' and table_name='functions' and column_name='mcp'`);
  check("functions.mcp is jsonb", mcpCol.rows[0]?.data_type === "jsonb");
  const rl = await admin.query(
    `select area, max_attempts, window_seconds from _dashboard.rate_limits
      where area in ('mcp_user','mcp_oauth') order by area`);
  check("rate limits seeded", JSON.stringify(rl.rows) === JSON.stringify([
    { area: "mcp_oauth", max_attempts: 300, window_seconds: 60 },
    { area: "mcp_user", max_attempts: 120, window_seconds: 60 },
  ]));
  const grants = await admin.query(
    `select r from unnest(array['anon','authenticated','authenticator']) r
      where has_table_privilege(r, 'auth.mcp_connections', 'select, insert, update, delete')`);
  check("no API role can touch mcp_connections", grants.rowCount === 0);
  check("the dashboard role can", (await admin.query(
    `select has_table_privilege('dashboard_admin', 'auth.mcp_connections', 'select, insert, update, delete') as ok`)).rows[0].ok);

  // section "token"
  const USER_ID = (await admin.query(
    `INSERT INTO auth.users (email) VALUES ($1)
     ON CONFLICT (email) DO UPDATE SET disabled_at = NULL RETURNING id`, [`${PREFIX}user@example.com`])).rows[0].id;
  await setConnectorSetting(GOOD_SETTING);
  await admin.query(
    `INSERT INTO auth.providers (name, enabled, config) VALUES ('microsoft', true, $1::jsonb)
     ON CONFLICT (name) DO UPDATE SET enabled = true, config = EXCLUDED.config`,
    [JSON.stringify({ client_id: `${PREFIX}ms-client`, client_secret: `${PREFIX}ms-secret` })]);
  await new Promise((done) => setTimeout(done, 6000)); // config cache TTL is 5 s

  // A row as it looks right after consent: user bound, code issued.
  async function insertConnection({ code, verifier, expiresInSeconds = 300 }) {
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const { rows } = await admin.query(
      `INSERT INTO auth.mcp_connections
         (client_id, redirect_uri, code_challenge, user_id, code_hash, code_expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
       RETURNING id`,
      [CLIENT, REDIRECT, challenge, USER_ID, sha256hex(code), expiresInSeconds]);
    return { id: rows[0].id, code };
  }

  const form = (o) => ({ method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(o) });
  const tokenReq = (o) => http("/auth/v1/oauth/token", form({ client_id: CLIENT, ...o }));

  // wrong verifier
  let c = await insertConnection({ code: "ob_mcpc_" + "1".repeat(64), verifier: "v".repeat(43) });
  let r = await tokenReq({ grant_type: "authorization_code", code: c.code,
    redirect_uri: REDIRECT, code_verifier: "w".repeat(43) });
  check("wrong verifier → 400 invalid_grant", r.status === 400 && (await r.json()).error === "invalid_grant");

  // happy path
  r = await tokenReq({ grant_type: "authorization_code", code: c.code,
    redirect_uri: REDIRECT, code_verifier: "v".repeat(43) });
  const t1 = await r.json();
  check("code exchange → 200", r.status === 200);
  check("token response shape", /^ob_mcpa_[0-9a-f]{64}$/.test(t1.access_token)
    && /^ob_mcpr_[0-9a-f]{64}$/.test(t1.refresh_token)
    && t1.token_type === "Bearer" && t1.expires_in === 3600);
  check("no-store", r.headers.get("cache-control") === "no-store");

  // reuse revokes
  r = await tokenReq({ grant_type: "authorization_code", code: c.code,
    redirect_uri: REDIRECT, code_verifier: "v".repeat(43) });
  check("code reuse → invalid_grant", (await r.json()).error === "invalid_grant");
  check("reuse revoked the connection",
    (await admin.query(`select revoked_at from auth.mcp_connections where id=$1`, [c.id])).rows[0].revoked_at !== null);

  // expired code, wrong redirect_uri, wrong client, unknown grant
  c = await insertConnection({ code: "ob_mcpc_" + "2".repeat(64), verifier: "v".repeat(43), expiresInSeconds: -1 });
  r = await tokenReq({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, code_verifier: "v".repeat(43) });
  check("expired code → invalid_grant", (await r.json()).error === "invalid_grant");
  c = await insertConnection({ code: "ob_mcpc_" + "3".repeat(64), verifier: "v".repeat(43) });
  r = await tokenReq({ grant_type: "authorization_code", code: c.code, redirect_uri: "https://evil.example/cb", code_verifier: "v".repeat(43) });
  check("wrong redirect_uri → invalid_grant", (await r.json()).error === "invalid_grant");
  r = await http("/auth/v1/oauth/token", form({ client_id: "other", grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, code_verifier: "v".repeat(43) }));
  check("wrong client → 401 invalid_client", r.status === 401 && (await r.json()).error === "invalid_client");
  r = await tokenReq({ grant_type: "password" });
  check("other grant → unsupported_grant_type", (await r.json()).error === "unsupported_grant_type");
  r = await tokenReq({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, code_verifier: "v".repeat(43), resource: "https://other.example/mcp" });
  check("foreign resource → invalid_target", (await r.json()).error === "invalid_target");

  // refresh: rotation, old token dead, two at once
  c = await insertConnection({ code: "ob_mcpc_" + "4".repeat(64), verifier: "v".repeat(43) });
  const a = await (await tokenReq({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, code_verifier: "v".repeat(43) })).json();
  const b = await (await tokenReq({ grant_type: "refresh_token", refresh_token: a.refresh_token })).json();
  check("refresh issues new tokens", b.access_token && b.access_token !== a.access_token && b.refresh_token !== a.refresh_token);
  r = await tokenReq({ grant_type: "refresh_token", refresh_token: a.refresh_token });
  check("old refresh token → invalid_grant", (await r.json()).error === "invalid_grant");
  const [x, y] = await Promise.all([
    tokenReq({ grant_type: "refresh_token", refresh_token: b.refresh_token }),
    tokenReq({ grant_type: "refresh_token", refresh_token: b.refresh_token })]);
  check("two refreshes at once: exactly one wins", [x.status, y.status].sort().join() === "200,400");

  // The winner's tokens are what Task 7 calls the user endpoint with.
  const won = await (x.status === 200 ? x : y).json();
  const TOKEN = won.access_token;
  const REFRESH = won.refresh_token;
  const CONNECTION_ID = c.id;
  check("the winner's tokens are the stored ones", (await admin.query(
    `select access_token_hash = $2 and refresh_token_hash = $3 as ok from auth.mcp_connections where id = $1`,
    [CONNECTION_ID, sha256hex(String(TOKEN)), sha256hex(String(REFRESH))])).rows[0].ok);

  // Revoking is the operator's kill switch: both tokens of a revoked connection stop at once.
  const listAs = (token) => http("/mcp/v1/user", { method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  c = await insertConnection({ code: "ob_mcpc_" + "7".repeat(64), verifier: "v".repeat(43) });
  const rv0 = await (await tokenReq({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, code_verifier: "v".repeat(43) })).json();
  const rv = await (await tokenReq({ grant_type: "refresh_token", refresh_token: rv0.refresh_token })).json();
  check("control: a fresh connection refreshes and its access token works",
    typeof rv.refresh_token === "string" && (await listAs(rv.access_token)).status === 200);
  await admin.query(`update auth.mcp_connections set revoked_at = now() where id = $1`, [c.id]);
  check("revoked connection: access token → 401", (await listAs(rv.access_token)).status === 401);
  r = await tokenReq({ grant_type: "refresh_token", refresh_token: rv.refresh_token });
  check("revoked connection: refresh token → invalid_grant", (await r.json()).error === "invalid_grant");

  // A user disabled between consent and the code exchange gets no tokens.
  c = await insertConnection({ code: "ob_mcpc_" + "8".repeat(64), verifier: "v".repeat(43) });
  const exchange8 = () => tokenReq({ grant_type: "authorization_code", code: c.code, redirect_uri: REDIRECT, code_verifier: "v".repeat(43) });
  await admin.query(`update auth.users set disabled_at = now() where id = $1`, [USER_ID]);
  r = await exchange8();
  check("disabled user at code exchange → invalid_grant", (await r.json()).error === "invalid_grant");
  await admin.query(`update auth.users set disabled_at = null where id = $1`, [USER_ID]);
  check("control: re-enabled, the same code exchanges", (await exchange8()).status === 200);
  // section "discovery"
  const prm = await http("/mcp/v1/user/.well-known/oauth-protected-resource");
  const prmDoc = await prm.json();
  check("PRM 200", prm.status === 200);
  check("PRM resource ends with /mcp/v1/user", prmDoc.resource.endsWith("/mcp/v1/user"));
  check("PRM names the issuer", prmDoc.authorization_servers[0] === prmDoc.resource.replace("/mcp/v1/user", "/auth/v1/oauth"));
  const asDoc = await (await http("/auth/v1/oauth/.well-known/openid-configuration")).json();
  check("AS metadata endpoints", asDoc.authorization_endpoint === asDoc.issuer + "/authorize"
    && asDoc.token_endpoint === asDoc.issuer + "/token" && asDoc.jwks_uri === asDoc.issuer + "/jwks");
  check("AS metadata: S256 only, public client, no registration",
    JSON.stringify(asDoc.code_challenge_methods_supported) === '["S256"]'
    && JSON.stringify(asDoc.token_endpoint_auth_methods_supported) === '["none"]'
    && asDoc.registration_endpoint === undefined);
  check("AS metadata parses as OIDC", Array.isArray(asDoc.subject_types_supported)
    && Array.isArray(asDoc.id_token_signing_alg_values_supported));
  check("JWKS is an empty key set", JSON.stringify(await (await http("/auth/v1/oauth/jwks")).json()) === '{"keys":[]}');

  // root fallback answers only on the API host
  const apiHost = new URL(prmDoc.resource).host;
  r = await httpAsHost("/.well-known/oauth-protected-resource/mcp/v1/user", apiHost);
  check("root PRM on API host → 200, same document", r.status === 200 && r.json().resource === prmDoc.resource);
  r = await httpAsHost("/.well-known/oauth-authorization-server/auth/v1/oauth", apiHost);
  check("root AS metadata on API host → 200", r.status === 200);
  r = await httpAsHost("/.well-known/oauth-protected-resource/mcp/v1/user", "dashboard.other.example");
  check("root PRM on another host → 404", r.status === 404);
  r = await httpAsHost("/.well-known/security.txt", apiHost);
  check("any other well-known path behaves as today (login redirect)", r.status >= 300 && r.status < 400
    && (r.headers.location ?? "").includes("/login"));

  // section "off": malformed row, then no row, then Microsoft provider disabled
  const ALL = [["GET", "/mcp/v1/user/.well-known/oauth-protected-resource"],
    ["GET", "/auth/v1/oauth/.well-known/openid-configuration"], ["GET", "/auth/v1/oauth/jwks"],
    ["GET", "/auth/v1/oauth/authorize"], ["GET", "/auth/v1/oauth/consent"],
    ["POST", "/auth/v1/oauth/token"], ["POST", "/mcp/v1/user"]];
  const OFF = [
    ["malformed row", () => setConnectorSetting({ enabled: true, client_id: "x", redirect_uris: "nope" })],
    ["no row", () => setConnectorSetting(null)],
    ["valid row, Microsoft provider disabled", async () => { await setConnectorSetting(GOOD_SETTING); await setMicrosoftProvider(false); }],
  ];
  for (const [label, apply] of OFF) {
    await apply(); await sleep(6000);
    for (const [method, path] of ALL) {
      for (const m of [method, "OPTIONS"]) {
        const res = await http(path, { method: m, redirect: "manual" });
        check(`${label}: ${m} ${path} → 404`, res.status === 404);
      }
    }
    // The root discovery paths are public in the middleware: off, the route must answer 404 even on the API host.
    for (const name of ["oauth-protected-resource", "oauth-authorization-server", "openid-configuration"]) {
      r = await httpAsHost(`/.well-known/${name}`, apiHost);
      check(`${label}: GET /.well-known/${name} on the API host → 404`, r.status === 404);
    }
  }
  await setMicrosoftProvider(true); await setConnectorSetting(GOOD_SETTING); await sleep(6000);

  // section "callback today": pins what the Microsoft callback does for today's
  // two-part state, and for any state while the connector is off. Run before and
  // after the connector branch was added; the results must not change.
  const TEST_USER_ID = USER_ID;
  const TEST_EMAIL = `${PREFIX}user@example.com`;
  r = await http(`/auth/v1/microsoft/callback?code=x&state=abc.`, { headers: { cookie: "auth_ms_nonce=zzz" }, redirect: "manual" });
  check("legacy state unchanged → JSON invalid_state", r.status === 400 && (await r.json()).error === "invalid_state");
  r = await http(`/auth/v1/microsoft/callback?state=abc.`, { headers: { cookie: "auth_ms_nonce=abc" }, redirect: "manual" });
  check("legacy: missing code → JSON missing_code", r.status === 400 && (await r.json()).error === "missing_code");
  r = await http(`/auth/v1/microsoft/callback?error=access_denied&state=abc.`, { headers: { cookie: "auth_ms_nonce=abc" }, redirect: "manual" });
  const pe = await r.json();
  check("legacy: provider error → JSON provider_error", r.status === 400 && pe.error === "provider_error" && pe.detail === "access_denied");
  // with the connector off, a three-part state for a real pending row reaches only today's code
  const offId = (await admin.query(
    `insert into auth.mcp_connections (client_id, redirect_uri, code_challenge) values ($1, $2, $3) returning id`,
    [CLIENT, REDIRECT, CHALLENGE])).rows[0].id;
  await setConnectorSetting(null); await sleep(6000);
  r = await http(`/auth/v1/microsoft/callback?code=x&state=${"a".repeat(32)}.mcp.${offId}`,
    { headers: { cookie: "auth_ms_nonce=different" }, redirect: "manual" });
  check("connector off: three-part state gets today's JSON invalid_state", r.status === 400
    && (r.headers.get("content-type") ?? "").includes("application/json") && (await r.json()).error === "invalid_state");
  await setConnectorSetting(GOOD_SETTING); await sleep(6000);

  // section "authorize"
  const authz = (o, headers) => http("/auth/v1/oauth/authorize?" + new URLSearchParams({
    response_type: "code", client_id: CLIENT, redirect_uri: REDIRECT,
    code_challenge: CHALLENGE, code_challenge_method: "S256", state: "st-1", ...o }), { redirect: "manual", headers });

  // next.config.ts's global CSP header wins over the page's own, so the stricter policy rides in a meta tag.
  const STRICT_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`;
  r = await authz({ client_id: "other" });
  check("unknown client → 400 page, no redirect", r.status === 400 && !r.headers.get("location"));
  check("error page carries the default-src 'none' meta policy", (await r.text()).includes(STRICT_CSP_META));
  r = await authz({ redirect_uri: "https://evil.example/cb" });
  check("unlisted redirect_uri → 400 page, no redirect", r.status === 400 && !r.headers.get("location"));
  r = await authz({ redirect_uri: REDIRECT + "/" });
  check("redirect_uri is an exact match", r.status === 400);
  for (const [label, o, err] of [
    ["missing challenge", { code_challenge: "" }, "invalid_request"],
    ["plain method", { code_challenge_method: "plain" }, "invalid_request"],
    ["missing method", { code_challenge_method: "" }, "invalid_request"],
    ["token response type", { response_type: "token" }, "unsupported_response_type"],
    ["foreign resource", { resource: "https://other.example/mcp" }, "invalid_target"]]) {
    r = await authz(o);
    const loc = new URL(r.headers.get("location") ?? "http://x");
    check(`${label} → redirect with ${err} and state`, r.status === 302
      && loc.origin + loc.pathname === REDIRECT
      && loc.searchParams.get("error") === err && loc.searchParams.get("state") === "st-1");
  }
  // Authorize needs no login and keeps a row for a day, so what it stores is bounded:
  // a malformed challenge or an over-long state is refused before any row is written.
  const clientRows = async () => Number((await admin.query(
    `select count(*) from auth.mcp_connections where client_id = $1`, [CLIENT])).rows[0].count);
  for (const [label, o, echoed] of [
    ["42-character challenge", { code_challenge: CHALLENGE.slice(1) }, "st-1"],
    ["challenge with a +", { code_challenge: "+" + CHALLENGE.slice(1) }, "st-1"],
    ["2,001-character state", { state: "s".repeat(2001) }, null]]) {
    const before = await clientRows();
    r = await authz(o);
    const loc = new URL(r.headers.get("location") ?? "http://x");
    check(`${label} → redirect with invalid_request, state ${echoed ? "echoed" : "not echoed"}, no row`, r.status === 302
      && loc.origin + loc.pathname === REDIRECT && loc.searchParams.get("error") === "invalid_request"
      && loc.searchParams.get("state") === echoed && (await clientRows()) === before);
  }
  r = await authz({}, { "user-agent": "u".repeat(600) });
  check("stored user agent is cut to 500 characters", (await admin.query(
    `select length(user_agent) as n from auth.mcp_connections where id = $1`,
    [new URL(r.headers.get("location")).searchParams.get("state").split(".")[2]])).rows[0]?.n === 500);
  r = await authz({});
  const ms = new URL(r.headers.get("location"));
  const st = ms.searchParams.get("state").split(".");
  check("valid request → Microsoft", r.status === 302 && ms.host === "login.microsoftonline.com");
  check("state is nonce.mcp.<id>", st.length === 3 && st[1] === "mcp");
  check("nonce cookie set", /auth_ms_nonce=/.test(r.headers.get("set-cookie") ?? ""));
  // The browser token: an mcp_consent cookie that never appears in a URL.
  const consentCookieOf = (res) => res.headers.getSetCookie().find((s) => s.startsWith("mcp_consent=")) ?? "";
  const browserTokenOf = (res) => consentCookieOf(res).split(";")[0].slice("mcp_consent=".length);
  const browserCookie = consentCookieOf(r);
  const browserToken = browserTokenOf(r);
  check("browser token cookie set: HttpOnly, Path=/auth/v1", /^ob_mcps_[0-9a-f]{64}$/.test(browserToken)
    && /;\s*HttpOnly(;|$)/i.test(browserCookie) && /;\s*Path=\/auth\/v1(;|$)/i.test(browserCookie));
  const row = (await admin.query(`select * from auth.mcp_connections where id=$1`, [st[2]])).rows[0];
  check("pending row stored", row.client_state === "st-1" && row.code_challenge === CHALLENGE && row.user_id === null);
  check("pending row holds the browser token's hash", row.consent_token_hash === sha256hex(browserToken));

  // callback: a connector state with a wrong nonce ends on an error page
  r = await http(`/auth/v1/microsoft/callback?code=x&state=${st[0]}.mcp.${st[2]}`,
    { headers: { cookie: "auth_ms_nonce=different" }, redirect: "manual" });
  check("callback, bad nonce → HTML error, no redirect", r.status === 400
    && (r.headers.get("content-type") ?? "").startsWith("text/html") && !r.headers.get("location"));
  // callback: the right nonce without the browser token is refused before any code exchange
  // (an exchange of the fake code would answer 502, not the expired page)
  for (const [label, cookie] of [
    ["no browser token", `auth_ms_nonce=${st[0]}`],
    ["wrong browser token", `auth_ms_nonce=${st[0]}; mcp_consent=ob_mcps_${"6".repeat(64)}`]]) {
    r = await http(`/auth/v1/microsoft/callback?code=x&state=${st[0]}.mcp.${st[2]}`,
      { headers: { cookie }, redirect: "manual" });
    check(`callback, right nonce, ${label} → expired page, row unbound`, r.status === 400
      && (await r.text()).includes("This sign-in link has expired")
      && (await admin.query(`select user_id from auth.mcp_connections where id=$1`, [st[2]])).rows[0].user_id === null);
  }
  // callback: the right nonce and the right browser token pass that gate and reach the code
  // exchange, which fails for the fake code. This may send one request to Microsoft's token
  // endpoint, carrying only the test provider's fake values; without network access the
  // failed request is caught the same way as a refused code, so the answer is the same.
  {
    const res = await authz({});
    const [nonce, , id] = new URL(res.headers.get("location")).searchParams.get("state").split(".");
    r = await http(`/auth/v1/microsoft/callback?code=x&state=${nonce}.mcp.${id}`,
      { headers: { cookie: `auth_ms_nonce=${nonce}; mcp_consent=${browserTokenOf(res)}` }, redirect: "manual" });
    const after = (await admin.query(
      `select user_id, code_hash, revoked_at from auth.mcp_connections where id=$1`, [id])).rows[0];
    check("callback, right nonce and browser token → 502 sign-in failed, row still pending and unbound", r.status === 502
      && (await r.text()).includes("Signing in with Microsoft failed")
      && after.user_id === null && after.code_hash === null && after.revoked_at === null);
  }

  // section "consent", with the Microsoft leg simulated by binding the user in SQL
  await admin.query(`update auth.mcp_connections set user_id=$2 where id=$1`, [st[2], TEST_USER_ID]);
  const ck = { cookie: `mcp_consent=${browserToken}` };
  r = await http(`/auth/v1/oauth/consent?c=${st[2]}`, { headers: ck });
  const html = await r.text();
  const csp = r.headers.get("content-security-policy") ?? "";
  check("consent page shows the email", r.status === 200 && html.includes(TEST_EMAIL));
  check("operator text is escaped, not rendered", html.includes("&lt;b&gt;MCPC Test App&lt;/b&gt;") && !html.includes("<b>MCPC"));
  check("consent page cannot be framed", /frame-ancestors 'none'/.test(csp));
  check("consent page carries the default-src 'none' meta policy", html.includes(STRICT_CSP_META));
  r = await http(`/auth/v1/oauth/consent?c=${st[2]}`);
  check("consent GET without cookie → 400", r.status === 400);
  const postTo = (id, decision, headers) => http("/auth/v1/oauth/consent",
    { ...form({ c: id, decision }), headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, redirect: "manual" });
  const post = (decision, headers = ck) => postTo(st[2], decision, headers);
  r = await post("allow", {});
  check("consent POST without cookie → 400, no code", r.status === 400
    && (await admin.query(`select code_hash from auth.mcp_connections where id=$1`, [st[2]])).rows[0].code_hash === null);
  r = await post("maybe");
  check("consent POST with another decision → 400", r.status === 400);
  const clearsBrowserToken = (res) => {
    const c = consentCookieOf(res);
    return /^mcp_consent=;/.test(c) && /;\s*Path=\/auth\/v1(;|$)/i.test(c) && /Expires=Thu, 01 Jan 1970/i.test(c);
  };
  r = await post("allow");
  const back = new URL(r.headers.get("location"));
  check("allow → 303 to the client with code and state", r.status === 303
    && back.origin + back.pathname === REDIRECT
    && /^ob_mcpc_[0-9a-f]{64}$/.test(back.searchParams.get("code")) && back.searchParams.get("state") === "st-1");
  check("allow clears mcp_consent on Path=/auth/v1", clearsBrowserToken(r));
  r = await post("allow");
  check("allow a second time → 400, no new code", r.status === 400);
  // the issued code works with the right verifier
  r = await tokenReq({ grant_type: "authorization_code", code: back.searchParams.get("code"), redirect_uri: REDIRECT, code_verifier: VERIFIER });
  check("code from consent exchanges", r.status === 200);
  // A fresh pending connection from a valid authorize request, bound to the test user in SQL.
  const boundConnection = async () => {
    const res = await authz({});
    const id = new URL(res.headers.get("location")).searchParams.get("state").split(".")[2];
    const token = browserTokenOf(res);
    await admin.query(`update auth.mcp_connections set user_id=$2 where id=$1`, [id, TEST_USER_ID]);
    return { id, post: (decision) => postTo(id, decision, { cookie: `mcp_consent=${token}` }) };
  };
  // deny, and an expired pending connection, each on a fresh connection
  const d = await boundConnection();
  r = await d.post("deny");
  check("deny → 303 with access_denied, row deleted", r.status === 303
    && new URL(r.headers.get("location")).searchParams.get("error") === "access_denied"
    && (await admin.query(`select 1 from auth.mcp_connections where id=$1`, [d.id])).rowCount === 0);
  check("deny clears mcp_consent on Path=/auth/v1", clearsBrowserToken(r));
  const e = await boundConnection();
  await admin.query(`update auth.mcp_connections set created_at = now() - interval '11 minutes' where id=$1`, [e.id]);
  r = await e.post("allow");
  check("expired pending connection → 400", r.status === 400);

  // section "operator regression": pins what the operator endpoint /mcp/v1 answers
  // today. Run before and after the JSON-RPC core was shared; the results must not change.
  const ADMIN_ID = (await admin.query(
    `select id from _dashboard.users where role = 'admin' and disabled_at is null order by created_at limit 1`)).rows[0]?.id;
  if (!ADMIN_ID) {
    console.log("SKIP operator regression");
  } else {
    const PAT = "ob_pat_" + randomBytes(32).toString("hex");
    const PAT_ID = (await admin.query(
      `insert into _dashboard.access_tokens (name, token_hash, user_id, scopes, read_only, expires_at)
       values ($1, $2, $3, '["db:read"]'::jsonb, true, now() + interval '1 hour') returning id`,
      [`${PREFIX}operator`, sha256hex(PAT), ADMIN_ID])).rows[0].id;

    let r = await http("/mcp/v1", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    check("operator: no token → 401 with realm header", r.status === 401
      && r.headers.get("www-authenticate") === 'Bearer realm="onebase-mcp"');
    r = await http("/mcp/v1", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" });
    check("operator: foreign Origin → 403", r.status === 403 && (await r.json()).error.message === "Origin not allowed");
    r = await http("/mcp/v1", { method: "GET" });
    check("operator: GET → 405", r.status === 405);
    const init = await rpc(PAT, "initialize", { protocolVersion: "2025-06-18" }, "/mcp/v1");
    check("operator: serverInfo unchanged", init.result.serverInfo.name === "onebase"
      && init.result.serverInfo.title === "Onebase MCP" && init.result.instructions.startsWith("Onebase MCP —"));
    const list = await rpc(PAT, "tools/list", {}, "/mcp/v1");
    check("operator: tools listed with readOnlyHint", list.result.tools.length > 0
      && list.result.tools.every((t) => typeof t.annotations.readOnlyHint === "boolean"));
    const call = await rpc(PAT, "tools/call", { name: "no_such_tool" }, "/mcp/v1");
    check("operator: unknown tool text unchanged", call.result.isError === true
      && call.result.content[0].text === "Unknown tool: no_such_tool. Call tools/list for what this token can do.");
    const okCall = await rpc(PAT, "tools/call", { name: list.result.tools.find((t) => t.annotations.readOnlyHint).name, arguments: {} }, "/mcp/v1");
    check("operator: read-only tool call succeeds", okCall.result.isError === false);
    const auditRow = (await admin.query(
      `select action, session_id, metadata from _dashboard.audit_log where session_id = $1 order by id desc limit 1`, [`mcp:${PAT_ID}`])).rows[0];
    check("operator: call audited as before", auditRow.action.startsWith("mcp.")
      && auditRow.metadata.token_id === PAT_ID && typeof auditRow.metadata.duration_ms === "number");

    // Part of section "mcp", here because PAT exists only in this block.
    r = await http("/mcp/v1/user", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${PAT}` }, body: "{}" });
    check("an operator token is refused here", r.status === 401);
  }

  // section "mcp": the end-user endpoint with edge functions as tools. Runs last,
  // because near its end it disables the test user and expires TOKEN.
  {
    const MCP = { description: "Echo for tests", input_schema: { type: "object", properties: {} }, read_only: true };
    const ECHO = `const body = await req.json().catch(() => null);
const auth = req.headers.get("authorization") || "";
const claims = JSON.parse(Buffer.from(auth.split(".")[1] || "e30", "base64url").toString("utf8"));
if (body && body.big) return new Response("x".repeat(60000));
if (body && body.fail) throw new Error("boom");
if (body && body.status) return new Response("nope", { status: 422 });
if (body && body.failbig) throw new Error("y".repeat(60000));
if (body && body.huge) return new Response("x".repeat(1100000));
if (body && body.hang) return new Response(new ReadableStream({ start() {} }));
return { user: ctx.user, sub: claims.sub, role: claims.role, ttl: claims.exp - claims.iat,
         connector: req.headers.get("x-mcp-connector"), args: body };`;
    const insertFn = (name, code, { verifyJwt = true, minRole = "authenticated", mcp = MCP } = {}) => admin.query(
      `insert into _dashboard.functions (name, code, timeout_ms, verify_jwt, min_role, mcp)
       values ($1, $2, 5000, $3, $4, $5::jsonb)`, [PREFIX + name, code, verifyJwt, minRole, JSON.stringify(mcp)]);
    await insertFn("echo", ECHO);
    await insertFn("public", "return { ok: true };", { verifyJwt: false });
    await insertFn("service", "return { ok: true };", { minRole: "service_role" });
    await insertFn("noschema", "return { ok: true };", { mcp: { description: "x" } });

    let r = await http("/mcp/v1/user", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    check("no token → 401 naming the metadata URL", r.status === 401
      && r.headers.get("www-authenticate") === `Bearer resource_metadata="${prmDoc.resource}/.well-known/oauth-protected-resource"`);
    r = await http("/mcp/v1/user", { method: "GET" });
    check("GET → 405", r.status === 405);

    const U = "/mcp/v1/user";
    const init = await rpc(TOKEN, "initialize", { protocolVersion: "2025-06-18" }, U);
    check("serverInfo title is app_name", init.result.serverInfo.title === "MCPC Test App");
    check("instructions end with the untrusted-data rule", init.result.instructions.includes("<untrusted-data-"));
    const list = await rpc(TOKEN, "tools/list", {}, U);
    check("only the valid tool is listed", JSON.stringify(list.result.tools.map((t) => t.name).filter((n) => n.startsWith("mcpc-test-"))) === '["mcpc-test-echo"]');
    const echo = list.result.tools.find((t) => t.name === "mcpc-test-echo");
    check("tool carries description, schema and readOnlyHint", echo.description === "Echo for tests"
      && echo.inputSchema.type === "object" && echo.annotations.readOnlyHint === true);

    const call = async (args) => (await rpc(TOKEN, "tools/call", { name: "mcpc-test-echo", ...(args === undefined ? {} : { arguments: args }) }, U)).result;
    let res = await call({ hello: "world" });
    const text = res.content[0].text;
    check("result is wrapped as untrusted data", text.includes("<untrusted-data-"));
    const payload = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    check("ctx.user is the connected user", payload.user.id === TEST_USER_ID && payload.user.email === TEST_EMAIL && payload.user.role === "authenticated");
    check("forwarded JWT is the same user", payload.sub === TEST_USER_ID && payload.role === "authenticated");
    // timeout_ms 5000 → 5 + 30; the signing library reads the clock twice, so 36 is possible.
    check("forwarded JWT is short-lived", payload.ttl === 35 || payload.ttl === 36);
    check("connector header set, arguments passed", payload.connector === "1" && payload.args.hello === "world");
    res = await call(undefined);
    check("call without arguments works with {}", res.isError === false && res.content[0].text.includes('"args":{}'));
    res = await call({ big: true });
    check("60,000 characters are cut at 50,000", res.content[0].text.includes("truncated at 50000 of 60000 characters"));
    res = await call({ fail: true });
    check("a throwing tool sets isError", res.isError === true && res.content[0].text.includes("boom"));
    res = await call({ status: true });
    check("HTTP 422 from the tool sets isError", res.isError === true);
    res = await call({ failbig: true });
    check("a throwing tool's error is cut at 50,000", res.isError === true && res.content[0].text.includes("truncated at 50000"));
    const TOO_MUCH = 'Tool "mcpc-test-echo" returned too much data or did not finish in time.';
    res = await call({ huge: true });
    check("a body over 1 MiB gives the fixed text", res.isError === true && res.content[0].text === TOO_MUCH);
    // Own fetch with a client timeout: without the deadline this request would never answer.
    const hung = await http(U, { method: "POST", signal: AbortSignal.timeout(20000),
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mcpc-test-echo", arguments: { hang: true } } }) })
      .then((x) => x.json()).catch(() => null);
    check("a body that does not end within timeout_ms gives the fixed text", hung?.result?.isError === true
      && hung.result.content[0].text === TOO_MUCH);
    res = (await rpc(TOKEN, "tools/call", { name: "mcpc-test-service" }, U)).result;
    check("an unlisted function cannot be called", res.isError === true && res.content[0].text.startsWith("Unknown tool: mcpc-test-service."));
    for (const n of ["mcpc-test-public", "mcpc-test-noschema"]) {
      res = (await rpc(TOKEN, "tools/call", { name: n }, U)).result;
      check(`${n} cannot be called by name`, res.isError === true && res.content[0].text.startsWith(`Unknown tool: ${n}.`));
    }
    for (const n of ["mcpc-test-echo\nforged log line", "a".repeat(5000)]) {
      res = (await rpc(TOKEN, "tools/call", { name: n }, U)).result;
      check(`a name that is not a function name (${n.length} chars) → Unknown tool`, res.isError === true && res.content[0].text.startsWith("Unknown tool: "));
    }
    // The lookup runs on every call: a tool withdrawn after tools/list is gone at once.
    for (const [label, set, reset] of [
      ["disabled", "enabled = false", "enabled = true"],
      ["mcp removed", "mcp = null", `mcp = '${JSON.stringify(MCP)}'::jsonb`]]) {
      await admin.query(`update _dashboard.functions set ${set} where name = 'mcpc-test-echo'`);
      res = await call({});
      check(`echo ${label} after tools/list → Unknown tool`, res.isError === true && res.content[0].text.startsWith("Unknown tool: mcpc-test-echo."));
      await admin.query(`update _dashboard.functions set ${reset} where name = 'mcpc-test-echo'`);
    }
    const a = (await admin.query(`select actor, action, session_id, metadata from _dashboard.audit_log
      where action = 'mcp_user.mcpc-test-echo' order by id desc limit 1`)).rows[0];
    check("call audited as the end user", a.actor === TEST_EMAIL && a.session_id === `mcp_user:${CONNECTION_ID}`
      && a.metadata.user_id === TEST_USER_ID && typeof a.metadata.duration_ms === "number");

    // ctx.userDb: a tool reads and writes as the connected user, under the table's
    // row-level security, and ctx.db (admin) is refused through the connector.
    {
      const OTHER = "99999999-9999-4999-8999-999999999999";
      await admin.query(`drop table if exists public.mcpc_test_notes`);
      await admin.query(`create table public.mcpc_test_notes (
        id bigint generated always as identity primary key, owner uuid not null, body text not null)`);
      await admin.query(`alter table public.mcpc_test_notes enable row level security`);
      await admin.query(`create policy mcpc_test_own on public.mcpc_test_notes for all to authenticated
        using (owner = auth.uid()) with check (owner = auth.uid())`);
      await admin.query(`grant select, insert on public.mcpc_test_notes to authenticated`);
      await admin.query(`insert into public.mcpc_test_notes (owner, body) values ($1, 'mine'), ($2, 'theirs')`, [TEST_USER_ID, OTHER]);
      const USERDB = `const b = (await req.json().catch(() => null)) ?? {};
if (b.token) return { authorization: req.headers.get("authorization") };
if (b.admin) return (await ctx.db.query("select count(*)::int as n from public.mcpc_test_notes")).rows[0];
if (b.write) {
  await ctx.userDb.query("insert into public.mcpc_test_notes (owner, body) values ($1, 'written')", [b.owner ?? ctx.user.id]);
  return { wrote: true };
}
if (b.multi) return (await ctx.userDb.query("select 1; select 2")).rows;
if (b.leak) {
  await ctx.userDb.query("select set_config('app.mcpc_leak', 'x', false)");
  return { leaked: true };
}
if (b.peek) return (await ctx.userDb.query("select current_setting('app.mcpc_leak', true) as v")).rows[0];
if (b.exp) return (await ctx.userDb.query("select auth.jwt() ->> 'exp' as exp")).rows[0];
const r = await ctx.userDb.query(
  "select body, current_user::text as role, auth.uid()::text as uid from public.mcpc_test_notes order by body");
return { rows: r.rows };`;
      await insertFn("userdb", USERDB);
      await insertFn("userdb-rw", USERDB, { mcp: { ...MCP, read_only: false } });
      const tool = async (name, args) => (await rpc(TOKEN, "tools/call", { name: PREFIX + name, arguments: args }, U)).result;
      // {} when the text holds no object, so a check fails instead of the run stopping.
      const json = (x) => {
        try {
          const t = x.content[0].text;
          return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
        } catch {
          return {};
        }
      };
      const bodies = (rows) => (rows ?? []).map((x) => x.body).join(",");

      res = await tool("userdb", {});
      check("ctx.userDb: the tool sees only the connected user's rows", res.isError === false
        && isDeepStrictEqual(json(res).rows, [{ body: "mine", role: "authenticated", uid: TEST_USER_ID }]));
      res = await tool("userdb", { admin: true });
      check("ctx.db is refused through the connector and the message names ctx.userDb", res.isError === true
        && res.content[0].text.includes("Use ctx.userDb.query(sql, params)"));
      res = await tool("userdb", { write: true });
      check("read_only tool: a write through ctx.userDb is refused by Postgres", res.isError === true
        && /read-only transaction/.test(res.content[0].text));
      res = await tool("userdb", {});
      check("after a refused write the next call still runs as the user", res.isError === false && bodies(json(res).rows) === "mine");
      res = await tool("userdb-rw", { write: true });
      const after = await tool("userdb", {});
      check("a tool not marked read_only writes as the user", res.isError === false && json(res).wrote === true
        && bodies(json(after).rows) === "mine,written");
      res = await tool("userdb-rw", { write: true, owner: OTHER });
      check("...but not a row owned by someone else", res.isError === true && /row-level security/.test(res.content[0].text));
      res = await tool("userdb", { multi: true });
      check("two statements in one ctx.userDb call are refused", res.isError === true && /multiple commands/.test(res.content[0].text));
      // pg-pool hands the next call the connection the last one released, so a
      // session-level setting would reach it unless every call starts clean.
      res = await tool("userdb", { leak: true });
      const peek = await tool("userdb", { peek: true });
      check("a session setting left by one call does not reach the next", json(res).leaked === true
        && peek.isError === false && json(peek).v !== "x");

      // The same function called directly, with the JWT the connector forwarded.
      const jwt = json(await tool("userdb", { token: true })).authorization ?? "";
      const direct = async (args) => {
        const x = await http("/functions/v1/mcpc-test-userdb", { method: "POST",
          headers: { "content-type": "application/json", authorization: jwt }, body: JSON.stringify(args) });
        return { status: x.status, body: await x.json().catch(() => null) };
      };
      let d = await direct({});
      check("direct call: ctx.userDb applies the same row-level security", d.status === 200 && bodies(d.body?.rows) === "mine,written");
      d = await direct({ admin: true });
      check("direct call: ctx.db is unchanged and sees every row", d.status === 200 && d.body?.n === 3);
      // The route passes the verified payload, not only { sub, email, role }.
      const exp = String(JSON.parse(Buffer.from(jwt.split(" ")[1]?.split(".")[1] ?? "e30", "base64url").toString("utf8")).exp);
      d = await direct({ exp: true });
      check("direct call: ctx.userDb runs with the token's own claims", d.status === 200 && d.body?.exp === exp);
    }

    r = await http("/functions/v1/mcpc-test-echo", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
    check("connector token refused by /functions/v1", r.status === 401);
    if (process.env.PGRST_URL) {
      r = await fetch(process.env.PGRST_URL + "/", { headers: { authorization: `Bearer ${TOKEN}` } });
      check("connector token refused by PostgREST", r.status === 401);
    } else console.log("SKIP PostgREST check (set PGRST_URL)");

    await admin.query(`update auth.users set disabled_at = now() where id = $1`, [TEST_USER_ID]);
    r = await http(U, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: "{}" });
    check("disabled user → 401 on the next call", r.status === 401);
    r = await tokenReq({ grant_type: "refresh_token", refresh_token: REFRESH });
    check("disabled user cannot refresh", (await r.json()).error === "invalid_grant");
    await admin.query(`update auth.users set disabled_at = null where id = $1`, [TEST_USER_ID]);
    await admin.query(`update auth.mcp_connections set access_expires_at = now() - interval '1 second' where id = $1`, [CONNECTION_ID]);
    r = await http(U, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: "{}" });
    check("expired access token → 401", r.status === 401);
  }

  // section "deploy": deploy_function sets, keeps and clears a function's tool metadata.
  // After "mcp", whose functions it uses; with a fresh end-user token, because "mcp"
  // expired TOKEN, and an operator token of its own, because the regression token is
  // read-only and scoped to its block.
  if (!ADMIN_ID) {
    console.log("SKIP deploy and before migration (no admin)");
  } else {
    const PAT = "ob_pat_" + randomBytes(32).toString("hex");
    await admin.query(
      `insert into _dashboard.access_tokens (name, token_hash, user_id, scopes, read_only, expires_at)
       values ($1, $2, $3, '["functions:read","functions:write"]'::jsonb, false, now() + interval '1 hour')`,
      [`${PREFIX}deploy`, sha256hex(PAT), ADMIN_ID]);
    c = await insertConnection({ code: "ob_mcpc_" + "5".repeat(64), verifier: "v".repeat(43) });
    const TOKEN2 = (await (await tokenReq({ grant_type: "authorization_code", code: c.code,
      redirect_uri: REDIRECT, code_verifier: "v".repeat(43) })).json()).access_token;
    // [] when the call fails, so every check on it also expects mcpc-test-echo to be listed.
    const userTools = async () => (await rpc(TOKEN2, "tools/list", {}, "/mcp/v1/user"))?.result?.tools?.map((t) => t.name) ?? [];

    const O = "/mcp/v1";
    const META = { description: "Deployed tool", input_schema: { type: "object", properties: { q: { type: "string" } } }, read_only: true };
    const deployArgs = async (args) => (await rpc(PAT, "tools/call", { name: "deploy_function", arguments: args }, O)).result;
    const deploy = (extra) => deployArgs({ name: "mcpc-test-deployed", code: "return { ok: true };", ...extra });
    const getFn = async (name) => (await rpc(PAT, "tools/call", { name: "get_function", arguments: { name } }, O)).result;
    // jsonb does not keep key order: stored values are compared structurally. `cleared` is
    // SQL NULL only: pg reads a stored JSON null as JS null too.
    const stored = async () => (await admin.query(
      `select code, mcp, mcp is null as cleared from _dashboard.functions where name='mcpc-test-deployed'`)).rows[0];
    const CODE2 = "return { updated: true };";
    let res = await deploy({ mcp: META });
    check("deploy with mcp succeeds", res.isError === false);
    check("mcp stored as given", isDeepStrictEqual((await stored()).mcp, META));
    res = await getFn("mcpc-test-deployed");
    check("get_function returns mcp", res.content[0].text.includes('"read_only": true')); // wrapUntrusted prints objects with one-space indent
    let names = await userTools();
    check("the deployed tool appears for end users", names.includes("mcpc-test-echo") && names.includes("mcpc-test-deployed"));
    res = await deploy({ code: CODE2 });
    let row = await stored();
    check("deploy without mcp leaves it", res.isError === false && row.code === CODE2 && isDeepStrictEqual(row.mcp, META));
    res = await deploy({ mcp: { description: "no schema" } });
    check("invalid mcp is rejected", res.isError === true && res.content[0].text.includes("input_schema"));
    for (const [label, mcp] of [
      ["an array", []],
      ["an extra key", { ...META, extra: 1 }],
      ["description null", { ...META, description: null }],
      ["read_only a string", { ...META, read_only: "yes" }],
      ["input_schema of type string", { ...META, input_schema: { type: "string" } }],
      ["input_schema an array", { ...META, input_schema: [{ type: "object" }] }]]) {
      res = await deploy({ mcp });
      check(`mcp as ${label} → isError, stored mcp unchanged`, res.isError === true && isDeepStrictEqual((await stored()).mcp, META));
    }
    res = await deploy({ code: "return { changed: true };", mcp: { ...META, extra: 1 } });
    check("an invalid mcp is refused before any write: code unchanged", res.isError === true
      && (await stored()).code === CODE2);
    // deploy_function always saves code, so mcp without it would store an empty body.
    for (const [label, mcp] of [["mcp", META], ["mcp: null", null]]) {
      res = await deployArgs({ name: "mcpc-test-deployed", mcp });
      row = await stored();
      check(`${label} without code → isError, code and mcp unchanged`, res.isError === true
        && res.content[0].text.includes("send the code") && row.code === CODE2 && isDeepStrictEqual(row.mcp, META));
    }
    res = await deployArgs({ name: "mcpc-test-new-nocode", mcp: META });
    check("mcp without code for a new name → isError, no function created", res.isError === true
      && res.content[0].text.includes("send the code")
      && (await admin.query(`select 1 from _dashboard.functions where name = 'mcpc-test-new-nocode'`)).rowCount === 0);
    res = await deploy({ mcp: null });
    check("mcp: null clears it", res.isError === false && (await stored()).cleared === true);
    names = await userTools();
    check("a cleared tool is gone from the end user's tools/list", names.includes("mcpc-test-echo") && !names.includes("mcpc-test-deployed"));
    res = await getFn("mcpc-test-deployed");
    check("get_function prints mcp: null for a function that is not a tool", res.isError === false
      && res.content[0].text.includes('"mcp": null'));

    // section "before migration": this code on a database without migration 0036, with the
    // connector setting on (the worst case). The table and column are renamed away and,
    // in finally, back before the restore step needs them; a killed run is healed at the
    // next start. No query plan or cache can keep the old names alive: node-postgres sends
    // unnamed statements, Postgres replans after DDL, and the connector's 5-second cache
    // holds only the settings, which this section leaves alone. The control checks before
    // and after show the token and the column work when present, so a 401 or a missing
    // field below comes from the renames.
    if (!process.env.PG_SUPERUSER_URL) {
      console.log("SKIP before migration (set PG_SUPERUSER_URL)");
    } else {
      check("control: get_function shows echo's mcp while the column exists",
        (await getFn("mcpc-test-echo")).content[0].text.includes('"mcp": {'));
      check("control: the connector token works while the table exists", (await userTools()).includes("mcpc-test-echo"));
      try {
        // One implicit transaction: both renames or neither.
        await asSuperuser(`alter table _dashboard.functions rename column mcp to mcp_hidden;
          alter table auth.mcp_connections rename to mcp_connections_hidden`);
        res = await getFn("mcpc-test-echo");
        check("pre-migration: get_function works and has no mcp field", res.isError === false && !res.content[0].text.includes('"mcp"'));
        res = await deploy({});
        check("pre-migration: deploy without mcp works", res.isError === false);
        res = await deploy({ code: "return { pre: true };", mcp: META });
        check("pre-migration: deploy with mcp names the migration", res.isError === true && res.content[0].text.includes("migration 0036"));
        check("pre-migration: operator tools/list works", (await rpc(PAT, "tools/list", {}, O)).result.tools.length > 0);
        r = await http("/functions/v1/mcpc-test-public", { method: "POST" });
        check("pre-migration: a public edge function still runs", r.status === 200);
        r = await http("/mcp/v1/user", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN2}` }, body: "{}" });
        check("pre-migration: connector token refused with 401, not 500", r.status === 401);
        r = await tokenReq({ grant_type: "refresh_token", refresh_token: "ob_mcpr_" + "0".repeat(64) });
        check("pre-migration: token endpoint answers 400, not 500", r.status === 400);
        r = await authz({});
        check("pre-migration: authorize does not answer 500", r.status < 500);
        for (const path of ["/auth/v1/oauth/jwks", "/mcp/v1/user/.well-known/oauth-protected-resource",
          "/auth/v1/oauth/.well-known/openid-configuration"]) {
          r = await http(path);
          check(`pre-migration: GET ${path} does not answer 500`, r.status < 500);
        }
      } finally {
        try {
          await asSuperuser(UNHIDE_0036);
        } catch (e) {
          console.error(`Renaming migration 0036's objects back failed, so they may still be hidden. Run again with PG_SUPERUSER_URL set to restore them.`);
          throw e;
        }
      }
      const back = (await admin.query(
        `select to_regclass('auth.mcp_connections') is not null and to_regclass('auth.mcp_connections_hidden') is null as table_ok,
                exists (select 1 from information_schema.columns where table_schema = '_dashboard' and table_name = 'functions' and column_name = 'mcp')
                and not exists (select 1 from information_schema.columns where table_schema = '_dashboard' and table_name = 'functions' and column_name = 'mcp_hidden') as column_ok`)).rows[0];
      check("after: auth.mcp_connections is back under its name", back.table_ok);
      check("after: _dashboard.functions.mcp is back under its name", back.column_ok);
      check("after: the same connector token works again", (await userTools()).includes("mcpc-test-echo"));
      row = await stored();
      check("after: the code deployed before migration was saved, its mcp was not", row.code === "return { pre: true };" && row.mcp === null);
    }
  }
} finally {
  await restoreState();
  await admin.end();
}

console.log(failures === 0 ? "\nRESULT: PASS" : `\nRESULT: FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
