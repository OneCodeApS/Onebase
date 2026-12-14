# Connector setup guide Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A button on Authentication → MCP connector that downloads a Danish guide, filled in from the saved settings, telling the customer's Claude owner, Entra administrator and staff what to set up.

**Architecture:** A pure function turns plain values into one self-contained HTML document; an admin-only route reads the settings, refuses while the connector is off, and returns the document as a download; the page shows the link only when the connector is on.

**Tech Stack:** Next.js 16 route handler, TypeScript, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-14-connector-setup-guide-design.md`

## Global Constraints

- No new dependency. No change to how the connector behaves.
- No customer, person or host name anywhere in code, tests or docs: every value comes from the settings.
- The guide's text is Danish; the dashboard's own text (button, hint) is English, like the rest of the dashboard.
- Version stays `2.19.0`; `CHANGELOG.md` gets a line under 2.19.0's **Added**.
- Existing files that may change: `dashboard/app/(app)/admin/mcp-connector/page.tsx` (the "Enter in Claude" card only), `docs/MCP-CONNECTOR.md` ("Adding it in Claude"), `CHANGELOG.md`. Not changed: `middleware.ts`, `lib/mcp-connector/pure.ts`, `lib/mcp-connector/tools.ts`, `surroundings.ts`, `actions.ts`.
- `lib/mcp-connector/guide.ts` imports nothing and uses erasable TypeScript only, so the unit test loads it with plain Node.

## Review Focus

1. A value with markup or quotes (app name, tool name, tenant ID, address): escaped everywhere it appears, including the `<title>`. Tested in Task 1.
2. A signed-in non-admin, or a signed-out request, on `/admin/mcp-connector/guide`: 404 or the login redirect, never the file. Checked over HTTP in Task 2.
3. A half-configured connector (incomplete row, Microsoft provider off, no public URL): 409 with the reason, never a file with blank values. Off is checked over HTTP; the other reasons come from `connectorStatusReason`, checked by reading.
4. The address in the guide is the one the "Enter in Claude" card shows and the connector accepts (`connectorUrls().resource`). Checked over HTTP.
5. Danish letters survive the download: `charset=utf-8` in the header and a `<meta charset="utf-8">`. Checked over HTTP on "læsning".

---

### Task 1: The guide document

**Files:**
- Create: `dashboard/lib/mcp-connector/guide.ts`
- Test: `dashboard/scripts/connector-guide-unit-test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type GuideInput = {
    appName: string;
    address: string;            // connectorUrls().resource
    clientId: string;
    tenantIds: string[];
    microsoftAppId: string | null;
    tools: { name: string; readOnly: boolean }[];
    generatedOn: string;        // YYYY-MM-DD
  };
  export const GUIDE_FILENAME = "claude-connector-guide.html";
  export function connectorGuideHtml(g: GuideInput): string;
  ```

- [ ] **Step 1: Write the failing tests** in `dashboard/scripts/connector-guide-unit-test.mjs` (import `../lib/mcp-connector/guide.ts`; a `BASE` input with app name `Testapp`, address `https://api.example.com/mcp/v1/user`, client ID `client-123`, tenants `["11111111-1111-4111-8111-111111111111"]`, Microsoft app ID `22222222-2222-4222-8222-222222222222`, tools `[]`, date `2026-12-14`):
  - "guide: a Danish HTML document with the saved values": starts with `<!DOCTYPE html>`, contains `lang="da"`, `<meta charset="utf-8">`, and every value of `BASE`.
  - "guide: markup in a value is escaped": app name `<script>alert(1)</script> & "x"` and tool name `<b>t</b>` → output contains `&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;` and `&lt;b&gt;t&lt;/b&gt;`, and no `<script`.
  - "guide: tools are listed with what they may do": tools `[{name:"open-orders",readOnly:true},{name:"close-order",readOnly:false}]` → contains `open-orders`, `kun læsning`, `close-order`, `kan ændre data`.
  - "guide: with no tools it says so": contains `endnu ingen værktøjer`.
  - "guide: the Microsoft app ID line is left out when there is none": with `microsoftAppId: null` no `22222222-` and no `App-id`; with it, both.
  - "guide: the Claude owner is told to leave the client secret empty": contains `Client secret` and `tom`.
  - "guide: nothing is loaded from elsewhere": no `<script`, `src=`, `<link`, `@import`, `url(`.
  - `GUIDE_FILENAME === "claude-connector-guide.html"`.

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test dashboard/scripts/connector-guide-unit-test.mjs`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `connectorGuideHtml` in `dashboard/lib/mcp-connector/guide.ts`**

One private `esc(s)` replacing `& < > " '`. Sections as the spec lists them, in Danish; inline `<style>` with print rules; the address, client ID and IDs in `<code>`. No links (the address is text to copy, not something to open).

- [ ] **Step 4: Run it and watch it pass**

Run: `node --test dashboard/scripts/connector-guide-unit-test.mjs` and `cd dashboard && npx tsc --noEmit`
Expected: all pass; tsc exit 0.

- [ ] **Step 5: Commit**

```bash
git add dashboard/lib/mcp-connector/guide.ts dashboard/scripts/connector-guide-unit-test.mjs
git commit -m "Add the connector setup guide document"
```

### Task 2: The download

**Files:**
- Create: `dashboard/app/(app)/admin/mcp-connector/guide/route.ts`
- Modify: `dashboard/app/(app)/admin/mcp-connector/page.tsx` ("Enter in Claude" card)
- Modify: `docs/MCP-CONNECTOR.md`, `CHANGELOG.md`
- Test: the local page check (scratch, outside the repo, as for the page itself)

**Interfaces:**
- Consumes: `connectorGuideHtml`, `GUIDE_FILENAME` (Task 1); `getSetting`, `connectorSurroundings`, `listConnectorTools`, `connectorStatusReason`, `parseConnectorConfig`, `connectorUrls`, `getSession` as the page and the storage download route use them.

- [ ] **Step 1: Add the HTTP checks** to the page check: a non-admin gets 404 from the route; with the connector off the route answers 409 and the page has no link to it; with it on, the page links to it, and the route answers 200 with `text/html; charset=utf-8`, `attachment; filename="claude-connector-guide.html"`, `no-store`, and a body holding the saved client ID, the address the card shows, and `læsning` or `endnu ingen værktøjer`.

- [ ] **Step 2: Run it against the dev server and watch the new checks fail**

Expected: the existing 39 pass; the new ones fail (404 for the admin, no link).

- [ ] **Step 3: Implement the route and the link**

Route: `GET`; `getSession()`, `role !== "admin"` → 404 `Not Found`; load as the page does; `reason !== null` → 409 `text/plain` with the reason; Microsoft app ID = the provider's stored `client_id` if a non-empty string, else `MICROSOFT_CLIENT_ID`, else null; `generatedOn` = today as `YYYY-MM-DD`. Page: when `reason === null`, a link "Download guide for your customer (Danish)" to `/admin/mcp-connector/guide`; otherwise one line "The guide for your customer can be downloaded once the connector is on."

- [ ] **Step 4: Run it and watch it pass**

Expected: page check all pass; unit files pass; tsc 0.

- [ ] **Step 5: Docs**

`docs/MCP-CONNECTOR.md`, "Adding it in Claude": one paragraph on the guide (what it holds, that it is generated from the settings, that it is in Danish). `CHANGELOG.md`, 2.19.0 Added: one bullet.

- [ ] **Step 6: Full verification on the production build**

Build (64 routes: 63 plus `/admin/mcp-connector/guide`), tsc, all unit files, then against the production server: connector integration 215, storage-check 13, realtime-rls 9, page check all. Restore `dashboard/next-env.d.ts` and `dashboard/tsconfig.tsbuildinfo`.

- [ ] **Step 7: Commit**

```bash
git add "dashboard/app/(app)/admin/mcp-connector/guide/route.ts" "dashboard/app/(app)/admin/mcp-connector/page.tsx" docs/MCP-CONNECTOR.md CHANGELOG.md
git commit -m "MCP connector page: download a setup guide for the customer"
```
