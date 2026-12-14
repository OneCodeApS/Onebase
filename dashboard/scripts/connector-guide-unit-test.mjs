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
  const html = connectorGuideHtml({
    ...BASE,
    appName: `<script>alert(1)</script> & "x"`,
    tools: [{ name: "<b>t</b>", readOnly: true }],
  });
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;"));
  assert.ok(html.includes("&lt;b&gt;t&lt;/b&gt;"));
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
  for (const v of ["open-orders", "kun læsning", "close-order", "kan ændre data"]) assert.ok(html.includes(v), v);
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
  assert.ok(html.includes("Client secret"));
  assert.ok(html.includes("tom"));
});

test("guide: nothing is loaded from elsewhere", () => {
  const html = connectorGuideHtml({ ...BASE, tools: [{ name: "a", readOnly: false }] });
  for (const bad of ["<script", "src=", "<link", "@import", "url("]) assert.ok(!html.includes(bad), bad);
});

test("guide: the file name", () => {
  assert.equal(GUIDE_FILENAME, "claude-connector-guide.html");
});
