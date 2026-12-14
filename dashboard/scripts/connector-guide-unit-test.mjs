// Unit tests for the connector's downloadable setup guide (lib/mcp-connector/guide.ts).
// Run: node --test dashboard/scripts/connector-guide-unit-test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { connectorGuideHtml, GUIDE_FILENAME } from "../lib/mcp-connector/guide.ts";

const BASE = {
  appName: "Testapp",
  address: "https://api.example.com/mcp/v1/user",
  clientId: "client-123",
  tenantIds: ["11111111-1111-4111-8111-111111111111"],
  microsoftAppId: "22222222-2222-4222-8222-222222222222",
  tools: [],
  allowLabel: "Allow",
  generatedOn: "2026-12-14",
};

test("guide: a Danish HTML document with the saved values", () => {
  const html = connectorGuideHtml(BASE);
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(html.includes('lang="da"'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  for (const v of [BASE.appName, BASE.address, BASE.clientId, BASE.tenantIds[0], BASE.microsoftAppId, BASE.generatedOn]) {
    assert.ok(html.includes(v), v);
  }
});

test("guide: markup in a value is escaped", () => {
  const bad = (k) => `<i>${k}</i>`;
  const html = connectorGuideHtml({
    ...BASE,
    appName: `<script>alert(1)</script> & "x"`,
    address: bad("address"),
    clientId: bad("client"),
    tenantIds: [bad("tenant")],
    microsoftAppId: bad("appid"),
    allowLabel: bad("allow"),
    generatedOn: bad("date"),
    tools: [{ name: "<b>t</b>", readOnly: true }],
  });
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;"));
  assert.ok(html.includes("&lt;b&gt;t&lt;/b&gt;"));
  for (const k of ["address", "client", "tenant", "appid", "allow", "date"]) {
    assert.ok(html.includes(`&lt;i&gt;${k}&lt;/i&gt;`), k);
    assert.ok(!html.includes(`<i>${k}</i>`), k);
  }
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("<b>t</b>"));
});

test("guide: tools are listed with what they may do", () => {
  const html = connectorGuideHtml({
    ...BASE,
    tools: [
      { name: "open-orders", readOnly: true },
      { name: "close-order", readOnly: false },
    ],
  });
  assert.ok(html.includes("<code>open-orders</code>: kun læsning"));
  assert.ok(html.includes("<code>close-order</code>: kan ændre data"));
  assert.ok(!html.includes("endnu ingen værktøjer"));
});

test("guide: with no tools it says so", () => {
  assert.ok(connectorGuideHtml(BASE).includes("endnu ingen værktøjer"));
});

test("guide: the Microsoft app ID line is left out when there is none", () => {
  const without = connectorGuideHtml({ ...BASE, microsoftAppId: null });
  assert.ok(!without.includes("22222222-"));
  assert.ok(!without.includes("App-id"));
  const withId = connectorGuideHtml(BASE);
  assert.ok(withId.includes("22222222-2222-4222-8222-222222222222"));
  assert.ok(withId.includes("App-id"));
});

test("guide: the Claude owner is told to leave the client secret empty", () => {
  const html = connectorGuideHtml(BASE);
  assert.ok(html.includes("OAuth Client Secret"));
  assert.ok(html.includes("Lad feltet være tomt"));
});

test("guide: nothing is loaded from elsewhere", () => {
  const html = connectorGuideHtml({ ...BASE, tools: [{ name: "a", readOnly: false }] });
  for (const bad of ["<script", "src=", "<link", "@import", "url("]) assert.ok(!html.includes(bad), bad);
});

test("guide: the file name", () => {
  assert.equal(GUIDE_FILENAME, "claude-connector-guide.html");
});

test("guide: user assignment covers everyone who signs in to the app, not only Claude's users", () => {
  // The connector shares the app's Microsoft sign-in: assigning only Claude's users locks the rest out of the app.
  const html = connectorGuideHtml(BASE);
  assert.ok(html.includes("tildel alle, der skal kunne logge ind i Testapp, ikke kun dem, der skal bruge Claude"));
  assert.ok(!html.includes("kun tildele de personer, der skal bruge Claude"));
});

test("guide: admin consent comes before user assignment", () => {
  const html = connectorGuideHtml(BASE);
  const consent = html.indexOf("admin consent");
  const assignment = html.indexOf("Assignment required");
  assert.ok(consent > -1 && assignment > -1 && consent < assignment, `${consent} ${assignment}`);
});

test("guide: the opening says Claude gets no access to Microsoft 365", () => {
  assert.ok(connectorGuideHtml(BASE).includes("Claude får ikke adgang til jeres Microsoft 365"));
});

test("guide: troubleshooting names the connector's own refusal", () => {
  assert.ok(connectorGuideHtml(BASE).includes("This account cannot connect"));
});

test("guide: staff are told the consent button as it is labelled", () => {
  const html = connectorGuideHtml({ ...BASE, allowLabel: "Godkend" });
  assert.ok(html.includes("<strong>Godkend</strong>"));
  assert.ok(!html.includes("Vælg Tillad"));
});

test("guide: Claude's own menu names are given", () => {
  const html = connectorGuideHtml(BASE);
  assert.ok(html.includes("<em>Settings</em> → <em>Connectors</em>"));
  assert.ok(html.includes("<em>Advanced settings</em>"));
});

test("guide: a missing tool is first looked for in the conversation's tool menu", () => {
  assert.ok(connectorGuideHtml(BASE).includes("værktøjsmenu"));
});

test("guide: the footer does not ask the customer to download it", () => {
  const html = connectorGuideHtml(BASE);
  assert.ok(!html.includes("skal guiden hentes igen"));
  assert.ok(html.includes("får I en ny udgave af guiden"));
});
