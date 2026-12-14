# MCP Connector Settings Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can switch the end-user MCP connector on and configure it from the dashboard, and the page says whether it really works.

**Architecture:** One new admin page at `/admin/mcp-connector` with a client form and one server action that writes the existing `mcp_connector` settings row. Everything that decides something (form to row, validation, why the connector is off) is a pure function in `lib/mcp-connector/pure.ts` with unit tests; the page and the action only fetch, call and render.

**Tech Stack:** Next.js 16 (App Router, server actions, `useActionState`), React 19, Tailwind, Postgres through `lib/db`'s `pool()`, `node --test` for the pure helpers.

**Spec:** `docs/superpowers/specs/2026-12-14-mcp-connector-settings-page-design.md`

## Global Constraints

- Existing files that may change, and nothing else in them: `dashboard/app/(app)/_components/Sidebar.tsx` (one navigation entry), `dashboard/lib/mcp-connector/pure.ts` (new exports only; existing exports and their behaviour untouched), `dashboard/scripts/mcp-connector-unit-test.mjs` (new tests only), `docs/MCP-CONNECTOR.md`, `CHANGELOG.md`, `dashboard/package.json` and `dashboard/package-lock.json` (version 2.19.0 only).
- Not edited: `dashboard/lib/mcp-connector/config.ts`, `tools.ts`, `connections.ts`, every route under `dashboard/app/auth/`, `dashboard/app/mcp/` and `dashboard/app/.well-known/`, `dashboard/middleware.ts`, `dashboard/lib/settings.ts`.
- The settings row keeps its format: keys `enabled`, `client_id`, `redirect_uris`, `allowed_tenant_ids`, `app_name`, `instructions`, `consent` (`title`, `body`, `allow_label`, `deny_label`).
- `pure.ts` is imported by the unit test straight from Node: it must not import anything with the `@/` alias and must stay free of non-erasable TypeScript.
- Dashboard text is English. The repository is public: no customer, person or host names in code, tests, docs or commit messages.
- `/admin/*` is already admin-only in `middleware.ts` (others get 404). The server action checks the role itself as well.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Stage files by path.

## Review Focus

1. A row written by SQL with wrong types (for example `redirect_uris` as a string, `consent` as an array, the whole value a number) must show on the page without an error; `connectorFormFromRow` never throws. Test in Task 1.
2. Text areas arrive with Windows line endings, blank lines, surrounding spaces and duplicates; each must produce a clean list. Test in Task 1.
3. Switching off with an incomplete form (no tenant yet) must save, so a half-filled configuration can be kept. Test in Task 1.
4. A validation error must not lose what the admin typed: the action returns the submitted values and the form shows them. Checked by hand in Task 2.
5. An installation without migration 0036: the page must load and say so; saving still works because `_dashboard.settings` predates the migration. Checked by hand in Task 2.

---

### Task 1: Pure helpers

**Files:**
- Modify: `dashboard/lib/mcp-connector/pure.ts` (append)
- Test: `dashboard/scripts/mcp-connector-unit-test.mjs` (append)

**Interfaces:**
- Consumes: `parseConnectorConfig`, the private `UUID_RE` in the same file.
- Produces:

```ts
export type ConnectorForm = {
  enabled: boolean;
  clientId: string;
  tenantIds: string;      // text area, one per line
  redirectUris: string;   // text area, one per line
  appName: string;
  instructions: string;
  consentTitle: string;
  consentBody: string;
  consentAllow: string;
  consentDeny: string;
};
export const CONNECTOR_FORM_DEFAULTS: ConnectorForm;
export function isTenantId(s: string): boolean;
export function connectorFormFromRow(raw: unknown): ConnectorForm;
export function buildConnectorRow(form: ConnectorForm): { row: Record<string, unknown> } | { error: string };
export function connectorStatusReason(i: {
  migrated: boolean; row: unknown; providerEnabled: boolean; baseUrl: string;
}): string | null;
```

- [ ] **Step 1: Write the failing tests** (append to the unit test file; `p` is the existing namespace import)

```js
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
  assert.equal(cfg.consent.denyLabel, "Deny");            // blank falls back to the default
});

test("form: lists survive CRLF, blank lines, spaces and duplicates", () => {
  const t = "11111111-1111-1111-1111-111111111111";
  const built = p.buildConnectorRow(form({ tenantIds: `  ${t} \r\n\r\n${t}\r\n` }));
  assert.deepEqual(built.row.allowed_tenant_ids, [t]);
});

test("form: each invalid input names its field", () => {
  assert.match(p.buildConnectorRow(form({ tenantIds: "contoso.onmicrosoft.com" })).error, /^Allowed tenant IDs: "contoso\.onmicrosoft\.com"/);
  assert.match(p.buildConnectorRow(form({ redirectUris: "http://claude.ai/cb" })).error, /^Redirect URIs: "http:\/\/claude\.ai\/cb"/);
  assert.match(p.buildConnectorRow(form({ redirectUris: "not a url" })).error, /^Redirect URIs:/);
  assert.equal(p.buildConnectorRow(form({ clientId: "  " })).error, "Client ID is required to enable the connector.");
  assert.equal(p.buildConnectorRow(form({ tenantIds: "" })).error, "Add at least one allowed tenant ID to enable the connector.");
  assert.equal(p.buildConnectorRow(form({ redirectUris: "\n" })).error, "Add at least one redirect URI to enable the connector.");
});

test("form: switching off saves an incomplete configuration, formats still checked", () => {
  const off = p.buildConnectorRow(form({ enabled: false, tenantIds: "", clientId: "" }));
  assert.equal(off.row.enabled, false);
  assert.deepEqual(off.row.allowed_tenant_ids, []);
  assert.equal(p.parseConnectorConfig(off.row), null);
  assert.match(p.buildConnectorRow(form({ enabled: false, tenantIds: "nope" })).error, /^Allowed tenant IDs:/);
});

test("form: reading a stored row never throws and round-trips", () => {
  for (const raw of [null, undefined, 7, "x", [], { redirect_uris: "x", consent: [], allowed_tenant_ids: [1, null] }]) {
    const f = p.connectorFormFromRow(raw);
    assert.equal(typeof f.redirectUris, "string");
    assert.equal(f.enabled, false);
  }
  assert.deepEqual(p.connectorFormFromRow(null), p.CONNECTOR_FORM_DEFAULTS);
  const row = p.buildConnectorRow(form({ instructions: "Look things up.", consentTitle: "Hi {app}" })).row;
  assert.deepEqual(p.buildConnectorRow(p.connectorFormFromRow(row)).row, row);
  assert.equal(p.connectorFormFromRow({ enabled: "true" }).enabled, false);   // only the JSON value true is on
});

test("status: the first reason that applies, in order", () => {
  const good = p.buildConnectorRow(form()).row;
  const s = (over) => p.connectorStatusReason({ migrated: true, row: good, providerEnabled: true,
    baseUrl: "https://api.example.com", ...over });
  assert.equal(s({}), null);
  assert.equal(s({ migrated: false, row: null, providerEnabled: false, baseUrl: "" }), "Migration 0036 is not applied.");
  assert.equal(s({ row: null, providerEnabled: false }), "The connector is not enabled.");
  assert.equal(s({ row: { ...good, enabled: false } }), "The connector is not enabled.");
  assert.equal(s({ row: { ...good, client_id: "" }, providerEnabled: false }),
    "The stored configuration is incomplete. Save the form below to see which field is missing.");
  assert.equal(s({ providerEnabled: false, baseUrl: "" }), "The Microsoft provider is disabled. Enable it under Auth providers.");
  assert.equal(s({ baseUrl: "" }), "The public API URL is not set (API_PUBLIC_URL).");
});

test("tenant id: a GUID, nothing else", () => {
  assert.equal(p.isTenantId("11111111-1111-1111-1111-11111111111A"), true);
  for (const bad of ["common", "organizations", "contoso.onmicrosoft.com", "", " 11111111-1111-1111-1111-111111111111"])
    assert.equal(p.isTenantId(bad), false);
});
```

- [ ] **Step 2: Run them and see them fail**

Run from the repository root: `node --test dashboard/scripts/mcp-connector-unit-test.mjs`
Expected: the 10 existing tests pass, the 8 new ones fail (the exports do not exist).

- [ ] **Step 3: Implement the five exports in `pure.ts`**

- Lists: split on `/\r?\n/`, trim, drop empty entries, drop duplicates keeping the first.
- Strings in the row are trimmed; a blank optional field is written as `""` (the connector's parser already treats blank as "use the default").
- `buildConnectorRow` checks in this order: every tenant entry with `isTenantId`, every redirect URI parses with `new URL` and has protocol `https:`, then, only when `enabled`: client ID, at least one tenant, at least one redirect URI, and finally `parseConnectorConfig(row) !== null` (otherwise `"The configuration is not valid."`). Messages as in the tests; the tenant message continues `is not a tenant ID. Use the GUID shown as "Tenant ID" in the Microsoft Entra admin center.` and the redirect message `is not an https:// address.`
- `connectorFormFromRow`: `CONNECTOR_FORM_DEFAULTS` when `raw` is not a plain object; otherwise each field from the row when it has the right type, else that field's empty value (`""`, not the default, so a saved row is shown as saved). Arrays keep only their string entries, joined with `\n`.
- `connectorStatusReason`: reason 2 when the row is not a plain object or `enabled !== true`; reason 3 when it is enabled but `parseConnectorConfig` returns null.

- [ ] **Step 4: Run the tests and see all 18 pass**

Run: `node --test dashboard/scripts/mcp-connector-unit-test.mjs` → `pass 18`, `fail 0`. Then `npx tsc --noEmit` in `dashboard/` → no output.

- [ ] **Step 5: Commit** `dashboard/lib/mcp-connector/pure.ts` and `dashboard/scripts/mcp-connector-unit-test.mjs`: "Add the form, validation and status helpers for the MCP connector settings page".

---

### Task 2: The page, its action, the navigation entry, docs and version

**Files:**
- Create: `dashboard/app/(app)/admin/mcp-connector/page.tsx`
- Create: `dashboard/app/(app)/admin/mcp-connector/actions.ts`
- Create: `dashboard/app/(app)/admin/mcp-connector/_components/ConnectorForm.tsx`
- Modify: `dashboard/app/(app)/_components/Sidebar.tsx` (one entry after the "Access tokens (MCP)" line)
- Modify: `docs/MCP-CONNECTOR.md`, `CHANGELOG.md`, `dashboard/package.json`, `dashboard/package-lock.json`

**Interfaces:**
- Consumes: Task 1's exports; `getSetting`/`setSetting` (`@/lib/settings`); `getProvider` (`@/lib/auth-settings`); `authRedirectBase` (`@/lib/auth-oauth-microsoft`); `connectorUrls` (`@/lib/mcp-connector/config`); `listConnectorTools` (`@/lib/mcp-connector/tools`); `pool` (`@/lib/db`); `getSession`, `audit`, `Card` as the CORS page and its actions use them.
- Produces:

```ts
// actions.ts
export type SaveConnectorResult = { ok: boolean; message: string; values: ConnectorForm } | null;
export async function saveConnector(prev: SaveConnectorResult, formData: FormData): Promise<SaveConnectorResult>;
```

- [ ] **Step 1: `actions.ts`**

`"use server"`. Read the form fields `enabled` (checkbox), `client_id`, `tenant_ids`, `redirect_uris`, `app_name`, `instructions`, `consent_title`, `consent_body`, `consent_allow`, `consent_deny` into a `ConnectorForm`. Not an admin: `{ ok: false, message: "Admin only", values }`. `buildConnectorRow` error: `{ ok: false, message: error, values }`. Otherwise `setSetting("mcp_connector", row, session.userId ?? null)`, then `audit` in the shape `cors/actions.ts` uses, with `action: "settings.mcp_connector.update"`, `target: "mcp_connector"` and `metadata: { enabled, tenants: <count>, redirect_uris: <count> }`, then `revalidatePath("/admin/mcp-connector")`, and return `{ ok: true, message, values }` where the message is `"Saved. The connector picks up the change within a few seconds."` when enabled and `"Saved. The connector is off."` otherwise.

- [ ] **Step 2: `_components/ConnectorForm.tsx`**

A client component following `access-tokens/_components/CreateTokenForm.tsx`: `useActionState<SaveConnectorResult, FormData>(saveConnector, null)`; props `{ initial: ConnectorForm; tenantHint: string | null }`. Inputs are uncontrolled with `defaultValue` from `state?.values ?? initial`, and the form carries `key={JSON.stringify(state?.values ?? initial)}` so a returned state re-seeds them. The message shows above the form in the red or green box the CORS page uses. Fields and help text, top to bottom:

| Field (name) | Control | Help text |
|---|---|---|
| Enabled (`enabled`) | checkbox | "While this is off, every connector address answers 404." |
| Client ID (`client_id`) | text, mono | "Your own choice. Enter the same value in Claude. It is not a secret." |
| Allowed tenant IDs (`tenant_ids`) | textarea, 3 rows, mono | "One per line. List only your own Microsoft tenant: any account in a listed tenant whose address matches one of your users connects as that user." Then, when `tenantHint` is set: "Your Microsoft provider uses `<tenantHint>`." |
| Redirect URIs (`redirect_uris`) | textarea, 3 rows, mono | "One per line. The addresses Claude may return the browser to." |
| App name (`app_name`) | text, placeholder `Onebase` | "Shown to Claude and on the consent page." |
| Instructions (`instructions`) | textarea, 3 rows | "Optional. Text Claude receives when it connects, for example what the tools are for." |
| Consent page: title, body, allow label, deny label (`consent_title`, `consent_body`, `consent_allow`, `consent_deny`) | text / textarea / text / text, placeholders are the connector's defaults from `parseConnectorConfig` | "`{app}` and `{email}` are replaced. Leave a field empty to use the wording shown." |

Submit button "Save", disabled while `pending`.

- [ ] **Step 3: `page.tsx`**

A server component in the layout of the CORS page (`<main className="mx-auto max-w-2xl px-6 py-10">`, `Card`). It loads, in parallel: the stored row (`getSetting("mcp_connector")`), whether `auth.mcp_connections` exists (`select to_regclass('auth.mcp_connections') is not null as ok`), the Microsoft provider (`getProvider("microsoft")`), and `listConnectorTools()`. Then:

- Title "MCP connector" and one line: "Lets the people who use your app connect Claude with their Microsoft sign-in and call the edge functions you have marked as tools, with their own rights."
- **Status card:** `connectorStatusReason({ migrated, row, providerEnabled: !!provider?.enabled, baseUrl: authRedirectBase() })`. `null` shows "On" (emerald); a reason shows "Off: <reason>" (amber). Below: "`<n>` edge function(s) are marked as tools." and, when `n` is 0, "People can connect, but Claude will have no tools until a function is deployed with `mcp` metadata."
- **Enter in Claude card:** Address = `connectorUrls().resource` (or "Set API_PUBLIC_URL first." when the base is empty), Client ID = the stored row's `client_id` when it is a non-empty string, otherwise "Save the form first.", and "Client secret: leave empty."
- **Form card:** `<ConnectorForm initial={connectorFormFromRow(row)} tenantHint={...} />`, where the hint is the provider's `config.tenant` if `isTenantId` accepts it, else `process.env.MICROSOFT_TENANT` if `isTenantId` accepts it, else `null`.

- [ ] **Step 4: Navigation entry**

In `Sidebar.tsx`, directly after the "Access tokens (MCP)" entry: `{ href: "/admin/mcp-connector", label: "MCP connector", match: "/admin/mcp-connector", adminOnly: true },`

- [ ] **Step 5: Type check and unit tests**

In `dashboard/`: `npx tsc --noEmit` → no output. From the root: `node --test dashboard/scripts/mcp-connector-unit-test.mjs` → `pass 18`.

- [ ] **Step 6: Check by hand on the local stack** (dev server on `http://127.0.0.1:3000`, signed in as the local admin)

1. With no row: the page loads, status "Off: The connector is not enabled.", the form shows the defaults.
2. Enable with an invalid tenant: the error names the field and every typed value is still in the form.
3. Enable with a valid tenant: "Saved…", and within 6 seconds `curl -s http://127.0.0.1:3000/mcp/v1/user/.well-known/oauth-protected-resource` answers 200 (or, if the local Microsoft provider is off, the status card says so and the address stays 404).
4. Untick Enabled and save: the address answers 404 and the form still shows the configuration.
5. Write the guide's SQL example row by SQL: the page shows its values.
6. The audit log has one `settings.mcp_connector.update` entry per save.
7. Review Focus 5: rename `auth.mcp_connections` away as the superuser, reload: status "Off: Migration 0036 is not applied.", saving works; rename it back.

- [ ] **Step 7: Docs and version**

- `docs/MCP-CONNECTOR.md`, section "Enabling it" → "The settings row": open with the page as the first way ("In the dashboard, open Authentication → MCP connector…": what the status card and the "Enter in Claude" card show, that a save applies within a few seconds, that switching off keeps the configuration), then "Or write the row with SQL:" before the existing block. In "Adding it in Claude", say the address and client ID are shown on the page. In troubleshooting "Every connector address answers 404", point to the status card first.
- `CHANGELOG.md`: a dated `## [2.19.0]` section, "Added": the page.
- `dashboard/package.json` and both version fields at the top of `dashboard/package-lock.json`: `2.19.0`.

- [ ] **Step 8: Full verification**

`npm run build` in `dashboard/` (all routes of 2.18.0 present, plus `/admin/mcp-connector`), then with the test environment sourced: `npm run -s test:mcp-connector` (204 pass), `test:storage-check` (13), `test:realtime-rls` (9). `git diff --stat origin/master` lists only the files this plan names.

- [ ] **Step 9: Commit** the three new files, `Sidebar.tsx`, the guide, the changelog and the two version files: "Add a dashboard page to enable and configure the MCP connector (2.19.0)".
