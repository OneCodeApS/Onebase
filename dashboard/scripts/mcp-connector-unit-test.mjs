import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as p from "../lib/mcp-connector/pure.ts";

const good = { enabled: true, client_id: "claude-test",
  redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
  allowed_tenant_ids: ["11111111-1111-1111-1111-111111111111"] };

test("config: valid row parses, defaults filled", () => {
  const c = p.parseConnectorConfig(good);
  assert.equal(c.clientId, "claude-test");
  assert.equal(c.appName, "Onebase");
  assert.equal(c.consent.allowLabel, "Allow");
  assert.equal(c.consent.denyLabel, "Deny");
});
test("config: anything incomplete is off", () => {
  for (const bad of [null, undefined, "x", {}, { ...good, enabled: false },
    { ...good, client_id: "" }, { ...good, client_id: 7 },
    { ...good, redirect_uris: "https://claude.ai/api/mcp/auth_callback" },
    { ...good, redirect_uris: [] }, { ...good, redirect_uris: [5] },
    { ...good, allowed_tenant_ids: [] }, { ...good, allowed_tenant_ids: undefined }]) {
    assert.equal(p.parseConnectorConfig(bad), null);
  }
});
test("config: optional fields override or fall back", () => {
  const c = p.parseConnectorConfig({ ...good, app_name: "Example App", instructions: "Hi",
    consent: { title: "T {app}", body: 5, allow_label: "Ja", deny_label: "" } });
  assert.equal(c.appName, "Example App");
  assert.equal(c.instructions, "Hi");
  assert.equal(c.consent.title, "T {app}");
  assert.equal(c.consent.body, "Claude will be able to act in {app} as {email}, with the rights this account already has.");
  assert.equal(c.consent.allowLabel, "Ja");
  assert.equal(c.consent.denyLabel, "Deny");
  assert.equal(p.fillTemplate("{app}/{email}/{app}", { app: "A", email: "e" }), "A/e/A");
});
test("pkce: only the matching verifier passes", () => {
  const verifier = "a".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  assert.equal(p.verifyPkce(verifier, challenge), true);
  assert.equal(p.verifyPkce("b".repeat(43), challenge), false);
  const s256 = (v) => createHash("sha256").update(v).digest("base64url");
  // Each out-of-range verifier is checked against its OWN challenge, so only the
  // length/charset rule can make it fail.
  for (const v of ["a".repeat(42), "a".repeat(129), "a".repeat(42) + "+", "a".repeat(42) + "=", "a".repeat(42) + " "]) {
    assert.equal(p.verifyPkce(v, s256(v)), false, `rejects ${v.length}-char verifier ${v.slice(-1)}`);
  }
  for (const v of ["a".repeat(43), "a".repeat(128), "aA0._~-".repeat(7)]) {
    assert.equal(p.verifyPkce(v, s256(v)), true, `accepts ${v.length}-char verifier`);
  }
  assert.equal(p.verifyPkce(verifier, ""), false);
});
test("state: connector state round-trips, today's state is not mistaken for it", () => {
  const s = p.encodeConnectorState("abc123", "0b0e7c1e-0000-4000-8000-000000000001");
  assert.deepEqual(p.parseConnectorState(s),
    { nonce: "abc123", connectionId: "0b0e7c1e-0000-4000-8000-000000000001" });
  assert.equal(p.parseConnectorState("abc123.aHR0cHM6Ly9hcHA"), null); // nonce.base64url(return_to)
  assert.equal(p.parseConnectorState("abc123."), null);
  assert.equal(p.parseConnectorState(""), null);
  assert.equal(p.parseConnectorState("abc123.mcp.not-a-uuid"), null);
});
test("tenant: case-insensitive match, missing tid refused", () => {
  assert.equal(p.tenantAllowed("ABCDEF00-0000-0000-0000-000000000000", ["abcdef00-0000-0000-0000-000000000000"]), true);
  assert.equal(p.tenantAllowed(undefined, ["abcdef00-0000-0000-0000-000000000000"]), false);
  assert.equal(p.tenantAllowed("x", []), false);
});
test("tokens: prefixed, 64 hex chars, hashed with sha256", () => {
  const t = p.newToken("access");
  assert.match(t, /^ob_mcpa_[0-9a-f]{64}$/);
  assert.equal(p.hashToken("x"), createHash("sha256").update("x").digest("hex"));
});
test("missing schema object: only 42P01 and 42703", () => {
  assert.equal(p.isMissingSchemaObject({ code: "42P01" }), true);
  assert.equal(p.isMissingSchemaObject({ code: "42703" }), true);
  assert.equal(p.isMissingSchemaObject({ code: "23505" }), false);
  assert.equal(p.isMissingSchemaObject(new Error("x")), false);
});
test("truncate: cut at the limit with a note", () => {
  assert.equal(p.truncateResult("abc"), "abc");
  const out = p.truncateResult("x".repeat(60_000));
  assert.equal(out.startsWith("x".repeat(50_000)), true);
  assert.match(out, /truncated at 50000 of 60000 characters/);
});
test("html: the five characters are escaped", () => {
  assert.equal(p.escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
});

// --- the dashboard's settings page: form values to row, validation, status ---
const form = (over = {}) => ({ ...p.CONNECTOR_FORM_DEFAULTS, enabled: true,
  tenantIds: "11111111-1111-1111-1111-111111111111", ...over });

test("form: defaults are off, with Claude's two redirect URIs", () => {
  const d = p.CONNECTOR_FORM_DEFAULTS;
  assert.equal(d.enabled, false);
  assert.equal(d.clientId, "claude-connector");
  assert.equal(d.redirectUris,
    "https://claude.ai/api/mcp/auth_callback\nhttps://claude.com/api/mcp/auth_callback");
});

test("form: a built row parses like the guide's SQL example", () => {
  const built = p.buildConnectorRow(form({ clientId: " claude-connector ", appName: "Example App",
    consentAllow: "Allow" }));
  assert.deepEqual(built.row, {
    enabled: true, client_id: "claude-connector",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"],
    allowed_tenant_ids: ["11111111-1111-1111-1111-111111111111"],
    app_name: "Example App", instructions: "",
    consent: { title: "", body: "", allow_label: "Allow", deny_label: "" },
  });
  const cfg = p.parseConnectorConfig(built.row);
  assert.equal(cfg.appName, "Example App");
  assert.equal(cfg.consent.denyLabel, "Deny"); // blank falls back to the default
});

test("form: lists survive CRLF, blank lines, spaces and duplicates", () => {
  const t = "11111111-1111-1111-1111-111111111111";
  const built = p.buildConnectorRow(form({ tenantIds: `  ${t} \r\n\r\n${t}\r\n` }));
  assert.deepEqual(built.row.allowed_tenant_ids, [t]);
});

test("form: each invalid input names its field", () => {
  assert.match(p.buildConnectorRow(form({ tenantIds: "contoso.onmicrosoft.com" })).error,
    /^Allowed tenant IDs: "contoso\.onmicrosoft\.com"/);
  assert.match(p.buildConnectorRow(form({ redirectUris: "http://claude.ai/cb" })).error,
    /^Redirect URIs: "http:\/\/claude\.ai\/cb"/);
  assert.match(p.buildConnectorRow(form({ redirectUris: "not a url" })).error, /^Redirect URIs:/);
  // The authorize endpoint compares character for character, so text a URL parser
  // would repair is refused instead of saved.
  for (const bad of ["https://claude.ai/a, https://claude.com/b", "https://claude.ai/api/mcp/auth callback",
    "https://claude.ai/cb\u200b", "https:/claude.ai/cb", "HTTPS://claude.ai/cb",
    "https://claude.ai@evil.example/cb", "https://user:pw@claude.ai/cb", "https://claude.ai/cb#frag"]) {
    assert.match(String(p.buildConnectorRow(form({ redirectUris: bad })).error),
      /^Redirect URIs: ".*" is not a plain https:\/\/ address\. One address per line, without spaces\.$/, bad);
  }
  for (const good of ["https://claude.ai/api/mcp/auth_callback", "https://example.com:8443/cb?x=1"]) {
    assert.deepEqual(p.buildConnectorRow(form({ redirectUris: good })).row.redirect_uris, [good]);
  }
  assert.equal(p.buildConnectorRow(form({ clientId: "  " })).error,
    "Client ID is required to enable the connector.");
  assert.equal(p.buildConnectorRow(form({ tenantIds: "" })).error,
    "Add at least one allowed tenant ID to enable the connector.");
  assert.equal(p.buildConnectorRow(form({ redirectUris: "\n" })).error,
    "Add at least one redirect URI to enable the connector.");
});

test("form: switching off always saves, whatever the fields hold", () => {
  const off = p.buildConnectorRow(form({ enabled: false, tenantIds: "", clientId: "" }));
  assert.equal(off.row.enabled, false);
  assert.deepEqual(off.row.allowed_tenant_ids, []);
  assert.equal(p.parseConnectorConfig(off.row), null);
  // A value the page would refuse (for example one written with SQL) must not
  // stand in the way of switching off; it is refused when switching on again.
  const odd = { tenantIds: "nope", redirectUris: "http://localhost:6274/oauth/callback" };
  const saved = p.buildConnectorRow(form({ enabled: false, ...odd }));
  assert.equal(saved.error, undefined);
  assert.deepEqual(saved.row.allowed_tenant_ids, ["nope"]);
  assert.deepEqual(saved.row.redirect_uris, ["http://localhost:6274/oauth/callback"]);
  assert.match(p.buildConnectorRow(form({ enabled: true, ...odd })).error, /^Allowed tenant IDs:/);
});

test("form: reading a stored row never throws and round-trips", () => {
  for (const raw of [null, undefined, 7, "x", [], { redirect_uris: "x", consent: [], allowed_tenant_ids: [1, null] }]) {
    const f = p.connectorFormFromRow(raw);
    assert.equal(typeof f.redirectUris, "string");
    assert.equal(f.enabled, false);
  }
  assert.deepEqual(p.connectorFormFromRow(null), p.CONNECTOR_FORM_DEFAULTS);
  assert.deepEqual(p.connectorFormFromRow(7), p.CONNECTOR_FORM_DEFAULTS);
  // A field of the wrong type shows empty, never a default that is not stored.
  const odd = p.connectorFormFromRow({ client_id: 5, redirect_uris: "x", allowed_tenant_ids: [1, null, "a"] });
  assert.equal(odd.clientId, "");
  assert.equal(odd.redirectUris, "");
  assert.equal(odd.tenantIds, "a");
  const row = p.buildConnectorRow(form({ instructions: "Look things up.", consentTitle: "Hi {app}" })).row;
  assert.deepEqual(p.buildConnectorRow(p.connectorFormFromRow(row)).row, row);
  assert.equal(p.connectorFormFromRow({ enabled: "true" }).enabled, false); // only the JSON value true is on
});

test("status: the first reason that applies, in order", () => {
  const good = p.buildConnectorRow(form()).row;
  const s = (over) => p.connectorStatusReason({ migrated: true, row: good, providerEnabled: true,
    baseUrl: "https://api.example.com", ...over });
  assert.equal(s({}), null);
  assert.equal(s({ migrated: false, row: null, providerEnabled: false, baseUrl: "" }),
    "Migration 0036 is not applied.");
  assert.equal(s({ row: null, providerEnabled: false }), "The connector is not enabled.");
  assert.equal(s({ row: { ...good, enabled: false } }), "The connector is not enabled.");
  assert.equal(s({ row: { ...good, client_id: "" }, providerEnabled: false }),
    "The stored configuration is incomplete. Save the form below to see which field is missing.");
  assert.equal(s({ providerEnabled: false, baseUrl: "" }),
    "The Microsoft provider is disabled. Enable it under Auth providers.");
  assert.equal(s({ baseUrl: "" }), "The public API URL is not set (API_PUBLIC_URL).");
});

test("save message: says whether the connector will be on, and why not", () => {
  assert.equal(p.connectorSaveMessage(false, "anything"), "Saved. The connector will be off within a few seconds.");
  assert.equal(p.connectorSaveMessage(true, null), "Saved. The connector will be on within a few seconds.");
  assert.equal(p.connectorSaveMessage(true, "Migration 0036 is not applied."),
    "Saved, but the connector is still off: Migration 0036 is not applied.");
});

test("page: the minimal row the settings page feeds the parser for its placeholders still parses", () => {
  const c = p.parseConnectorConfig({ enabled: true, client_id: "x", redirect_uris: ["x"], allowed_tenant_ids: ["x"] });
  assert.equal(c.consent.allowLabel, "Allow");
});

test("tenant id: a GUID, nothing else", () => {
  assert.equal(p.isTenantId("11111111-1111-1111-1111-11111111111A"), true);
  for (const bad of ["common", "organizations", "contoso.onmicrosoft.com", "", " 11111111-1111-1111-1111-111111111111"])
    assert.equal(p.isTenantId(bad), false);
});
