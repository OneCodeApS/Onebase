# MCP connector settings page: design

Status: approved 2026-12-14. Builds on
[the connector's design](./2026-12-03-end-user-mcp-connector-design.md) and its
operator guide, [`docs/MCP-CONNECTOR.md`](../../MCP-CONNECTOR.md).

## Intent

Since 2.18.0 the end-user MCP connector can only be switched on with a row
written by SQL. An installation's admin must be able to switch it on and configure
it from the dashboard. That admin may be the organisation's own IT administrator
rather than a developer, so the page has to explain itself: it says whether the
connector really works, why not when it does not, and what to enter in Claude.

## Goals

- Switch the connector on and off, and edit every field of the `mcp_connector`
  settings row, from one page.
- Show the real state: working, or off and the reason.
- Show the two values an admin enters in Claude: the connector's address and the
  client ID.
- Admin only. Every save is written to the audit log.

## Non-goals

- Marking an edge function as a tool from the dashboard. That stays with
  `deploy_function`, where the metadata travels with the code.
- Listing and revoking connections. Confirmed by the owner on 2026-12-14: an
  organisation disconnects people in its own Claude settings. The SQL in the
  guide stays for the cases that need it.
- Enforcing "read only" in the platform. The first use is read-only lookups
  (confirmed by the owner on 2026-12-14). Whether a tool only reads is decided by
  the tool's code; what the person can see is decided by the project's row-level
  security, because each call runs with that person's own token.
- Translating the dashboard, which is in English throughout.

## Anti-goals

- **Any change for an installation that never opens the page.** No existing route,
  action or query changes. The settings row keeps its format: a row written by the
  guide's SQL shows correctly on the page, and a row written by the page is read by
  the connector exactly as before.
- **A save that silently leaves the connector off.** Today a missing or mistyped
  field means "off" without a message. The page refuses such a save and names the
  field.

## Constraints

- Existing files that change, and nothing else in them: `Sidebar.tsx` (one
  navigation entry), `lib/mcp-connector/pure.ts` (new pure helpers, existing
  exports untouched), `scripts/mcp-connector-unit-test.mjs` (new tests),
  `docs/MCP-CONNECTOR.md`, `CHANGELOG.md`, and the version in
  `dashboard/package.json` and its lock file (2.19.0).
- `lib/mcp-connector/config.ts` and the connector's routes are not edited. The
  connector reads its row through a 5-second cache per dashboard replica, so a save
  takes effect within a few seconds; the page says so instead of touching the
  cache.

## Approaches

1. **Its own page under Authentication (chosen).** One new route with its own
   actions; the only edit to existing dashboard code is the navigation entry.
2. A section on "Auth providers". It belongs with the Microsoft provider it
   depends on, but it would change a page every installation uses.
3. A section on "Access tokens (MCP)". That page is about operators' own access;
   putting end-user access next to it invites confusing the two.

The first was chosen because it touches the least existing code.

## Design

**Where.** Route `/admin/mcp-connector`, label "MCP connector", admin only, in the
Authentication group after "Access tokens (MCP)".

**The page**, top to bottom:

```
MCP connector
Lets the people who use your app connect Claude with their Microsoft sign-in.

┌ Status ───────────────────────────────────────────────────────────┐
│ ● Off: the Microsoft provider is disabled (Auth providers)        │
│   Tools: 0 edge functions are marked as tools                     │
└───────────────────────────────────────────────────────────────────┘
┌ Enter in Claude ──────────────────────────────────────────────────┐
│ Address     https://api.example.com/mcp/v1/user                   │
│ Client ID   claude-connector          Client secret: leave empty  │
└───────────────────────────────────────────────────────────────────┘
[x] Enabled
Client ID            [ claude-connector                 ]
Allowed tenant IDs   [ one per line                     ]  hint: your Microsoft
                                                           provider uses <guid>
Redirect URIs        [ https://claude.ai/api/mcp/auth_callback  ]
                     [ https://claude.com/api/mcp/auth_callback ]
App name             [ Onebase ]
Instructions         [                                  ]
Consent page         title / body / allow label / deny label
                                                          [ Save ]
```

**Status** is worked out fresh on every page load, not from the connector's
cache, and names the first reason that applies:

1. Migration 0036 is not applied (the table `auth.mcp_connections` is missing).
2. No settings row, or `enabled` is not `true`.
3. A required field is missing or invalid (the row does not parse).
4. The Microsoft provider is disabled.
5. The public base URL is not set.

Otherwise: "On". Below it, the number of edge functions that currently list as
tools, taken from the connector's own listing function so the two cannot drift.
"On, 0 tools" is the state an admin is most likely to be puzzled by next.

**Saving.** One server action, following the CORS page: admin check, build the row
from the form, validate, `setSetting("mcp_connector", …)`, audit entry
(`settings.mcp_connector.update`, with the enabled flag and the counts of tenants
and redirect URIs, no free text), redirect back with a message.

- The page always writes the complete object with the known keys.
- Switching off keeps the configuration (`"enabled": false`), so switching on
  again needs no retyping.
- Validation, with a message naming the field:
  - tenant IDs must be GUIDs, one per line;
  - redirect URIs must be `https://` URLs, one per line;
  - when Enabled is ticked: a client ID, at least one tenant and at least one
    redirect URI are required, and the built row must pass the connector's own
    `parseConnectorConfig`.
- Defaults for a first visit: client ID `claude-connector`, the two Claude redirect
  URIs, everything else empty. Empty consent fields fall back to the connector's
  built-in wording, shown as placeholders.
- The tenant hint shows the Microsoft provider's tenant when that is a GUID, and
  the warning from the guide in one sentence: list only your own tenant.

**Pure helpers** (in `pure.ts`, unit tested): form values to row, the validation
messages, and the status reason from its inputs. The page and the action stay thin.

**Checks.**

- Unit tests for the three helpers, including: a row built by the form parses to
  the same configuration as the guide's SQL example; each invalid input names its
  field; the status reasons come in the order above.
- The existing integration script must pass unchanged. It cannot sign in to the
  dashboard, so the page itself is checked by hand on the local stack: save, then
  the discovery address answers within a few seconds; switch off, then it answers
  404; a row written by SQL shows on the page.
- Build, type check and the two existing integration scripts, as for 2.18.0.

**Docs.** In the guide's "Enabling it", the page becomes the first way and the SQL
stays as the alternative. Changelog entry and version 2.19.0.

## Changed after the final review (2026-12-14)

Decisions the builder took after an independent review of the branch. Where they
differ from the lines above, the code follows these.

- The action returns its result to the form instead of redirecting, so a refused
  save keeps what was typed. The message is shown below the Save button.
- A save with Enabled unticked is never refused: the format checks run only when
  Enabled is ticked. A stored value the page would refuse must not stand in the
  way of switching the connector off.
- A redirect URI must be a plain `https://` address (lower-case scheme, printable
  ASCII without spaces, no user name, password or fragment), because the connector
  compares it character for character.
- After a save the message says whether the connector will be on and, if not, the
  first reason from the Status card.
- The sentence about connecting without tools shows only when the status is "On".

## Left to the builder

Layout and wording, following the CORS and Auth providers pages.
