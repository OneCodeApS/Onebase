# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

While the project is on `0.x`, minor version bumps (`0.1 → 0.2`) may include breaking changes; patch versions (`0.1.0 → 0.1.1`) will not.

## [Unreleased]

## [2.19.0] - 2026-12-14

### Breaking

- **End-user MCP connector: a tool can no longer use `ctx.db`.** `ctx.db.query` runs as `dashboard_admin` and bypasses row-level security, so one careless tool would show every row to every connected person. A call through the connector now fails with a message that names `ctx.userDb`. A tool written for 2.18 that uses `ctx.db.query` must switch to `ctx.userDb.query`, or to `/rest/v1` with the forwarded token. Direct calls, cron and the operator's `invoke_function` are not affected. The refusal catches mistakes, not intent: function code still runs with full trust.

### Added

- **A dashboard page for the end-user MCP connector: Authentication → MCP connector.** Since 2.18.0 the connector could only be switched on by writing the `mcp_connector` settings row with SQL. An admin can now switch it on and off and edit every field of that row from the page: client ID, allowed tenant IDs, redirect URIs, app name, instructions and the consent page's wording. With Enabled ticked, the page refuses a tenant ID that is not a GUID, a redirect URI that is not a plain `https://` address and a required field left empty, and names the field; a save with Enabled unticked is never refused, so the page can always switch the connector off. After a save the page says whether the connector will be on and, if not, why. A Status card says whether the connector works and otherwise the first reason it does not (migration 0036 missing, not enabled, incomplete configuration, Microsoft provider disabled, public API URL not set) and counts the edge functions that list as tools; an "Enter in Claude" card shows the address and client ID to enter there. Every save is written to the audit log as `settings.mcp_connector.update`, with counts only. The row's format is unchanged, so a row written with SQL shows on the page and the connector reads a row written by the page as before. Apart from the new entry in the admin sidebar, nothing changes for an installation that does not open the page.
- **End-user MCP connector: a setup guide for your customer.** When the connector is on, Authentication → MCP connector offers a download of a Danish guide, generated from the saved settings, for the customer's Claude owner, Entra administrator and staff: the values to enter, who may sign in, how each person connects, the current tools and common problems. One self-contained HTML file with no secret in it; print or save it as PDF.
- **`ctx.userDb.query(sql, params)` for edge functions: a query as the caller.** It runs one statement on the `authenticator` connection with the caller's role (only `anon`, `authenticated` or `service_role`) and JWT claims set as PostgREST sets them, so `auth.uid()` and the tables' row-level security decide what comes back. The caller decides the rights: a user's JWT, on `/functions/v1/<name>` or through the connector, gives that user's; a service-role key or the operator's `invoke_function` runs as `service_role`, which bypasses row-level security. Each call starts from a clean session (`DISCARD ALL`) and is refused once the function's `timeout_ms` has run out. It uses `REALTIME_RLS_DATABASE_URL` (set by the bundled compose file) with a pool of its own, at most 5 connections per dashboard replica, opened on the first call. Without the variable, or without a caller (`verify_jwt` off, cron), the call fails with a message that says why; it never uses the admin connection. `ctx.db` is unchanged for every existing function. A statement whose text is built from a tool's arguments can switch to `service_role`, so arguments belong in parameters; see `docs/MCP-CONNECTOR.md`.

### Changed

- **End-user MCP connector: `read_only` is enforced for `ctx.userDb`.** For a tool marked `"read_only": true`, `ctx.userDb` runs in a read-only transaction in a call through the connector, and Postgres refuses a write. Until now the flag was only a hint to Claude.

### Fixed

- **Realtime authorized mode: an error on an idle connection of its row-level-security pool is logged.** When such a connection died (a Postgres restart, a terminated backend), the pool's error event had no listener and reached Node as an uncaught exception. It is now logged as `[realtime-rls] idle connection error`. The new `ctx.userDb` pool has the same listener.

## [2.18.0] - 2026-12-10

### Added

- **End-user MCP connector: the people who use an app built on Onebase can connect Claude to it with their Microsoft sign-in and call edge functions the project has chosen as tools, with their own rights.** It is a second MCP endpoint, `POST /mcp/v1/user`, separate from the operator endpoint at `/mcp/v1`, with its own OAuth authorization server under `/auth/v1/oauth/` (authorize, consent, token, an empty `jwks`) and discovery documents at `/mcp/v1/user/.well-known/oauth-protected-resource` and `/auth/v1/oauth/.well-known/openid-configuration`. The sign-in goes through the Microsoft provider's existing app registration and redirect URI, so nothing changes in Entra. The connector admits only a Microsoft account from a tenant listed in the setting's `allowed_tenant_ids`, matched to an existing, enabled user the way the regular Microsoft sign-in matches (an existing identity link, otherwise the email address), so that list must hold only the operator's own tenants. The connector never creates a user, but the regular Microsoft sign-in does, for any account that completes it (it checks neither the tenant list nor "Allow new signups"), so in effect every account in an allowed tenant that Microsoft lets sign in can connect: decide access inside the tools and through row-level security. A change to `allowed_tenant_ids` applies to new sign-ins only; connections made from a removed tenant keep working until they are revoked by SQL. A consent page is shown on every connection. Claude receives opaque tokens (access 1 hour, refresh 30 days and replaced at every refresh), stored only as SHA-256 hashes and accepted nowhere but `/mcp/v1/user`. A tool is an edge function with `mcp` metadata, set with `deploy_function`; it runs with a short-lived JWT for the connected user in its `Authorization` header, so a function that passes that header to `/rest/v1` gets the user's row-level security, while `ctx.db.query` still runs as admin and bypasses it. Results are text, cut at 50,000 characters; a body over 1 MiB or one that does not finish within the function's timeout is answered with an error. Each call to a listed tool writes one audit row, action `mcp_user.<function>`, with the user's email as actor. Two new rate-limit areas: `mcp_user` (120 requests per minute per connection) and `mcp_oauth` (300 per minute per client address, for authorize, consent and token). **Off by default:** the connector is on only when the new `mcp_connector` settings row is enabled and complete, the Microsoft provider is enabled, and a public base URL is set (`AUTH_REDIRECT_BASE_URL`, otherwise `API_PUBLIC_URL`); otherwise every new route answers 404 for every HTTP method and the Microsoft callback handles sign-ins exactly as before. Under the bundled `docker-compose.yml`, `API_PUBLIC_URL` always has a value (default `http://api.localhost`), so it must be set to the installation's real public API URL: the connector gives Claude addresses built from it. No new environment variables and no change to the bundled Caddyfile; an installation on the HTTP-only Caddyfile from `docs/DEPLOY.md` must add a `/mcp/v1*` block to use the connector. Enabling it, adding it in Claude, writing a tool, revoking connections and turning it off are described in `docs/MCP-CONNECTOR.md`. No operator action needed unless you want the connector.
- **`npm run test:mcp-connector`**, the connector's integration test (with `node --test dashboard/scripts/mcp-connector-unit-test.mjs` for its pure helpers). Run it only against a local test database: while it runs it switches the Microsoft provider off and on and rewrites the `mcp_connector` setting, and with `PG_SUPERUSER_URL` set it renames `auth.mcp_connections` and the `mcp` column for a moment. It puts all of this back at the end. It refuses to start when its database or dashboard host is not `localhost`, `127.0.0.1` or `::1`, unless `MCPC_TEST_ALLOW_REMOTE=1` is set.

### Changed

- **`get_function` (operator MCP) returns an `mcp` field once migration 0036 is applied:** the function's connector tool metadata, `null` for a function that is not a tool. Before the migration the field is left out and the output is as before.
- **`deploy_function` (operator MCP) accepts an optional `mcp` argument.** An object (`description`, `input_schema`, `read_only`) makes the function a connector tool, `null` withdraws it, and leaving the argument out keeps what is stored, so existing calls behave as before. Because `deploy_function` always replaces the function's code, a call that sends `mcp` must send the current code too; a call with `mcp` and no `code` is refused with "deploy_function replaces the function's code, so send the code together with mcp. get_function returns the current code." To change only the metadata, update `_dashboard.functions.mcp` with SQL. An invalid value is refused before anything is saved. Before migration 0036, a call that passes `mcp` saves the function and answers "Tool metadata needs migration 0036 (the function itself was saved)."
- **Three discovery paths under `/.well-known/` no longer go through the dashboard's login check:** `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration`, and the paths below them. They reach a route that serves the connector's discovery documents only while the connector is on and only for the API host, and answers 404 to everything else. On the dashboard host these paths used to redirect to `/login` and now answer 404. On the API host the bundled Caddyfile answers them with 404 before the dashboard sees them, so they become public there only while the connector is on and only if the operator adds the two optional `handle` blocks described in `docs/MCP-CONNECTOR.md`. Every other path, including other `/.well-known/` paths, behaves as before.

### Database

- **Migration `0036_mcp_connector.sql`** adds the table `auth.mcp_connections` (one row per connector connection, from the sign-in to the issued tokens; codes and tokens stored only as SHA-256 hashes; granted to `dashboard_admin` only), the nullable column `_dashboard.functions.mcp jsonb` (a function's tool metadata), and the rate-limit rows `mcp_user` and `mcp_oauth`. Additive and idempotent (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`). Mirrored into `postgres/init/06_auth.sql`, `postgres/init/10_functions.sql` and `postgres/init/13_rate_limits.sql` for fresh installs. Apply it with the usual migration loop. **Upgrade order:** 2.18.0 runs without it and nothing changes for users, but until it is applied Postgres logs one `ERROR` line for each operator `get_function` call (`column "mcp" does not exist`), for each `deploy_function` call that passes `mcp` (`column "mcp" of relation "functions" does not exist`), and for each run of the maintenance sweep (`relation "auth.mcp_connections" does not exist`), which runs 30 seconds after a dashboard replica becomes scheduler leader and then every 24 hours. The dashboard handles these errors; if you alert on Postgres log errors, apply the migration before deploying. The connector itself does not work without it.

## [2.17.2] - 2026-12-02

### Fixed

- **The Code tab of an edge function scrolls again.** Since 2.15.0 the editor was given `height: 100%` inside a page whose parents only have a minimum height, so the percentage resolved to "as tall as the code": the editor grew past its box, the box cut it off, and nothing could scroll, which left the lower part of a long function unreachable. The editor now carries its own height (the viewport minus the page chrome, at least 320px) and scrolls inside it. No operator action needed.

## [2.17.1] - 2026-11-30

### Security

- **MinIO is patched against CVE-2026-41145, CVE-2026-40344 and CVE-2026-42600.** The pinned release (`RELEASE.2025-04-08T15-41-24Z`) is affected by all three, and Caddy sends `/storage/v1/object/*` straight to MinIO, so the first two were reachable from the internet. CVE-2026-41145: an upload in the unsigned-trailer streaming format could name an access key in the query string and be authorised as that key without any signature; access keys are not secret (every presigned URL carries one), so this was a write without the secret key. CVE-2026-40344: the Snowball auto-extract upload accepted that same format with a made-up signature and unpacked the tar into the bucket. CVE-2026-42600: the internode `ReadMultiple` call accepted `../` in its paths and could read files outside the drive; it needs the root credentials, so it is the least serious here. The fixes are in `minio/security-backports.patch`: the access key is now taken only from where the signature is checked (the `Authorization` header, or the query string for a presigned URL), an unsigned-trailer request without an `Authorization` header is anonymous, Snowball uploads in that format are signature-checked, and `ReadMultiple` refuses paths that leave the drive. Requests Onebase itself makes (presigned upload and download, the dashboard's signed calls, multipart uploads) are handled exactly as before. Only these three are fixed: other MinIO fixes published after April 2025 are not included.

### Changed

- **MinIO now runs from Onebase's own image, `ghcr.io/<owner>/onebase-minio`, built from source in CI.** Upstream MinIO is archived, publishes no fixes for the community edition, and its images have been removed from Docker Hub and quay.io, so `minio/minio:RELEASE.2025-04-08T15-41-24Z` could no longer be pulled at all: a fresh install failed, and a server only kept working because the image was already on its disk. `minio/Dockerfile` clones that same upstream release, applies the patch and builds the binary; `build.yml` builds and pushes the tag named in `docker-compose.yml` when GHCR does not have it yet, and never rebuilds a published tag. It is the same MinIO release on the same `minio-data` volume, so no data is converted and the Versions page shows the same version (`minio --version` adds `.hotfix.onebase`). The image has no `mc`, so the healthcheck now calls `/minio/health/live` with `curl`, which is the check `mc ready` made. Operators: upgrading recreates the MinIO container, a few seconds without storage during which uploads in flight fail. With Fleet Updater this happens in the infrastructure step; by hand, run `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --wait minio` after checking out the release. The server must be able to pull `onebase-minio` from GHCR the way it pulls `onebase-dashboard`. Rolling back to 2.17.0 works on a server that still has the old image on disk, and brings the three vulnerabilities back.

## [2.17.0] - 2026-11-19

### Added

- **A magic-link token can stay valid until its user has set a password.** New column `auth.magic_link_tokens.reusable_until_password` (default `false`). A sign-in link is single-use, and in a browser opening it is using it: the verify page auto-submits. Invitation links get forwarded and land in shared mailboxes, so a colleague's click burned the link before the invitee reached "choose a password", and an administrator had to issue a new one. For a flagged token, `POST /auth/v1/magiclink/verify` now signs the user in without consuming it as long as the user has no password; `PUT /auth/v1/user` consumes the user's flagged tokens when a password is set. Expiry (`expires_at`) is unchanged, and a flagged token whose user already has a password is consumed on first use like any other. Once such a token is spent or expired and its user has a password, `GET /auth/v1/magiclink/verify` redirects to the token's `redirect_to` (re-checked against the allowed origins, no tokens attached) instead of rendering the error page, so the old invitation link leads to the app's sign-in screen; unflagged tokens still get the error page. Nothing in OneBase sets the flag: `/auth/v1/magiclink` still issues single-use links, so emailed sign-in links and passwordless portals are unaffected. An app opts in where it mints tokens itself (an invitation edge function writing to `auth.magic_link_tokens`). Trade-off for whoever opts in: until a password is set, the link is a reusable credential for its whole lifetime, and whoever opens it can choose the password. For such tokens `consumed_at` now records when the password was set, not when the link was first opened.

### Database

- **Migration `0035_magic_link_reusable_until_password.sql`** adds the column, mirrored into `postgres/init/06_auth.sql`. On an existing install, apply it **before** deploying 2.17.0: the verify route reads the column, so without it every magic-link sign-in fails. Idempotent; existing tokens get `false` and behave as before.

## [2.16.1] - 2026-11-19

### Changed

- **Microsoft login no longer dead-ends on raw JSON when the state check fails.** `/auth/v1/microsoft/callback` answered `{"error":"invalid_state"}` with a 400 whenever the `auth_ms_nonce` cookie was missing or did not match `state`. That happens in normal use, especially on iPhones: the login finishes in a different browser than it started in (a link opened from Outlook/Teams, then Safari or Authenticator takes over), the user presses Back or reloads after a successful login (the cookie is already gone), or more than 10 minutes pass. The user was left looking at JSON with no way forward. When `state` carries a `return_to` that passes `validateRedirectTarget`, the callback now redirects there with `#error=invalid_state` so the app can offer a retry or restart the login. No tokens are issued on this path and the target must still be on the allowed-origins list, so the check itself is unchanged. Without a valid `return_to` the response is the same JSON 400 as before. Apps: read `error` from the URL fragment on the `return_to` page to handle it; apps that ignore it just show their login page again.

## [2.16.0] - 2026-11-09

### Changed

- **Postgres and MinIO sizing is now set per host in `.env` instead of being hardcoded in `docker-compose.yml`.** 2.15.0 shipped `shared_buffers=1536MB`, `effective_cache_size=4GB`, `work_mem=16MB`, `maintenance_work_mem=256MB`, `max_wal_size=4GB` and a 2 GiB MinIO cap as literals, sized for the 8 GB production box. Applied unchanged on a smaller host (the 3.8 GiB staging box, for one) they exceed RAM and push Postgres into swap, and the only way to adjust them was to edit the compose file on the server, which makes `git pull --ff-only` in `scripts/deploy.sh` abort on the next release that touches that file. Each value is now `${PG_…:-<8 GB default>}` / `${MINIO_…:-…}`: unset, nothing changes (`docker compose config` renders the same Postgres command line and MinIO limits as 2.15.0); set in `.env`, it wins. New optional variables: `PG_SHARED_BUFFERS`, `PG_EFFECTIVE_CACHE_SIZE`, `PG_WORK_MEM`, `PG_MAINTENANCE_WORK_MEM`, `PG_RANDOM_PAGE_COST`, `PG_MAX_WAL_SIZE`, `PG_WAL_COMPRESSION`, `MINIO_GOMEMLIMIT`, `MINIO_MEMORY_LIMIT`. Ready-made sets for 4 GB and 16 GB hosts are in `.env.example` and `docs/OPERATIONS.md` → "Postgres and MinIO resource settings", and the lz4 fallback is now `PG_WAL_COMPRESSION=on` rather than a file edit. Operators: nothing to do on an 8 GB host. On any other size, write the values into `.env` **before** running `up -d --no-deps postgres` / `minio`; they take effect on that recreate (the same short restart described under 2.15.0). No image change and no migration — `git pull` is all the server needs for this one.

## [2.15.0] - 2026-11-04

### Added

- **Per-query statistics via `pg_stat_statements`.** Postgres now loads the extension at startup (`shared_preload_libraries` in `docker-compose.yml`, with `track_io_timing=on` so read/write time is included) and migration 0034 creates it. Every statement the server runs is recorded with its call count, total and mean time, rows, and buffer hits versus reads, with literals normalised out. Until now the only performance signal was the cumulative cache-hit ratio on the Home page, which says *that* reads miss the cache but not *which query* causes them. It is installed in the `_dashboard` schema on purpose: the extension grants `SELECT` on its view to everyone, and PostgREST exposes all of `public`, so installing it there would publish query shapes under `/rest/v1`. `dashboard_admin` (through `pg_read_all_stats`) and the SQL editor roles (through `pg_read_all_data`) see every row; other roles see other users' query text as `<insufficient privilege>`. A ready-made "top 20 by total time" query is in `docs/OPERATIONS.md` → "Postgres and MinIO resource settings".

### Changed

- **Postgres is now sized for the 8 GB backend box instead of running on stock defaults.** The only flag set until now was `max_connections`; everything else was Postgres's built-in default, which assumes a tiny machine: a 128 MB buffer cache, 4 MB per sort, a 64 MB vacuum budget, a 1 GB WAL ceiling, and a planner cost model for spinning disks. On the production box this showed as a 94.5% cache-hit ratio (the Home card's red band), a constant trickle of disk reads at idle, and roughly four times more bytes written than read, because the small WAL ceiling forced a checkpoint every few minutes with a full-page copy of every touched page after each one. `docker-compose.yml` now passes `shared_buffers=1536MB`, `effective_cache_size=4GB`, `work_mem=16MB`, `maintenance_work_mem=256MB`, `random_page_cost=1.1`, `max_wal_size=4GB`, `wal_compression=lz4`, and gives the container a 256 MB `/dev/shm` (Docker's 64 MB default is too small for parallel-query shared memory once `work_mem` goes up). These are the proportions managed providers apply (about a quarter of RAM for the buffer cache, half for the planner's estimate), scaled down for what shares the host; the 16 GB values are in the compose comment and the docs. Behavioural notes: query plans may change (index scans become cheaper, which is right on SSD; `random_page_cost` is the first thing to revert if one specific query regresses); WAL can occupy up to 4 GB on disk, and crash recovery after an *unclean* stop replays more — clean restarts are unaffected. **Operators: `shared_buffers` and `shared_preload_libraries` only take effect on a Postgres restart, and `scripts/deploy.sh` never touches Postgres, so this is applied deliberately** — about 5–15 seconds of database downtime during which REST, auth, edge functions, cron, the dashboard and realtime error and then reconnect on their own. The exact commands, the lz4 pre-check (`wal_compression=lz4` needs an image built with lz4, which the official images are; use `on` otherwise), and what each client does during the restart are in `docs/OPERATIONS.md` → "Postgres and MinIO resource settings". On a 16 GB host, scale per the comment in `docker-compose.yml`.
- **MinIO's background scanner is throttled and its memory is capped.** On the production box MinIO held 3 GiB (39% of RAM) and had read 1.79 TB from disk over 26 days while serving under 1 GB to clients: its scanner walks every object's metadata file in a loop (usage stats, healing, lifecycle), and on one disk with many small objects it never finishes, churning the page cache that Postgres — with its 128 MB buffer cache — relied on. The `minio` service now sets `MINIO_SCANNER_SPEED=slowest`, `GOMEMLIMIT=1500MiB` and a 2 GiB container memory limit. Onebase never reads the scanner's output (storage usage on Home is computed by listing objects in `lib/stats.ts`; bucket policies live in Postgres; no lifecycle, versioning or notification rules are configured), so nothing user-visible changes. New failure mode to know about: if MinIO ever needs more than the cap, Docker restarts it (a few seconds of storage unavailability) instead of it pushing Postgres into swap — watch `docker stats` for the first days and raise both numbers together on a bigger host. Applying it is `docker compose … up -d --no-deps minio`: a few seconds of storage unavailability, no database downtime; already-issued signed URLs stay valid.
- **The Home page's cache-hit hint now points at `shared_buffers` before RAM.** Below 95% it said "high disk pressure — consider more RAM", which on an install running the 128 MB default would have sent an operator shopping for hardware the database could not use. It now reads "cache misses — raise shared_buffers before adding RAM", and the amber band says "warming up, or shared_buffers is under-sized". Dashboard-only.

### Fixed

- **The Home page's Connections card showed `n / 0` instead of `n / 150`.** `lib/stats.ts` ran `SHOW max_connections` and read a column named `max`, but `SHOW` names its column after the setting (`max_connections`), so the maximum was always `undefined` → `0`. It now selects `current_setting('max_connections')` aliased as `max`. The active/idle counts were always right; only the cap was wrong. Dashboard-only; no migration.

### Database

- **Migration `postgres/migrations/0034_pg_stat_statements.sql`** runs `CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA _dashboard`. Idempotent and additive. Mirrored into `postgres/init/18_pg_stat_statements.sql` for fresh installs (the `18_` prefix orders it after `03_audit_log.sql`, which creates the schema). On an existing install, apply it after Postgres has been recreated with the new flags — or before; `CREATE EXTENSION` succeeds either way, but the view errors with "pg_stat_statements must be loaded via shared_preload_libraries" until the restart. It needs the `postgres` superuser, which the standard migration loop already uses.

## [2.14.0] - 2026-11-02

### Added

- **Insert rows from the Tables page, for `admin` and `read_write` users.** The Data tab of a real table in a non-system schema now has a "+ Insert row" button beside Refresh. It opens a drawer with one field per column (generated and `GENERATED ALWAYS AS IDENTITY` columns are skipped), marks which are required and which fall back to a default, and posts to a new `insertRow` server action. Blank fields are left out of the `INSERT` so the column default applies; values are sent as query parameters and Postgres casts them, so a bad value surfaces as the usual error banner. `read_write` users execute under the `dashboard_sql_rw` role inside a transaction, exactly as the SQL editor does, so the database, not the UI, is what stops them from doing anything but DML. The action re-checks role, schema, and that the target is a table (not a view) regardless of what the form sent, and audits as `table.insert_row` with the column names (never the values). `read_only` users see no button and the action rejects them. Known limitation: blank means "default", so an empty string or an explicit NULL over a non-null default can't be entered here; use the SQL editor for that. No migration: `dashboard_sql_rw` exists since 0020.
- **Delete rows from the Tables page, for `admin` and `read_write` users.** The Data tab of a real table in a non-system schema now has a checkbox per row and a select-all box in the header. Nothing else changes until something is ticked; then a bar appears above the grid with the count, a "Delete n rows" button that opens the usual confirmation dialog, and Clear. The selected primary-key values post to a new `deleteRows` action, which deletes them in one statement (`WHERE pk = ANY($1)`, capped at 500 keys). Only tables with a single-column primary key get checkboxes: that key is how rows are addressed, and the action re-resolves it from `pg_index` rather than trusting the form. Tables with no PK or a composite one get none (use the SQL editor). Same role model as Insert row: `read_write` runs under `dashboard_sql_rw` in a transaction, the action re-checks role and schema, and the delete is audited as `table.delete_rows` with the key column, the count and the keys. If some keys no longer exist the banner says how many were deleted. To make this possible the grid moved into a client component (`DataTable`); the server still renders every cell to text first, so sensitive columns reach the browser already masked, exactly as before. The page returns to the table's first page afterwards.
- **Edit rows from the Tables page, for `admin` and `read_write` users.** Double-click a row, or tick exactly one row and use "Edit" at the far right of the selection bar (deliberately away from Delete), to open a drawer showing every column with its current value. The primary key, masked (sensitive) columns, generated columns and `GENERATED ALWAYS AS IDENTITY` columns are read-only with the reason underneath; array and bytea values are read-only too, since they have no safe single-field text form (use the SQL editor). Nullable columns get a NULL toggle, so an empty string and SQL NULL are distinct, unlike Insert row where blank means default. Only fields that differ from what was loaded are posted (`set:<col>` / `null:<col>`), and the new `updateRow` action builds `UPDATE ... SET <changed> WHERE pk = $1` for just those, re-resolving the key from `pg_index` and the updatable column list from `information_schema` rather than trusting the form. Same role model as Insert and Delete, requires exactly one matched row, and audits as `table.update_row` with the key and the changed column names (never values). The drawer closes on any fresh server data so it never shows stale values. Dashboard-only; no migration.
- **Filter box on Admin → Functions → Environment variables.** The global edge-function env list had no way to find a key once it grew past a screen. The page now has the same client-side filter as the Functions, Cron and Enums tables: type to narrow the rows by key or description, with an "n of m" count beside the box. Values are not searched; only the key and description are matched. Dashboard-only; no migration.

### Security

- **Dashboard image upgraded from Node 22 to Node 24.22.1** (`dashboard/Dockerfile`, all three build stages). The Node 22 base image is flagged for known Node.js vulnerabilities; 24.22.1 is the current patched release. The tag is pinned to the exact version so builds are reproducible and what the scanner sees is what runs; bump the pin when the next Node security release lands. No application code changes. Operators: rebuild and redeploy the image (`docker compose up -d --build` locally, or run the Build & Release workflow and `scripts/deploy.sh`).
- **Next.js upgraded from 16.2.6 to 16.4.3.** `npm audit` rated the installed version critical: twenty advisories fixed between the two, including unauthenticated remote code execution in the Image Optimization API (SVG and AVIF inputs), in `use cache` functions and in `next/og`; denial of service through Server Actions, which every dashboard form uses; and an App Router middleware bypass, the layer that gates `/admin` here. Same major, so no API changes; `npm install` picks it up and the Docker image rebuilds with it. The remaining `npm audit` findings (`nodemailer` 8.x, `minio` 8.x and five transitive packages) are not addressed by this entry.
- **Transitive dependency security fixes via `npm audit fix`** (lockfile only, no `package.json` range changes): `sharp` (libvips, libheif and librsvg CVEs), `postcss` (arbitrary `.map` file read through `sourceMappingURL`, plus an XSS in stringified output), `nanoid` (infinite loop on bad sizes), `source-map-js` (event-loop DoS) and `baseline-browser-mapping` (process termination on invalid input). `npm audit` now reports 5 findings, all in `nodemailer` 8.x and the `minio` 8.x dependency chain (`decode-uri-component`, `query-string`, `stream-json`); each of those needs a major-version move, so they are left for a dedicated change.

### Changed

- **The edge-function Code tab's editor now fills the rest of the screen.** It was a fixed 520px box, which on a normal desktop display left the lower half of the tab empty and forced scrolling inside the editor for anything longer than ~30 lines. The function detail layout, the Code page and the editor are now a flex column, so the editor grows with the viewport, capped so the Save row below it stays on screen (never below 320px; on a short window the page scrolls instead). Other function tabs are unaffected visually. Dashboard-only; no migration.
- **`npm run create-admin` now reads `dashboard/.env.local` when it exists.** Running the dashboard outside Docker (README, "Running the dashboard outside Docker") already keeps the connection string in that file for `next dev`, but the admin bootstrap only looked at the shell environment, so you had to re-export `DATABASE_URL` by hand and a mispasted value failed with the confusing `getaddrinfo ENOTFOUND base`. Uses Node's `--env-file-if-exists` (Node 22.9+; the Docker image is on Node 24). Variables already set in the environment still win, so the Docker path (`docker compose run --rm dashboard npm run create-admin`) is unchanged.

### Fixed

- **The SQL editor's `read_write` path, and the new Insert row, no longer fail with "permission denied for table".** `dashboard_sql_rw` (migration 0020) was created `NOINHERIT` and made a member of `pg_read_all_data` / `pg_write_all_data`, but a NOINHERIT member does not receive its roles' privileges, so after `SET ROLE dashboard_sql_rw` every query on every table was denied. Both memberships are now granted `WITH INHERIT TRUE`, which applies the predefined roles' privileges regardless of the member's INHERIT attribute while keeping the role itself NOINHERIT. Found while testing Insert row against a fresh install; `read_write` users have effectively been read-only in the SQL editor since 0020.
- **`.env.example` now lists `FUNCTION_ENV_KEY`.** `docker-compose.yml` refuses to start without it (`FUNCTION_ENV_KEY must be set`), but the example never mentioned it, so a fresh install that followed the README's "fill in every blank" step failed at `docker compose up`. Generate it with `openssl rand -hex 32` (exactly 64 hex chars) and never change it once set, since existing encrypted edge-function env values become unreadable. No code change, no migration.

### Database

- **Migration `postgres/migrations/0031_sql_rw_inherit.sql`** re-grants `pg_read_all_data` and `pg_write_all_data` to `dashboard_sql_rw` `WITH INHERIT TRUE` (Postgres 16+ syntax; the stack runs 18). Additive and idempotent, no REVOKE. Mirrored into `postgres/init/02_roles.sql` for fresh installs. On an existing install, apply it before deploying this version or `read_write` users keep getting "permission denied" in the SQL editor and on Insert row.

## [2.13.0] - 2026-10-02

### Added

- **Private buckets can now be reached by end-users, authorized per object through the app's own RLS.** Until now an `authenticated` user could sign and upload only in *public* buckets; a private bucket was service_role only, which left an app two bad choices for files such as inspection photos of people's homes: make the bucket public (every object readable by anyone holding the URL, forever, outside RLS and unrevocable) or put a backend in front of every image. A bucket policy can now name a **`read_check`** and a **`write_check`**: a SQL function `public.<fn>(p_bucket text, p_keys text[]) returns setof text`. Before `/storage/v1/object/sign`, `/sign-batch` or `/upload` issues a URL for an end-user on a private bucket, the dashboard calls that function **through PostgREST with the user's own JWT** — so it runs as that user, `auth.uid()` is theirs, and every RLS policy on the tables it reads applies — and signs only the keys it returns. The typical body derives the owning row from the key prefix (`registrering/<id>/…`) and returns the key if the user can `SELECT` that row, which makes the app's existing table RLS the single source of truth for who may see a file. `sign-batch` resolves all keys of a bucket in one call. Set the checks in the bucket's Settings (dialog or page), via MCP `set_bucket_policy`, or listed by `list_buckets`.

  **Everything fails closed.** A missing, overloaded or wrongly-shaped function, a function that is `SECURITY DEFINER` (it would bypass the very RLS this relies on — refused when the policy is saved, and re-checked every 30 s before an answer is trusted, so altering it later stops it working), a timeout (5 s), a non-2xx response, or an answer containing a key that was not asked for — all deny every key. Keys are normalised before the function sees them: a leading `/`, a trailing `/`, `//`, `\`, a `.` or `..` segment, a control character or more than 1024 characters is refused outright, so `<id-I-can-see>/../<id-I-cannot>/x.jpg` can never be authorized on the first id.

- **`npm run test:storage-check`** — an integration test (two users, a throwaway RLS table and check functions) covering allowed and denied signing and uploads, mixed `sign-batch`, `..`/`//` keys, a `SECURITY DEFINER` check, a missing check, a private bucket with no check, and service_role.

- **Advisors** now report a private bucket's unusable `read_check` / `write_check` (as a warning: every end-user request for it is being refused) and, as info, a private bucket with no checks at all.

### Fixed

- **The SQL editor keeps its size when a query runs, and large results scroll inside their own box.** The editor used to snap from 60vh to 260px the moment a result appeared — so a long query became unreadable exactly when you wanted to re-read and re-run it — and the result table grew to the full height of its rows, which put the horizontal scrollbar of a 1,000-row result a thousand rows down the page. The editor now has a drag handle on its bottom edge, starts at 40vh, and remembers the height you give it (per browser, in localStorage). The result sits in a box capped at 75vh that scrolls both ways, so its horizontal scrollbar is always on screen, and the column headers stay pinned while you scroll the rows. Dashboard-only; no migration.

### Changed

- **The public storage routes answer `forbidden_object` instead of `forbidden_bucket` when an end-user is refused**, since the decision is now per key. The HTTP status (403) is unchanged; clients matching on the error string should accept both.

### Database

- **Migration `0033_bucket_policy_checks.sql`** adds `read_check` and `write_check` (nullable, constrained to a plain lowercase identifier) to `_dashboard.bucket_policies`; mirrored into `postgres/init/05_bucket_policies.sql` for fresh installs. **Upgrade order doesn't matter:** this version reads the columns tolerantly, so before the migration every private bucket simply behaves as before (service_role only), and saving visibility or size limits keeps working; only *setting* a check requires the migration.

  **Operator note:** PostgREST has to know a check function before it can be called. After creating one, reload its schema cache (`NOTIFY pgrst, 'reload schema'`, or MCP `reload_postgrest_schema`; behind PgBouncer with `PGRST_DB_CHANNEL_ENABLED=false`, restart the `postgrest` container). Until then the call 404s and the bucket denies — safe, but it will look like a broken check.

  Not included: an audit row per issued URL. Signing runs once per rendered image, and every `audit()` insert serialises on the chain's advisory lock; that cost needs measuring before it goes on the hot path. The TODO "Storage: fetch-time audit via MinIO notifications" stays open.

## [2.12.0] - 2026-09-09

### Fixed

- **The storage object browser no longer hangs the dashboard on buckets with more than ~10,000 folders, or folders with more than ~10,000 files.** `listLevel` in the bucket page drained minio-js's `listObjectsV2` *stream* to exhaustion before rendering anything. S3 returns at most 1,000 entries per response, so a level holding 10k entries cost ten sequential round trips to MinIO, buffered the entire listing server-side, serialised all 10k rows into the RSC payload, and then asked React to mount 10k `<tr>`s in one pass — several megabytes over the wire and a browser tab pinned at 100% CPU long enough to look like a hang. The listing is now cursor-based: the page issues exactly **one** `ListObjectsV2` request for the first 200 entries and hands the continuation token to the client, which pulls the next page only when the user presses **Load more**. Time-to-first-row is now independent of how large the folder is. Dashboard-only; no migration, no operator action.

- **The dashboard home page no longer blocks on a full walk of object storage.** `getMinioStats` listed *every key in every bucket* — recursively, unbounded — and `getDashboardStats` awaited it before the page rendered a single card. On a small install that is a few hundred milliseconds; on one with 10k folders × 10k files it is tens of millions of keys and the home page simply never paints, which is why the freeze looked dashboard-wide rather than confined to Storage. The walk is now bounded, cached, and off the critical path: it stops after `STORAGE_STATS_MAX_OBJECTS` keys (default 50,000) and reports the result as a floor ("at least 50,000 objects · 12.4 GB+") rather than pretending to a total; the result is cached in-process for `STORAGE_STATS_TTL_SECONDS` (default 300) and concurrent callers share one walk instead of each starting their own; and both cards that use it — "Storage buckets" and, for admins, "Object storage" — render inside their own `<Suspense>` boundary, so the rest of the page paints immediately and the numbers stream in behind a "measuring…" placeholder. **Operator note:** these two numbers are now explicitly approximate on large installs. Raise `STORAGE_STATS_MAX_OBJECTS` if you want an exact figure and can afford the scan; lower `STORAGE_STATS_TTL_SECONDS` if you want it fresher. Neither variable needs to be set — the defaults are the intended configuration.

- **Deleting a folder no longer buffers every key beneath it into memory.** `deleteFolder` collected the folder's entire key set into a single array (via the same drain-the-stream pattern) and then handed the whole thing to `removeObjects`. Fine for a handful of files; for a folder holding hundreds of thousands of objects it is an unbounded allocation in the dashboard process before a single object is removed. It now pages through the keys 1,000 at a time — both the S3 listing page size and the `DeleteObjects` batch size — deleting each batch as it arrives. In passing, per-key failures are no longer swallowed: `DeleteObjects` reports them in its *response body* rather than throwing, so a partial failure previously showed up as "Deleted folder (N objects)" with no indication anything had survived. The action now surfaces the first failure as an error and the audit row records how many objects were actually removed before it stopped.

### Added

- **A name filter in the object browser.** Paging 200 entries at a time is only half an answer for a folder with 10,000 of them — nobody is going to press "Load more" fifty times to reach `invoice-9xxx`. The filter box above the listing appends what you type to the S3 prefix, so MinIO does the narrowing and the dashboard still reads one page. It is a **prefix** match ("name starts with…"), not a substring one, and deliberately so: substring matching against S3 requires walking every key in the level, which is precisely the behaviour this release removes. It is a plain GET form in the same style as the audit-log filters — the URL carries `?q=`, so a filtered view is linkable and survives a reload. Entering a folder clears the filter.

### Changed

- **Confirm-delete dialogs are mounted on first open rather than on render.** `ConfirmDeleteForm` rendered a complete `<dialog>` — heading, close button, form, message, buttons — for every instance on the page, whether or not anyone opened it. On a listing that is one per row, so the object browser was paying for a few hundred full dialog subtrees' worth of DOM to show a few hundred "Delete" buttons. The trigger now mounts the dialog on its first click and opens it from an effect; once mounted it stays mounted, so focus, backdrop dismissal and form state behave exactly as before. This affects every list page that uses the component, not just Storage.

- **The bucket header no longer claims a folder-wide object count or size.** It used to read "N folders · M objects · X MB" for the current level, which was only ever true because the page had just listed the whole level — the number is not something S3 can report without the walk this release removes. The header now carries the bucket's policy facts (visibility, max upload, MIME allowlist) and the counts moved to a footer under the listing that says what is *loaded*, plus "there are more" while a continuation token remains.


## [2.11.0] - 2026-08-31

### Added

- **The used / expired magic-link page can be given its own copy and a way onward.** Sign-in links are single-use, so a user who re-opens the mail a week later hits this page — it is a routine destination, not a rare error, and it dead-ended: one fixed English paragraph, on the `api.*` host, with no link anywhere. That is a support call for every user who clicks an old link, and it gets worse the moment an app moves people onto passwords, since their invitation link is spent the second they finish setting one. Four optional fields under Authentication → Providers → Magic link now shape it: `error_title`, `error_body`, `sign_in_url` and `sign_in_label`. With a URL set the page renders a button to the app's sign-in screen; the text fields let an operator write it in their users' language, rather than the platform guessing at one. Every field is optional and blank keeps today's exact English page, so no existing install changes behaviour. Config only — no migration.

  The page still renders **one neutral response for every failure mode** (missing, expired, consumed, disabled account) and still never redirects, so it remains free of any oracle: the button is a static link the operator configured, not a destination derived from the request. `sign_in_url` is parsed and only `http`/`https` is rendered — a `javascript:` or `data:` URL is dropped and the page falls back to dead-ending. All four values are HTML-escaped.

## [2.10.0] - 2026-08-31

### Added

- **`PUT /auth/v1/user` — end users can set or change their own password.** Until now the only way an end user got a password was `/auth/v1/signup`; there was no way to set one afterwards. An account created without a password — invited by magic link, or arriving via Microsoft OAuth — could therefore never move to password sign-in, and nobody could rotate a password they already had. The dashboard's `resetEndUserPassword` admin action could do it, but only an operator could reach that. The endpoint takes `{ password, current_password? }` with the caller's access token, enforces the email provider's password policy, hashes with the same Argon2id parameters as sign-up, and returns a fresh access + refresh token pair. It answers `403 email_provider_disabled` when the email provider is off, mirroring sign-in. `GET /auth/v1/user` gains a derived `has_password` boolean (never the hash) so an app can tell "finish your invitation" from "change your password" without a second round-trip.

  Two callers are distinguished deliberately. A user who has **no** password yet is completing an invitation — there is nothing to re-authenticate against, so the re-auth toggles do not apply; demanding a current password there would make the invite flow impossible. A user changing an **existing** password must re-authenticate when the configuration asks for it. On success every existing session is revoked, so a password change signs the user's other devices out — and a new session is minted for the caller in the same response, because revoking without re-issuing would sign them out of the page they are standing on.

### Changed

- **"Secure password change" and "Require current password when updating" are now enforced.** Both toggles were persisted and shown under Authentication → Providers → Email but marked `pending`, because nothing consumed them — they were waiting for exactly this endpoint. `require_current_password_on_update` demands the current password on every change; `secure_password_change` demands it only when the last sign-in is older than 24h. The `pending` badge is gone from both, and their descriptions now say what they actually do. `secure_email_change` stays pending — that one still needs an email-change endpoint. **Operator note:** both default to on, so an app changing an *existing* password must send `current_password` or it gets `400 current_password_required`. First-time password sets are unaffected.

- **The password policy lives in one module.** `meetsRequirements` and the HaveIBeenPwned `isPwned` check were local functions inside `signup/route.ts`. A second endpoint needed the same rules, and copying them would have let sign-up and password-update drift apart over time. Both now call `checkPasswordPolicy()` from `lib/auth-password-policy.ts`, which returns the 400 body or `null`. Behaviour and error codes (`password_too_short`, `password_too_weak`, `password_pwned`) are unchanged.

### Database

- **`0032_password_update_rate_limit.sql`** — seeds the `password_update` rate-limit area (5 attempts / 15 min). Without it the new endpoint falls back to the generic 30-per-minute default in `lib/rate-limit.ts`, far too generous for an endpoint that, with "require current password" on, is an oracle for guessing the existing one. The counter is keyed on the user id rather than the IP, since the caller is authenticated and a whole subcontractor office can share one egress IP. Mirrored into `postgres/init/13_rate_limits.sql` for fresh installs. **On an existing install, apply migration `0032` before deploying** — the endpoint works without it, but at the loose default limit.

## [2.9.2] - 2026-07-21

### Fixed

- **Storage presigning no longer fails with `502 presign_failed: "Not Found"`.** `lib/minio.ts` built both the internal and public MinIO clients without a `region`, so minio-js resolved the bucket region on demand via a `GET /<bucket>?location` request against the client's own endpoint. For the **public-signing** client that endpoint is the public API host — where that path isn't proxied to MinIO (only `/storage/v1/object/*` is), so Caddy's catch-all returns 404 and `presignedPutObject`/`presignedGetObject` threw `Not Found`, 502'ing every external upload/download URL request. It went unnoticed because in-dashboard storage ops use the internal client against `minio:9000` (which answers the location request), and end-user uploads to private buckets were rejected earlier by policy — so the presign path was only reached once a bucket was made public and an authenticated client requested an upload URL. Fixed by passing `region: process.env.MINIO_REGION ?? "us-east-1"` to both clients so minio-js signs locally with no network lookup. `us-east-1` matches MinIO's default when `MINIO_SITE_REGION` is unset. Dashboard-only; no migration. **Operator note:** if you run MinIO with a custom `MINIO_SITE_REGION`, set the same value in the dashboard's `MINIO_REGION` env or signatures will be rejected.

## [2.9.1] - 2026-07-20

### Added

- **Search fields on the metadata admin pages.** RLS policies, Database functions, Grants, Enums, Edge functions, and Cron jobs each gain a filter box above their table, matching the existing Realtime page's filter (a `type="search"` input with a live "X of Y" count). Filtering is client-side over the rows already loaded for the current schema — no refetch — and each box searches the fields you'd actually look something up by: policies by table / policy name / role; DB functions by name / arguments / return type; grants by object or grantee role; enums by type name or value; edge functions by name or description; cron jobs by name / target function / schedule. Each table's list body was extracted into a small `"use client"` component; the surrounding page (schema picker, action buttons, RLS-status table) is unchanged.

### Fixed

- **The Enums page (`/admin/enums`) no longer fails to load.** `listEnums` built the values column with `array_agg(e.enumlabel …)`; because `enumlabel` is the Postgres `name` type, this produced a `name[]` (OID 1003) which node-postgres has no array parser for — the value arrived as a raw `"{a,b}"` string, so the page's `e.values.map(...)` threw `values.map is not a function` and the render crashed ("page couldn't load"). Fixed by casting to `text` — `array_agg(e.enumlabel::text …)` — so it comes back as a proper JS array, the same `::text[]` trick already used for `roles` in `listPolicies`. No migration or operator action needed; it's a dashboard-only query fix.

## [2.9.0] - 2026-06-25

### Added

- **Edge functions (`/functions/v1/*`) are now CORS-wrapped.** Browser apps served from an allowed origin can finally invoke edge functions: the route answers the `OPTIONS` preflight with `corsPreflight` and adds `Access-Control-Allow-Origin` to every verb's response via `withCors`, both keyed off the same `auth_allowed_origins` allowlist (Authentication → CORS origins) already used by `/auth/v1/*`, `/realtime`, and the storage URL-issuance endpoints. Previously there was no platform-level CORS on functions at all — the preflight hit Next.js's auto-generated `OPTIONS` (204, no CORS headers) and the browser blocked the request before the POST was sent, even for functions that set their own CORS headers (the function never ran on a preflight). A function that sets its own `Access-Control-Allow-Origin` still works — `withCors` overwrites it with the allowlist-resolved value. **Operator action on an existing install:** add each browser origin that calls a function (e.g. `https://husliste.husportalen.miltonhuse.dk`) under Authentication → CORS origins, then deploy this dashboard image. Origins not on the list get a `403` on the preflight (browser blocks), exactly like `/auth/v1/*`.

### Fixed

- **CORS origins admin page no longer claims edge functions and realtime are unwrapped.** The "What this does not cover" note was stale — realtime was already CORS-wrapped, and functions are now wrapped too. The page lists `/realtime` and `/functions/v1/*` alongside `/auth/v1/*` as covered surfaces.

## [2.8.1] - 2026-06-24

### Changed

- **The Connect dialog is now tabbed.** The modal splits into an **Application** tab (the API URL / anon-key env vars + usage, visible to everyone) and an admin-only **Direct database** tab (the `ssh -L` command + `localhost` connection parameters for Power BI / SQL clients). The direct-database details were previously an appended section; non-admins now simply see the single Application view with no tab strip. Same information — just reorganised into tabs.
- **The admin Settings page is split into API / Database / Logs categories** behind a Functions-style sub-sidebar, and the main sidebar entry is renamed from **Audit settings** to **Settings** (under a renamed **Administration** group). `/admin/settings` redirects to the API category. *API* holds the max-rows cap; *Database* holds the `bi_readonly` password rotation; *Logs* holds the audit log destination, database retention, and prune. No settings were removed — the page outgrew the audit-only name once it covered API and direct-database access too. Form redirects now land back on the relevant category; the whole area stays admin-only.

## [2.8.0] - 2026-06-24

### Added

- **Direct database connection for BI tools / SQL clients (Power BI) over SSH.** The DB speaks the plain PostgreSQL wire protocol, but the port is never exposed publicly — so a new read-only **`bi_readonly`** login role + an SSH-tunnel workflow give Power BI, Excel, DBeaver, or `psql` safe access. `bi_readonly` has `SELECT` on the `public` schema **only** (never granted `USAGE` on `_dashboard` / `auth` / any management schema, so credentials, secrets, and the audit log are unreachable), and is `BYPASSRLS` so reporting sees every row (RLS still constrains the public PostgREST clients; `ALTER ROLE bi_readonly NOBYPASSRLS;` to opt out). The role is created disabled (`NOLOGIN`) and only flips to `LOGIN` once `BI_READONLY_PASSWORD` is configured, so it can never accept an empty password. New section in **docs/OPERATIONS.md** documents the one-time enable plus the `ssh -L 5432:localhost:5432 …` + client-setup steps.
- **Connect dialog → Direct database connection (admin-only).** The dashboard's **Connect** modal gains an admin-gated section with the install's real values pre-filled: the `ssh -L` command (host derived from `API_PUBLIC_URL`), the `localhost` connection parameters (port, database, `bi_readonly` user, "disable SSL — the tunnel encrypts" note), a Power BI hint, and copy buttons for the command and connection string. It renders only when the signed-in operator's role is `admin` — non-admins never see this privileged access path. The existing API URL / anon-key section is unchanged and stays visible to everyone.
- **Rotate the `bi_readonly` password from the dashboard (Admin → Settings → Direct database access).** A *Rotate password* button generates a strong (≈192-bit, connection-string-safe) password, sets it via a `SECURITY DEFINER` helper (`dashboard_admin` can't `ALTER ROLE` directly — same pattern as the API row-cap setting), and shows it **once**. It takes effect immediately with no restart, also serves as the in-UI way to set the password the first time (no `.env` edit needed), and is audited as `settings.bi_readonly_password.rotate`. The password is never written to the URL, the audit log, or the query text (bound parameter).

### Changed

- **Production Postgres is now published on the server's loopback (`127.0.0.1:5432:5432`)** instead of being fully unpublished (`docker-compose.prod.yml`). This is the SSH-tunnel target: still unreachable from off-box (loopback only), but `ssh -L` can now forward to it. To lock the DB down completely instead, set `ports: !override []` and use `docker exec`.

### Database

- **`0031_bi_readonly_rotate_fn.sql`** — `_dashboard.rotate_bi_readonly_password(text)`, the `SECURITY DEFINER` helper backing the dashboard's *Rotate password* button (validates length ≥ 16, requires the role to exist, `ALTER ROLE … LOGIN PASSWORD %L`). `EXECUTE` granted to `dashboard_admin` only. Idempotent; mirrored into `postgres/init/17_bi_readonly.sql` for fresh installs. On an **existing** install, apply it after `0030` to enable in-UI rotation.
- **`0030_bi_readonly_role.sql`** — creates the `bi_readonly` role with `SELECT` on `public` (existing + default privileges for both the bootstrap superuser and `dashboard_admin`-created tables), and seeds `LOGIN`/password from `BI_READONLY_PASSWORD`. The password is a **one-time seed**: it is applied only while the role has no password, so re-running the migration (every upgrade re-runs all migrations) can never revert a rotated password. **Rotate** with a single instant, no-restart statement — `ALTER ROLE bi_readonly PASSWORD '<new>';` (after a leak; `.env` is not re-asserted over it). Purely additive — no existing role is touched and nothing is `REVOKE`d. Idempotent; mirrored into `postgres/init/02_roles.sql` for fresh installs. On an **existing** install (only needed to use the feature): add `BI_READONLY_PASSWORD` to `.env`, recreate `postgres` so it sees the var (`docker compose … up -d postgres`), then apply `0030`.

## [2.7.0] - 2026-06-22

### Added

- **Owner filter on Admin → Access tokens.** A dropdown (shown only when more than one owner holds tokens) narrows the token table to a single owner's tokens, with per-owner counts in each option, so it stays clear who created what as the list grows. Filtering is client-side over the already-loaded list — nothing is refetched.

### Changed

- **Revoked tokens are now hidden from the Access tokens list.** `listTokens` filters `revoked_at IS NULL`, so revoked tokens no longer clutter the table. The row is kept in the database (revoke stays a soft-delete) and the revocation is recorded in the audit log, so nothing is lost — it just drops out of the live view.
- **The Claude Desktop connection snippet now uses the direct `cmd /c npx … --header "Authorization: Bearer <token>"` form**, replacing the `${AUTH_HEADER}` env-var indirection introduced in 2.6.0. A bare `"command": "npx"` frequently fails with `ENOENT` on Windows because the spawned process can't resolve the `npx` shim; running it through `cmd /c` resolves the shim, and passing the header as a single inline argv entry sidesteps the argument-splitting concern the env-var form was working around. The note now documents the macOS/Linux variant (`"command": "npx"`, drop `"/c"`). Docs-only — no behavioral change to the MCP server.

## [2.6.1] - 2026-06-22

### Fixed

- **Authorized-mode realtime delivered nothing — every event was silently dropped (regression present since 2.4.0).** `_dashboard.realtime_can_select` evaluates a table's RLS SELECT policy in the subscriber's context by doing `SET LOCAL ROLE authenticated` + setting `request.jwt.claims` (the same thing PostgREST does), over the hub's non-BYPASSRLS `authenticator` connection. But the function shipped as **`SECURITY DEFINER`**, and Postgres forbids changing the `role` GUC inside a security-definer function (`ERROR 42501: cannot set parameter "role" within security-definer function`). So the check threw on every call, the function's own `EXCEPTION WHEN OTHERS` swallowed it and returned `false`, and **every authorized-mode event, on every table, for every subscriber, was dropped.** Basic mode (no RLS check) was unaffected — hence "basic works, authorized = silence." The function is now **`SECURITY INVOKER`**, so it runs as the `authenticator` caller (which *is* allowed to `SET ROLE authenticated`, and is what the design always intended); `authenticator` is also granted `EXECUTE` on `_dashboard._policy_applies`, which it now evaluates as the caller. Anyone on 2.4.0–2.6.0 with a table in **authorized** mode is affected and should apply this. (The 2.5.0 realtime logs made this diagnosable: the swallowed `42501` now surfaces as an `authorize_error`.)

### Changed

- **Realtime logs are now capped at 24h across the board.** Previously `error` rows were kept 7 days (noise 24h); the log is a debugging aid, not an audit trail, so errors now expire after 24h too. The error/noise split and the row-count caps are retained, so a denial storm still can't evict error rows within the 24h window.

### Database

- **`0028_realtime_can_select_invoker.sql`** — `ALTER FUNCTION _dashboard.realtime_can_select(...) SECURITY INVOKER` and `GRANT EXECUTE ON FUNCTION _dashboard._policy_applies(oid[], text) TO authenticator`. Idempotent; mirrored into `postgres/init/09_realtime.sql` for fresh installs. On an **existing** install: apply `0028` (no dashboard redeploy needed — it's a database-only fix; authorized-mode delivery starts working immediately).
- **`0029_realtime_logs_24h.sql`** — redefines `_dashboard.prune_realtime_logs` so its default `p_error_age` is 24h (was 7 days). Idempotent; mirrored into `postgres/init/09_realtime.sql`. On an **existing** install: apply `0029` (database-only).

## [2.6.0] - 2026-06-22

### Security

- **MCP `db:read` / `db:write` scopes are now enforced by dedicated Postgres roles, not a string filter.** The MCP SQL paths previously ran reads as `dashboard_admin` and writes via `dashboard_sql_rw`, relying on the `PROTECTED_OBJECTS` regex to keep tokens out of credential/secret/audit tables. That regex is bypassable (a quoted identifier like `_dashboard."access_tokens"`, or `SET search_path` + an unqualified name), so a `db:read`/`db:write` token could in principle reach `auth.users`, `_dashboard.access_tokens`, or `_dashboard.function_env`. The read path now `SET ROLE`s into `mcp_reader` and the write path into `mcp_writer` — roles granted **only** on the `public` application schema, so `_dashboard`, `auth` and every other management schema are unreachable at the database layer regardless of how the SQL is written. `db:ddl` stays `dashboard_admin` (admin-scoped, trusted). The regex is retained as defense-in-depth and still guards the `db:ddl` path. Token scope selection and in-place editing are unchanged; the scopes you pick now map to a hard boundary.

### Fixed

- **`db:write` over MCP failed outright on PG16+.** `dashboard_sql_rw` is `NOINHERIT`, so `SET ROLE` stripped its `pg_*_all_data` privileges and every write hit `permission denied` — even on legitimate `public` tables. `mcp_writer` is granted directly (not via a predefined-role membership), so its privileges survive `SET ROLE`.

### Added

- **Claude Desktop connection instructions on Admin → Access tokens.** `claude_desktop_config.json` silently skips the `type: "http"` transport that Claude Code / Cursor use, so the page now documents the `mcp-remote` stdio bridge (with the env-var header form that avoids a known argument-splitting bug, and a Windows `cmd /c` note).

### Database

- **`0027_mcp_sql_roles.sql`** — adds `mcp_reader` (SELECT) and `mcp_writer` (SELECT/INSERT/UPDATE/DELETE) with explicit grants on `public` only, plus default privileges so future `dashboard_admin`-created tables are covered. Purely additive: no app-facing role (`anon`, `authenticated`, `authenticator`, `service_role`) is touched and nothing is `REVOKE`d, so application users are unaffected. Idempotent; mirrored into `postgres/init/02_roles.sql` for fresh installs. On an **existing** install: **apply `0027` before deploying the dashboard image** — the code `SET ROLE`s into these roles, so deploying the image first (without the roles) breaks all MCP SQL until the migration runs.

## [2.5.0] - 2026-06-22

### Added

- **Realtime logs — observability for the change stream (Admin → Realtime logs).** Authorized mode fails *closed*: if the per-subscriber RLS check errors, a payload won't parse, or the listener connection drops, the event is silently discarded — which made "basic works, authorized delivers nothing" impossible to diagnose. The fan-out path now records diagnostics to `_dashboard.realtime_logs` and a new admin page surfaces them with table / level / event filters and pagination. Captured events: `authorize_error` (the previously-swallowed exception, with its message), `authorize_deny` (a subscriber was filtered out by RLS), `subscribe`, `token_expired`, `realtime_disabled`, `invalid_token`, `subscribe_error`, `connection_lost`, and `payload_parse_error`. Each row carries the table, level (`info`/`warn`/`error`), the subscriber's `sub`, and a JSON detail. Successful delivery is never logged (it stays off the hot path).
- **Table search on Admin → Realtime.** A filter box narrows the table list by `schema.table`, with a live "N of M" count, so toggling realtime stays usable as the table list grows. A **View logs** link sits alongside it.

### Changed

- Realtime logging is bounded so it can never fill the disk or drown the signal: identical entries are throttled per `(table, event, subscriber)` — errors at most once per 10 s, routine denials/lifecycle at most once per minute — and writes are fire-and-forget so logging can never block or break delivery. Retention (`_dashboard.prune_realtime_logs`, run opportunistically) splits rare `error` rows (kept 7 days) from routine `info`/`warn` noise (kept 24 h, capped at 20 000 rows) under a 50 000-row absolute ceiling, so a denial storm on one table can never evict the error rows that matter.

### Database

- **`0026_realtime_logs.sql`** — adds `_dashboard.realtime_logs` (indexed by `created_at` and by `(schema, table, created_at)`) and `_dashboard.prune_realtime_logs(error_age, noise_age, max_rows, max_noise)`. Writes come from the dashboard (`dashboard_admin`); the table is never on the successful-delivery path. Idempotent; mirrored into `postgres/init/09_realtime.sql` for fresh installs. On an **existing** install: apply `0026`, then deploy the dashboard image (the engine instrumentation ships with it) — no config or restart beyond the normal deploy.

## [2.4.0] - 2026-06-17

### Added

- **Realtime "authorized" mode — per-subscriber RLS filtering.** Each realtime table now has a mode (Admin → Realtime): **basic** (the previous behavior — every change broadcast to all subscribers, RLS not applied) or **authorized** (each event is filtered per-subscriber by the table's RLS SELECT policy before delivery). In authorized mode, before an event reaches a given subscriber, the fan-out hub asks Postgres to re-evaluate the table's SELECT policy for the changed row in *that subscriber's* auth context (`role authenticated` + their JWT's `request.jwt.claims`), over a dedicated non-BYPASSRLS `authenticator` connection — the same predicate PostgREST applies. A row a user cannot SELECT via REST can no longer reach them via realtime. INSERT/UPDATE are checked against the new row, DELETE against the old. The decision is computed once per distinct user identity per event and reused across that user's subscribers. The Admin → Realtime page gains Off / Basic / Authorized controls and shows each table's RLS status.

### Security

- **Closed a realtime confidentiality gap.** Previously the change stream was strictly table-level: any authenticated user who subscribed to an enabled table received every row's full payload, including rows their RLS SELECT policy forbids. Tables switched to authorized mode are now filtered per-subscriber. **Existing enabled tables migrate as `basic`, preserving current behavior** — opt sensitive tables into authorized mode (which requires RLS enabled on the table). Fail-closed throughout: an RLS error, an invalid/expired JWT, a truncated (>~8 KB) DELETE, or any inability to establish context drops the event rather than sending it. JWTs that expire mid-stream now stop delivery and emit an `event: token_expired` (the client must mint a fresh token and reconnect) instead of streaming on under a stale token. The RLS check never runs on a BYPASSRLS connection. The "RLS does NOT filter events" caution is retired for authorized-mode tables (security advisor and docs updated accordingly); it still stands for basic mode.

### Database

- **`0025_realtime_authorized.sql`** — adds `_dashboard.realtime_tables.mode`; `_dashboard.realtime_can_select(schema, table, row, keys, op, claims)` (SECURITY INVOKER, fail-closed) which combines the table's permissive/restrictive SELECT policies and evaluates them against the changed row as `authenticated`; helper functions `_dashboard._pk_cols` and `_dashboard._policy_applies`; an updated `_dashboard.realtime_notify` trigger that attaches the primary key to oversized (truncated) events so authorized mode can still filter them; and an `enable_realtime(schema, table, mode)` overload. Idempotent; mirrored into `postgres/init/09_realtime.sql` for fresh installs. On an **existing** install: apply `0025`, then set `REALTIME_RLS_DATABASE_URL` (an `authenticator` connection) on the `dashboard` service and restart it.

## [2.3.0] - 2026-06-17

### Added

- **Nested folders in storage buckets** — the dashboard storage browser now supports Supabase-style folder hierarchies. Navigate into folders (tracked via a `?prefix=` query param with a clickable breadcrumb back to the bucket root), upload files into the folder you're viewing, and create empty folders with **New folder**. Folders are listed non-recursively so each level shows its subfolders (S3 *common prefixes*) above its files; an empty folder is materialised as a zero-byte `.emptyFolderPlaceholder` object that the listing hides. Deleting a folder removes every object beneath it (recursive). The `?prefix=` value is sanitised — leading/duplicate slashes are collapsed and any `..` traversal is rejected — so a folder prefix can never escape its bucket. The public storage API was already nesting-capable (the `/storage/v1/object/upload` and `/sign` routes accept multi-segment keys), so this change is dashboard-only; existing flat buckets are unaffected.

## [2.2.0] - 2026-06-16

### Changed

- **PostgREST now connects directly to Postgres instead of through PgBouncer.** It was routed through the transaction-mode pooler, which silently drops the session-level `LISTEN` PostgREST uses for schema-cache reloads — so the `pgrst` channel had to be disabled and any newly created table or column 404'd over `/rest/v1` until a manual `docker compose restart postgrest`. PostgREST self-pools (`PGRST_DB_POOL`) and reuses a bounded set of backends regardless of API traffic, so this does not change how it scales with users; PgBouncer is retained for the dashboard, serverless, and ad-hoc clients (and a comment on the service warns against routing PostgREST back through it). Prepared statements (`PGRST_DB_PREPARED_STATEMENTS`) are re-enabled now that connections aren't transaction-pooled — a small per-query win.

### Fixed

- **Newly created tables and columns no longer 404 over the REST API.** With PostgREST on a direct connection the `pgrst` `LISTEN` channel works again, and new DDL event triggers fire a schema-cache reload automatically (see Database), so a table created via the dashboard, SQL editor, or a migration is queryable at `/rest/v1/<table>` within a second — no restart required.

### Database

- **`0024_postgrest_reload.sql`** — `_dashboard.pgrst_reload()` plus `ddl_command_end` and `sql_drop` event triggers that `NOTIFY pgrst, 'reload schema'` after any schema change. Idempotent; mirrored into `postgres/init/16_postgrest_reload.sql` for fresh installs. On an **existing** install: apply `0024`, deploy the `postgrest` service change (direct connection + `PGRST_DB_CHANNEL_ENABLED=true`), and restart `postgrest` once to pick up the new config — after that, reloads are automatic.

## [2.1.0] - 2026-06-16

### Added

- **Row search in the table browser** — a single-column filter (contains / equals) on a table's Data tab. Applied server-side and composed with keyset pagination, so it searches the whole table rather than just the loaded page. The value is always a bound parameter and the column is validated against the table's real columns, so a hand-crafted query string can't inject. Shown for keyset-paged tables (those with a single-column primary key).
- **Add column from the table browser** — a trailing **+** column on the Data tab opens a right-side drawer to add a column. Admin-only, real tables in non-system schemas. Curated type allow-list (`text`, `integer`, `bigint`, `boolean`, `timestamptz`, `date`, `uuid`, `numeric`, `jsonb`) so the type fragment of the generated DDL is never user-controlled; optional `NOT NULL` (refused with a clear message on a table that already has rows). Audited as `table.add_column`.
- **Adjustable API row cap** — Admin → Settings now has **API — max rows per request**. It writes PostgREST's in-database config (`pgrst.db_max_rows` on the `authenticator` role, via a `SECURITY DEFINER` helper since `dashboard_admin` can't `ALTER ROLE` directly) and persists the value for display. The new value applies on the next `docker compose restart postgrest` (the page says so); the schema-cache reload re-enabled in 2.2.0 covers DDL, not this role-level config GUC. A static default of `1000` (`PGRST_DB_MAX_ROWS`) caps fresh installs from first boot.

### Changed

- **Table browser pagination is now keyset-based** for tables with a single-column primary key — it seeks via `WHERE pk > cursor` instead of `OFFSET`, so paging stays fast at any depth. Counts above 50k rows use the planner's estimate (`reltuples`) instead of an exact `count(*)`. Views and composite- / no-PK tables keep offset paging.
- **Table view layout** — the data grid now scrolls horizontally and vertically inside a height-bounded box with a sticky header. The page itself no longer shows a second vertical scrollbar, and the horizontal scrollbar is reachable without scrolling to the bottom of a long table.
- The admin settings page heading is now **Settings** (it hosts the new API section alongside the audit settings).

### Fixed

- **Table pagination could hang on large tables** — the "Next" button appeared stuck. Every page render ran an exact `count(*)` plus a deep `OFFSET` scan, which on large tables hit the 30s `statement_timeout` so the navigation never resolved. Keyset paging + estimated counts (above) fix it.

### Removed

- **The sample `todos` table is no longer created on fresh installs.** `postgres/init/04_sample_schema.sql` now only sets up the load-bearing `authenticated` role; it no longer creates the demo table, its policies, or seed rows. Existing databases are unaffected — init scripts run only on first boot.

### Database

- **`0023_api_max_rows.sql`** — `_dashboard.set_api_max_rows()`, the `SECURITY DEFINER` helper backing the adjustable API row cap. Idempotent; mirrored into `postgres/init/15_api_config.sql` for fresh installs. On an **existing** install, apply it (as postgres) and add `PGRST_DB_MAX_ROWS` (default `1000`) to the `postgrest` service env to get the cap.

## [2.0.4] - 2026-06-15

- fix 404 error on mcp page

## [2.0.3] - 2026-06-15

### Added

- **Built-in MCP server** at `api.*/mcp/v1` (Streamable HTTP, stateless) so AI coding agents (Claude Code, Cursor, VS Code) can work against an instance the way the Supabase MCP works against a Supabase project. 22 tools across database (list_tables, execute_sql, apply_migration + a new `_dashboard.migrations` ledger, generate_typescript_types), debugging (get_logs, get_advisors security lints, explain_query, verify_audit_chain), edge functions (list/get/deploy/invoke), storage, cron, and docs (search_docs, generate_client_snippet, get_api_url, get_anon_key). See `MCP-PLAN.md` for the design.
- **Personal access tokens** — Admin → Access tokens. Hashed at rest, expiring, individually revocable, scope-limited, read-only by default; capabilities are additionally capped by the owner's current dashboard role at use time. The connect page renders ready-to-paste Claude Code / Cursor config.
- **MCP safety rails** — SQL runs through the SQL editor's existing role ladder (read-only transaction / `dashboard_sql_rw` / admin); credentials, secrets, and the audit log are unreachable through raw MCP SQL; destructive statements require a confirm-token round-trip; all returned data is wrapped in prompt-injection boundaries; every tool call is rate-limited (new `mcp` area) and written to the hash-chained audit log, failing closed if the audit write fails. Threat model documented in `SECURITY.md`.

### Database

- **`0022_access_tokens.sql`** — `_dashboard.access_tokens`, the `_dashboard.migrations` ledger, and the `mcp` rate-limit seed. Idempotent; mirrored into `postgres/init/14_access_tokens.sql` for fresh installs.
## [2.0.2] - 2026-06-12

### Added

- **Connect button in a new top header.** Every authenticated page now has a slim top bar with a green **Connect** button (Supabase-style). It opens a modal pre-filled with this install's real connection values — the public API URL (`API_PUBLIC_URL`) and the anon key — formatted as ready-to-paste environment variables. A framework picker (Next.js / Vite / Expo / Server) switches the env-var prefix (`NEXT_PUBLIC_` / `VITE_` / `EXPO_PUBLIC_` / none) so the `ONEBASE_URL` and `ONEBASE_ANON_KEY` lines match the target app, with copy buttons for the `.env` block and a framework-agnostic `fetch` usage snippet. The anon key is shown in the clear because it's a public, embeddable credential; the modal points to **Admin → API keys** for the server-side `service_role` key. The button degrades to hidden if `API_PUBLIC_URL` is unset or the anon key can't be minted, rather than breaking the page.

## [2.0.1] - 2026-06-12

### Added

- **Views and materialized views now appear in the tables list.** The Tables sidebar previously listed only ordinary tables (`pg_class.relkind = 'r'`); it now also shows views (`v`) and materialized views (`m`), each with a `view` / `mview` badge. The table detail page badges them in the header and skips the "Row Level Security is off" warning, which doesn't apply to views. Dropping one issues the matching `DROP VIEW` / `DROP MATERIALIZED VIEW` instead of `DROP TABLE`.

## [2.0.0] - 2026-06-08

A scaling + security release. Realtime now fans out over a single Postgres connection (thousands of concurrent subscribers cost one connection, not one each); the cron scheduler and audit-retention sweeper are leader-elected so the dashboard can run multiple replicas; and a full security audit's findings are fixed across storage, auth, the SQL editor, edge functions, and rate limiting. **Major-upgrade release: ships new migrations (`0019`–`0021`) and behaviour changes that affect existing API clients — read Breaking first.** Fresh installs need no migration step; the init scripts already include everything.

### Breaking

- **Edge functions with `verify_jwt` now require an authenticated caller by default.** A valid signature is no longer sufficient — the caller's token role must be ≥ the function's new `min_role` (default `authenticated`), so the public `anon` key alone no longer reaches a JWT-gated function. To allow anon on a specific function, set its **Minimum role** to `anon` (Admin → Edge functions → Overview), or turn Verify JWT off for truly-public functions.
- **Storage signing is now bucket-visibility aware.** `authenticated` end-users may only sign GET/upload URLs for **public** buckets; **private** buckets require a `service_role` token (your backend signs on the user's behalf after its own check). Previously any authenticated user could sign for any object in any bucket.
- **The SQL editor no longer lets `read_write` users run DDL.** `read_write` now runs under a restricted role (DML on all data, but no `CREATE`/`DROP`/`ALTER`/`TRUNCATE`/role management); `read_only` runs in a read-only transaction; `admin` keeps full access.
- **Production compose runs 2 dashboard replicas** (`deploy.replicas: 2`). Set it back to `1` in `docker-compose.prod.yml` for a single-instance install. Caddy load-balances via a new `dashboard_lb` snippet — regenerate the HTTP-only Caddyfile from `docs/DEPLOY.md` (section 2.4) if you maintain one by hand.

### Database

Apply all new migrations (idempotent) before deploying the new image on an **existing** install. Fresh installs get them from the init scripts automatically.

- **`0019_rate_limits.sql`** — `_dashboard.rate_limits` (config) + `_dashboard.rate_limit_hits` (counter) + `rate_limit_take()` for cross-replica auth rate limiting.
- **`0020_sql_editor_role.sql`** — `dashboard_sql_rw` restricted role for the SQL editor (read/write all data, no DDL).
- **`0021_function_min_role.sql`** — adds `min_role` to `_dashboard.functions`.
- The init scripts (`postgres/init/*.sql`) are now a **complete** snapshot — every migration through `0021` is folded in, so a fresh database comes up fully initialised with no migration step (verified by diffing a from-init database against a fully-migrated one).

  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml cp postgres/migrations postgres:/tmp/migrations
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec postgres bash -c \
    'for f in /tmp/migrations/*.sql; do echo "==> $f"; psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f "$f" || exit 1; done'
  ```

### Added

- **Horizontal scaling for the dashboard** — the cron scheduler and audit-log retention sweeper are leader-elected via a Postgres advisory lock (`lib/scheduler.ts`), so exactly one replica runs them with automatic failover. Run N replicas behind Caddy (dynamic-upstream load balancing). See `docs/OPERATIONS.md` → "Running multiple dashboard replicas".
- **Realtime fan-out** — all SSE subscribers on a replica share one Postgres `LISTEN` connection (`lib/realtime-listener.ts`); concurrency is bounded by memory, not DB connections. Load-tested to 2000 concurrent streams on a single connection.
- **Rate-limit settings** — Admin → Rate limits: per-area (sign in / sign up / magic link) configurable throttles, enforced in Postgres so they hold across replicas.
- **Grants page** — Admin → Schema → Grants: table/view privileges per schema.
- **Enums page** — Admin → Schema → Enums: user-defined enum types and their values.
- **Per-function minimum role** — Admin → Edge functions → Overview.
- **Delete a table from the UI** — hover a table in the Tables sidebar → ⋮ → Delete (admin-only, `RESTRICT`, audited).
- **Realtime load-test harness** — `npm run loadtest:realtime` (`dashboard/scripts/realtime-loadtest.mjs`).

### Security

- **Storage object-level authorization** on sign / sign-batch / upload (see Breaking).
- **Configurable, cross-replica auth rate limiting** on sign in / sign up / magic link.
- **Argon2id hardened** to OWASP parameters (m=19 MiB, t=2, p=1); existing hashes keep verifying.
- **`verify_jwt` is now an authorization floor** via `min_role` (see Breaking).
- **SQL editor privilege separation** (see Breaking).
- **Microsoft OAuth `return_to`** is validated against the redirect allowlist before tokens are issued — closes a token-leaking open redirect.
- **Constant-time sign-in** — argon2 verify always runs (against a decoy for unknown accounts), removing a user-enumeration timing oracle.
- **Security response headers** — `X-Frame-Options`, CSP `frame-ancestors`, `X-Content-Type-Options`, `Referrer-Policy`, HSTS, `Permissions-Policy` on every route.
- **RLS-off warnings** — public (RLS-disabled) tables are flagged in the Tables list (amber dot) and on the table page.

### Changed

- **`next dev` / `next build` use webpack** (`--webpack`), working around a Turbopack bug where `node-cron` in `instrumentation.ts` failed to resolve and leaked postcss worker processes into multi-GB of orphaned `node.exe`.
- **Sidebar** — RLS policies, DB functions, Grants, Realtime, and Enums are grouped under a collapsible **Schema** menu.

### Fixed

- **`postgres/init` no longer lags `postgres/migrations`** — fresh installs were missing everything from migration `0011` on (cron, functions, function-env, realtime, …); init is now a complete, verified snapshot, so a freshly-reset database is no longer missing tables like `_dashboard.cron_jobs`.
- **PgBouncer image build** — `pgbouncer/entrypoint.sh` is forced to LF; a CRLF checkout made the container fail with `exec /entrypoint.sh: no such file or directory`. Added `.gitattributes` to keep shell scripts LF on all platforms.

## [1.5.0] - 2026-06-05

Passwordless magic-link sign-in for end users, operator-side end-user creation, and a smoother tables browser. **This is a major-upgrade release: it ships a new database migration (`0018`) — apply it before deploying the new dashboard image.**

### Database

- **`0018_magic_link.sql`** — adds `auth.magic_link_tokens` (single-use, hashed sign-in tokens) and seeds the disabled `magiclink` row in `auth.providers`. Idempotent; safe to run with the rest of the migration loop:

  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml cp \
    postgres/migrations postgres:/tmp/migrations
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec postgres bash -c '
    for f in /tmp/migrations/*.sql; do echo "==> $f"; psql -U postgres -d postgres -f "$f" || exit 1; done
  '
  ```

### Added

- **Magic-link (passwordless email) sign-in** — new `magiclink` auth provider, disabled by default. Two endpoints: `POST /auth/v1/magiclink` (`{email, redirect_to}` → always `200 {}`, no account enumeration) and `/auth/v1/magiclink/verify` (GET renders an auto-submitting confirm page so mail scanners can't burn the token; POST atomically consumes it and 303-redirects to the app with tokens in the URL fragment — same contract as the Microsoft callback, so `onecodebase-js`'s `getSessionFromUrl()` handles both). Security defaults: tokens are 32 random bytes stored as SHA-256 hashes, single-use, 15-minute expiry (configurable 1–60 min); `redirect_to` must be `https` and on the CORS origin allowlist (the `*` wildcard is rejected — no open redirects) and is pinned at request time; per-user cap (3/hour, silent) plus per-IP flood brake (429); users are only created on request when *Allow signups* is on — otherwise unknown emails are silently ignored. SMTP is configured per install in Admin → Auth providers (host/port/TLS/credentials, from address, app name, link expiry, session TTL); the SMTP password is stored AES-256-GCM-encrypted using the existing `FUNCTION_ENV_KEY`. Magic-link sessions can use a shorter refresh TTL (`session_ttl_days`, 1–30) than the platform's 30-day default — intended for external-user portals. **No new required env vars.**
- **Dev mail catcher** — `docker-compose.override.yml` (auto-loaded in dev only) ships a [Mailpit](https://github.com/axllent/mailpit) service: point the provider's SMTP host at `mailpit:1025` and read sent mail at `http://127.0.0.1:8025`. Production compose never loads it.

- **Create end users from the dashboard** — Admin → End users has a **+** button (top right) → *End user* → a slide-over panel from the right with email + password. Provisions the account directly (argon2-hashed, `email` identity row, audit-logged) so operators never need to enable public signups to onboard users. Pairs with the existing Reset password / Disable / Delete row actions.

### Changed

- **Tables sidebar scrolls independently** — the table list in `/tables` now has its own scrollbar instead of scrolling away with the page content; long table lists and long table pages no longer fight over one document scroll.
- **OAuth redirect base URL now defaults to `API_PUBLIC_URL`** — the Microsoft sign-in callback URL is derived from `API_PUBLIC_URL` (which every install already sets), so `AUTH_REDIRECT_BASE_URL` no longer needs to be configured. It remains available as an optional override for the rare case where the OAuth callback host differs from the api host, and is now forwarded to the dashboard container by `docker-compose.yml` when set. The Auth Providers admin page shows the resulting redirect URI (`<api-host>/auth/v1/microsoft/callback`) for copy-paste into the Azure app registration. No migration, no new required env vars — a normal patch upgrade.

## [1.4.0] - 2026-06-02

Dashboard admins can now manage RLS policies on tables they didn't create, and the realtime SSE endpoint is reachable from allowed browser origins. **This is a major-upgrade release: it ships a new database migration (`0016`) — apply it as the `postgres` superuser before deploying the new dashboard image.**

### Database

- **`0016_app_owner_rls.sql`** — introduces the `app_owner` owner role and reassigns existing `public` tables to it (see Added). Idempotent; safe to run with the rest of the migration loop. **Must be applied as the `postgres` superuser** (it creates a role, reassigns ownership, and creates an event trigger):

  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml cp \
    postgres/migrations postgres:/tmp/migrations
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec postgres bash -c '
    for f in /tmp/migrations/*.sql; do echo "==> $f"; psql -U postgres -d postgres -f "$f" || exit 1; done
  '
  ```

### Added

- **Supabase-style `auth.*` RLS helpers** — `auth.uid()`, `auth.role()`, `auth.email()`, and `auth.jwt()` now ship in the `auth` schema, so apps ported from Supabase can write `USING (owner_id = auth.uid())` instead of repeating `(current_setting('request.jwt.claims', true)::json ->> 'sub')::uuid`. They wrap the verified JWT claims PostgREST already exposes via `request.jwt.claims` (shape fixed by the token signer: `sub`, `email`, `role`), are `STABLE` / `SECURITY INVOKER` (they read only request GUCs, never table data), and are granted `USAGE` + `EXECUTE` to `anon`, `authenticated`, and `service_role` — schema `USAGE` exposes no data since the `auth` tables carry no grants for those roles. New install: `postgres/init/08_auth_helpers.sql`. Existing install: run `postgres/migrations/0017_auth_helpers.sql` once as the `postgres` superuser (`docker compose exec -T postgres psql -U postgres -d "$POSTGRES_DB" < postgres/migrations/0017_auth_helpers.sql`).
- **`app_owner` shared owner role** — a NOLOGIN group role that owns every `public` table; `dashboard_admin` is a member `WITH INHERIT`, so it passes Postgres's ownership checks and the whole admin team (who share that one connection) can manage RLS without ownership being pinned to a single login role. A `SECURITY DEFINER` event trigger (`app_owner_assign_on_create`, in `_dashboard`) reassigns any newly created `public` table to `app_owner`, so RLS management never regresses for tables created via the SQL editor or `psql`. New install: `postgres/init/07_app_owner.sql`. Existing install: run `postgres/migrations/0016_app_owner_rls.sql` once as the `postgres` superuser (`docker compose exec -T postgres psql -U postgres -d "$POSTGRES_DB" < postgres/migrations/0016_app_owner_rls.sql`).

## [1.3.5] - 2026-05-28

Non-admin operators get read-only access to several admin pages, and the tables browser / policies / DB functions hide system schemas from `read_only`.

### Added

- **Read-access for non-admin roles** — `read_write` and `read_only` can now view (but not edit) RLS policies, DB functions, edge functions (Overview / Invocations / Logs tabs only — Code stays admin-only), and Cron jobs. Pages render without their write controls: no "+ New", Edit, or Delete buttons; the function Overview's Settings form is replaced by a read-only summary and the Danger zone is hidden; `/admin/db-functions/<oid>` shows the function source in a read-only CodeMirror. Server actions still call `requireAdmin()` so a direct POST from a non-admin is rejected — the UI changes are cosmetic, the action gates are the security boundary.

### Changed

- **System schemas hidden from `read_only`** — the tables browser, RLS policies, and DB functions pages all filter `_dashboard` and `auth` out of their schema pickers for `read_only`, and reject direct URLs like `/tables/audit_log?schema=_dashboard` or `/admin/db-functions/<oid>` (when the function lives in a system schema) with `404`. The tables sidebar's "Show system schemas" toggle is hidden from `read_only`, and its localStorage value is ignored so a returning `read_only` on a shared machine can't bring system schemas back. `read_write` and `admin` are unchanged. The SQL editor remains the deliberate escape hatch — `read_only` can still `SELECT … FROM _dashboard.audit_log` from `/sql`.

### Security

- Middleware's `/admin/*` gate now uses an explicit allowlist (`isNonAdminReadable`) for non-admin readable subpaths. Admin-only routes — `/admin/functions/env`, `/admin/functions/<name>/code`, `/admin/db-functions/new`, `/admin/api-keys`, `/admin/audit`, `/admin/auth-providers`, `/admin/cors`, `/admin/end-users`, `/admin/realtime`, `/admin/system`, `/admin/users`, `/admin/settings` — still return `404` (not `403`) for non-admins, matching the existing convention. Subpath matching is conservative: `/admin/functions/env/foo` and `/admin/functions/<name>/code/anything` are both blocked.

## [1.3.4] - 2026-05-27

### Added

- **Table schema view** — the table browser (`/tables/<name>`) now has **Data** / **Schema** tabs (URL-driven, `?view=schema`). The Schema tab renders the columns as a copyable `CREATE TABLE` statement (with a Copy button), alongside **Indexes** (`pg_get_indexdef`) and **Constraints** (`pg_get_constraintdef`) listings. Metadata is read from `pg_catalog` with bound parameters; identifiers in the generated DDL go through `quoteIdent`.
- **SQL editor best-practice snippets** — replaced the sample-data / CRUD example snippets with best-practice templates for this stack: an RLS-secured `uuidv7` table (with the `anon`/`authenticated` grants PostgREST needs), an `updated_at` trigger, a foreign key + index, RLS policies (public read / authenticated insert / owner-only via the JWT `sub` claim), and index / unique-constraint / `EXPLAIN` helpers. The read-only inspection queries are kept (the "Schema" group is renamed "Inspect").

### Changed

- **SQL editor sizing** — the editor is now tall (~60% of the viewport) while you compose and shrinks to a compact height once a result is on screen, leaving room for the output.
- **Themed scrollbars** — vertical and horizontal scrollbars across the dashboard now match the dark neutral UI (slim neutral-700 thumb, transparent track) instead of the OS default.

## [1.3.3] - 2026-05-27

**Upgrading from 1.3.2:** this release moves the bundled database from Postgres 16 to 18, so existing installs need a one-time Postgres major upgrade alongside the usual dashboard deploy:

```bash
git pull --ff-only             # pulls the new compose (postgres:18-alpine + PGDATA pin)
./scripts/pg-major-upgrade.sh  # migrates the DB 16 → 18 (backs up first; prompts before destructive steps)
./scripts/deploy.sh 1.3.3      # deploys the 1.3.3 dashboard image
```

Fresh installs get Postgres 18 automatically and skip the middle step. The dashboard runs against either major — the major upgrade is what makes the native `uuidv7()` default usable.

### Added

- **Component versions page** — Settings → Versions (`/admin/system`). Reads the live versions of the running stack at page load: Dashboard / Next.js / React / Node.js (from the dashboard process), PostgreSQL (`version()`), PgBouncer (admin-console `SHOW VERSION`, using the existing `dashboard_admin` credentials it already has admin/stats rights for), PostgREST (its `Server` header via `POSTGREST_INTERNAL_URL`, default `http://postgrest:3000`), and MinIO (SigV4 admin-info call with the existing root credentials). Detection is best-effort and fault-isolated — a down or unreachable service shows `unavailable` rather than breaking the page. Caddy is listed as not runtime-detectable (it hides its version and its admin API is container-local). Admin-gated like the other `/admin/*` pages.
- **Database backup & major-upgrade scripts** — `scripts/pg-backup.sh` dumps the whole cluster (all databases + roles) to a gzipped file under `./backups/`, and `scripts/pg-major-upgrade.sh` performs a safe dump-&-restore Postgres major upgrade with the stock image (back up → fresh cluster on the new major → restore in a throwaway container so the bundled `init/` scripts don't double-seed). Documented under [Upgrading PostgreSQL (major version)](docs/OPERATIONS.md#upgrading-postgresql-major-version).

### Changed

- **PostgreSQL upgraded to 18** (`postgres:18-alpine`) — for the native `uuidv7()` function. **New tables now default their primary key to `uuidv7()`** instead of `bigserial`/`gen_random_uuid()`: a time-ordered UUID that keeps UUIDs' unguessable / globally-unique properties while indexing far better than random `uuidv4`. The sample `public.todos` table demonstrates the convention (`id uuid PRIMARY KEY DEFAULT uuidv7()`); existing tables (`auth.*`, `_dashboard.*`) are unchanged. **Upgrade note:** `deploy.sh` only recreates the dashboard (`--no-deps`), so it never changes the running Postgres — existing installs keep their current major until an operator deliberately recreates the `postgres` service. A data volume initialised by an older major won't start under a newer one (Postgres refuses an incompatible data dir rather than harming the data), so a major upgrade needs a dump/restore (use `scripts/pg-major-upgrade.sh`); fresh installs initialise cleanly. The compose file also pins `PGDATA=/var/lib/postgresql/data`, because Postgres 18+ otherwise moves the data dir to a version-specific path (`/var/lib/postgresql/<major>/docker`) — pinning it keeps the data at the existing volume mount.

## [1.3.2] - 2026-05-27

CORS allowed-origins are now managed from the dashboard instead of only the `AUTH_ALLOWED_ORIGINS` env var.

### Added

- **CORS origins admin page** — Authentication → CORS origins. Add/remove the browser origins allowed to read responses from `/auth/v1/*` and the storage URL-issuance endpoints. Input is validated and canonicalized (via `URL.origin`, dropping any path/trailing slash; `*` is accepted for "any origin"), a `*` entry shows a warning, and every change writes an audit row (`settings.cors_origins.add` / `settings.cors_origins.remove`). Admin-gated like the other `/admin/*` pages.

### Changed

- **CORS allowlist is now database-backed** — `lib/cors.ts` reads the `auth_allowed_origins` setting (cached in-process for 30s, invalidated immediately on save) and falls back to the `AUTH_ALLOWED_ORIGINS` env var only until the list is first saved from the UI. After that the database is authoritative — even an empty list (explicit "allow nothing"); a DB error falls back to the env var rather than blocking requests. No migration: the setting row is created on first save, so existing env-configured installs keep working until then.
- **Dashboard user roles are editable inline** — the Role column on the Dashboard users page is now a dropdown that saves on selection, replacing the 1.3.1 "Make admin" button. The backing `setUserRole` action refuses to demote the last admin or to change your own role (enforced server-side and reflected in the UI), and audits each change as `user.role_change` with `{ from, to }`.

## [1.3.1] - 2026-05-27

### Added

Admin Role can now be given to dashboard users

## [1.3.0] - 2026-05-26

Public APIs consolidated under a single `api.*` host, end-user auth gets CORS, storage moves out from under its own subdomain to `api.*/storage/v1/object/*` (Caddy strips the prefix and forwards directly to MinIO — no Node in the byte path, so large videos and Range requests scale with MinIO bandwidth). Operator console gains the version chip, system-schema toggle in the tables browser, and reusable Loader / RefreshButton components.

### Added

- **Public API consolidation under `api.*`** — `/rest/v1/<table>` (PostgREST tables), `/rpc/v1/<fn>` (PostgREST RPC), `/auth/v1/*` (end-user auth), `/realtime` (SSE), `/functions/v1/<name>` (edge functions), and `/storage/v1/object/*` (storage proxy) all live on the api host. `dashboard.*` returns 404 for the API paths so there's one canonical surface for clients, docs, and CORS.
- **CORS at `lib/cors.ts`** — `withCors(handler, { methods })` adds `Access-Control-*` headers; `corsPreflight({ methods })` handles OPTIONS. Origin allowlist driven by new `AUTH_ALLOWED_ORIGINS` env var (empty / `*` / comma-separated origins). Applied to every `/auth/v1/*` route and the storage URL-issuance endpoints. Non-browser callers (curl, server-to-server) ignore CORS and keep working regardless of the setting.
- **Storage URL-issuance endpoints** — `POST /storage/v1/object/sign/<bucket>/<key>` returns a short-lived SigV4 GET URL; `POST /storage/v1/object/sign-batch` mints up to 100 in one call (for galleries); `POST /storage/v1/object/upload/<bucket>/<key>` validates bucket policy (max size, MIME allowlist) and returns a 5-minute presigned PUT. JWT-gated (authenticated or service_role).
- **System-schema toggle in the tables browser** — `_dashboard` and `auth` schemas are hidden by default; a "Show system schemas" checkbox in the sidebar reveals them and persists to localStorage. When a system schema is active, the sidebar shows a "Read-only · use the admin UI" pill; the row viewer shows a banner linking to the dedicated admin page (Dashboard users, End users, Audit log, Edge functions, Cron jobs, Storage buckets, Auth providers). SQL editor stays unrestricted as the escape hatch.
- **Reusable Loader / RefreshButton components** — `<Loader size="…" label="…" />` for inline spinners (drops into buttons or table cells); `<LoaderBlock />` for centered card-level loading; `<RefreshButton onRefresh?={…} />` calls `router.refresh()` inside a `useTransition` so server-rendered pages re-fetch with visible pending state. `tables/[name]/loading.tsx` wires up the Suspense fallback so the spinner shows on navigation, pagination, schema switches, and refresh.
- **Dashboard version chip in the sidebar** — `v<package.json#version>` rendered next to the "Onecodebase" header.

### Changed

- **Storage architecture: Caddy strip-and-forward** — `/storage/v1/object/*` is matched by Caddy on the api host. The three URL-issuance prefixes (`/sign/*`, `/sign-batch`, `/upload/*`) go to the dashboard; everything else under `/storage/v1/object/*` strips the prefix and forwards to internal MinIO. `header_up Host {host}` preserves the original Host header so SigV4 verifies against the same hostname the SDK signed. Bytes never traverse Node; HTTP Range requests / video seeking work natively because MinIO handles them.
- **`getShareLink` returns api-host URLs** — public buckets get `api.<host>/storage/v1/object/<bucket>/<key>` (no query; MinIO's anonymous-read ACL serves them); private buckets get the same path with a SigV4 query string. Caddy strips the prefix before MinIO sees the request, so signatures verify.
- **Sidebar scroll lock** — `(app)/layout.tsx` uses `h-screen overflow-hidden` (was `min-h-screen`) and `<main>` is the only scroll context, so long tables don't push the sidebar off-screen.
- **`FUNCTION_ENV_KEY` and `API_PUBLIC_URL` forwarded to the dashboard container** — both were latent bugs. `FUNCTION_ENV_KEY` was added in v1.0.0 but never wired through `docker-compose.yml`, so encrypted-env reads would have failed in a containerized install with a missing-key error. `API_PUBLIC_URL` is needed by `lib/minio.ts` to know which endpoint to sign storage URLs against.
- **MinIO `MINIO_BROWSER_REDIRECT_URL`** — now derived from `DASHBOARD_PUBLIC_URL` instead of `MINIO_PUBLIC_URL` (MinIO's console isn't publicly exposed and the old env var is gone).

### Removed

- **`files.*` hostname** — Caddy block and DNS record both retired. MinIO is internal-only, reached exclusively through `api.*/storage/v1/object/*`.
- **`FILES_HOST` and `MINIO_PUBLIC_URL` env vars** — gone from `.env.example`, `docker-compose.yml`, and both deployment guides.
- **Dead helpers** — `lib/minio.ts:minioPublicBaseUrl()` and `lib/storage.ts:publicReadPolicy()` (briefly removed earlier in this cycle, then restored when the visibility mirror returned); the abandoned `lib/storage-signing.ts` HMAC scheme that the first storage-proxy iteration used.

### Breaking

- **All public API URLs moved to `api.*` with new prefixes.** Tables at `https://api.<host>/<table>` → `https://api.<host>/rest/v1/<table>`. The same applies to RPC, auth, realtime, functions, and storage. Clients pointed at the old paths will 404. `dashboard.<host>` returns 404 for those paths now (used to forward them to the dashboard process); update any internal callers.
- **`files.<host>` is gone.** Existing presigned URLs from v1.2.0 stop resolving after the Caddy reload. The dashboard's Share button reissues against the new host; rerun any pinned share links you want to keep.
- **Public buckets need their MinIO ACL re-saved once.** The v1.2.0 → v1.3.0 churn intentionally cleared MinIO's anonymous-read policy mid-transition, then put it back in the final design. Open each public bucket's policy modal once and click Save — the dashboard re-mirrors the ACL, no other action needed.
- **`AUTH_ALLOWED_ORIGINS` is empty by default.** Browser apps from any cross-origin host will be blocked by CORS until this is set (`*` for local dev, explicit origin list for production). Non-browser clients (curl, server-to-server) work without it.
- **`FUNCTION_ENV_KEY` is now required at container start.** Existing installs that worked through v1.2.0 by chance (the env key wasn't enforced) will now fail to start the dashboard container until the key is in `.env`. Generate with `openssl rand -hex 32`.

## [1.2.0] - 2026-05-26

Design refresh for the login page.

### Changed

- **Login page redesign** — visual overhaul of `/login`. Layout, typography, and form styling refreshed; supporting UI extracted into `dashboard/app/login/_components/` for reuse and clarity.

## [1.1.0] - 2026-05-22

Operability + performance pass. The home page now gives admins a live overview, audit-log growth is bounded by a configurable retention window, deletes go through a single confirmation modal, and the data path is sized for a few hundred concurrent users via connection pooling + edge-function compile caching.

### Added

- **Edge function JWT gate** — new `verify_jwt` flag on `_dashboard.functions`, default ON. When on, `/functions/v1/<name>` requires a valid JWT signed with `PGRST_JWT_SECRET` (the same secret PostgREST uses). Accepts `Authorization: Bearer <token>`, the `apikey:` header (Supabase-client convention), or `?token=` for `EventSource`-style callers. Missing or invalid tokens get `401` with an audit row. The function receives the verified claims as `ctx.user = { id, email, role }` (each nullable) — `role` is the discriminator (`"anon"` / `"authenticated"` / `"service_role"`). Cron-triggered runs bypass the gate (they never enter the HTTP route).
- **API keys page** — `/admin/api-keys`. Renders the anon key (always visible) and the service-role key (masked behind a Reveal button) with copy buttons and inline guidance on which to use where. Both keys are deterministic JWTs derived from `PGRST_JWT_SECRET` (no `iat`, fixed `exp` of 2100-01-01) so they're stable across restarts. Every page visit writes an `api_keys.view` audit row.
- **Home overview** — admin-only Resource counts (tables, storage objects, edge functions, cron jobs, end users, audit rows), Server capacity used (database size, object storage, audit JSONL files), and live Database health (`pg_stat_activity` connections, cache hit ratio with colour-coded thresholds, longest active query).
- **Audit-log retention** — configurable from Admin → Audit settings. Defaults to 30 days. A daily in-process sweeper deletes rows older than `audit_retention_days`. Stores the last-deleted row's hash in `audit_chain_anchor` so the chain verifier still works on the retained window. Manual "Run prune now" button for ad-hoc runs.
- **Reusable confirm-delete modal** — `(app)/_components/ConfirmDeleteForm.tsx`. Replaces `window.confirm` + bare submit forms across cron jobs, function env vars, function "Danger zone", storage bucket / object, and end-user deletes. Each callsite has a tailored message about the side effects.
- **Cron schedule help** — small `?` icon next to the Schedule field in the cron-job modal expands an inline reference (field layout, operators, examples, UTC note).
- **Edge function trigger metadata** — every invocation (HTTP or cron-driven) writes one `function.invoke` audit row via a shared `auditInvocation` helper. New **Trigger** column on the invocations page shows `HTTP` or `cron: <job-name>`.
- **Server-side edge function syntax check** — `validateFunctionCode()` runs the same `new AsyncFunction(...)` compile step on save. Bad code is rejected with the SyntaxError, not silently stored.
- **PgBouncer service** — transaction-pool multiplexer in front of Postgres. PostgREST and the dashboard's general queries now route through `pgbouncer:6432`; realtime keeps a direct connection to Postgres for `LISTEN`. Image built from `pgbouncer/Dockerfile` (Alpine + the `pgbouncer` package); config generated from env vars at container start. Defaults: `pool_mode = transaction`, `default_pool_size = 30`, `max_client_conn = 1000`.
- **Realtime connection pool** — new `realtimePool()` in `lib/db.ts` bypasses PgBouncer (max 50, no statement timeout) so SSE `LISTEN` connections survive.
- **Edge function compile cache** — `getCompiled(fn)` keyed by `name + updated_at`. Repeat invocations skip the per-call `new AsyncFunction(...)` parse; edits bust the cache automatically via `updated_at = now()`.

### Changed

- **Connection pool sizes** — dashboard `pg.Pool max`: 10 → 30; `PGRST_DB_POOL`: 10 → 30.
- **Postgres `max_connections`** — 100 → 150 via the postgres service `command:` override. Postgres container recreates to pick this up.
- **PostgREST tuning for transaction pooling** — `PGRST_DB_PREPARED_STATEMENTS=false` (server-side prepared statements don't survive transaction pooling), `PGRST_DB_CHANNEL_ENABLED=false` (schema-cache reload via `LISTEN pgrst` doesn't either; restart PostgREST after DDL changes).
- **Password generation guidance in `README.md`** — `openssl rand -hex 24` instead of `openssl rand -base64 24`. Base64 can include `/` and `+`, both of which break URL-form Postgres connection strings.

### Database

- Migrations **0012** (`audit_retention_days = 30` seeded into `_dashboard.settings`), **0013** (`GRANT pg_read_all_stats TO dashboard_admin`, so the Home DB-health card can see all sessions), **0014** (`verify_jwt boolean DEFAULT true` on `_dashboard.functions`), and **0015** (`ALTER ROLE … SET statement_timeout = '30s'` for `dashboard_admin` and `authenticator`, since PgBouncer drops the client-side startup param). Applied in order via the existing major-upgrade flow.
- `postgres/init/03_audit_log.sql` and `02_roles.sql` mirror these for fresh installs.

### Security

- Edge function endpoints are no longer open by default. Existing functions retain whatever behaviour their code already implemented; the new `verify_jwt` toggle is on by default, so a fresh function won't accept anonymous calls without an admin explicitly opting it out.
- `PGRST_JWT_SECRET` is now passed to the dashboard container (latent bug — `/auth/v1/signin` and `/realtime` were both reading it via `process.env` but `docker-compose.yml`'s dashboard service was never forwarding it from `.env`).
- `pg_read_all_stats` is a built-in read-only stats privilege; it does not grant access to any data, only to `pg_stat_*` views.
- The audit chain verifier now seeds `expectedPrev` from `audit_chain_anchor` so retention pruning cannot silently truncate undetected — the anchor must match the oldest surviving row's `prev_hash`.

### Breaking

- **Edge functions now require a JWT by default.** All functions created before this release get `verify_jwt = true` from the migration's column default, so existing public endpoints will start returning `401 missing_token`. To restore the previous behaviour for a specific function, untick "Verify JWT" on its Overview tab. Clients that should keep working without changes should switch to sending the anon key (visible at `/admin/api-keys`) in the `apikey:` header.
- The new `pgbouncer` service means `scripts/deploy.sh` is **not** enough on existing servers — it runs `--no-deps`, which won't create new services or recreate `postgrest` / `postgres` with the new connection-string and command-line settings. First upgrade requires a full `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`.
- Recreating `postgres` triggers a few seconds of downtime. The `postgres-data` volume is preserved, so no data loss.
- After upgrade, **schema changes (new tables, columns) require `docker compose restart postgrest`** to refresh PostgREST's schema cache — auto-reload via `LISTEN` is disabled to be compatible with PgBouncer transaction mode.
- Any pre-existing `.env` with a `/` in `AUTHENTICATOR_PASSWORD` (older `openssl rand -base64 24` output) must be rotated. `ALTER ROLE authenticator WITH PASSWORD '<new>';` and update `.env`, then `docker compose up -d --force-recreate pgbouncer postgrest`.

## [1.0.0] - 2026-05-21

Dashboard milestone. Operator console now covers tables, SQL, storage, audit, end-user auth, realtime, edge functions, and cron — bringing the platform to feature parity with the core Supabase Studio surface.

### Added

- **Dashboard layout** — left sidebar, Supabase-style nested sub-sidebars on Tables, Storage, Functions; reusable `Card` panel surface; per-page max-widths and centering where appropriate.
- **Three-role user model** (`admin` / `read_write` / `read_only`) on dashboard operators, with middleware-enforced admin gating for `/admin/*` routes.
- **Tables browser** — schema picker covering every non-system schema, paginated row view with column types, sensitive-column masking for password hashes and refresh tokens.
- **SQL Editor** — CodeMirror with PostgreSQL highlighting, Ctrl/Cmd+Enter to run, role-gated (`read_only` restricted to SELECT/WITH/EXPLAIN/SHOW), snippet sidebar, audit logging of every statement.
- **Storage** — bucket browser sub-sidebar, per-bucket policy (visibility, max upload MB, MIME allowlist) mirrored to MinIO bucket policy, file detail side panel with preview (image/video/audio/PDF/text), Share button with presigned URLs for private buckets / direct URLs for public.
- **Audit log viewer** — paginated table with filters (actor / action / date / result) and a chain verifier that walks the SHA-256 chain and flags tampering.
- **End-user authentication** (`auth` schema) — email/password + Microsoft OAuth 2.0 / OIDC, JWT issuance signed with `PGRST_JWT_SECRET` (PostgREST accepts the same tokens), refresh-token rotation, identity linking across providers.
- **Auth providers page** — toggle providers on/off, configure Microsoft client ID/secret/tenant, view derived redirect URI + authority URL with copy buttons.
- **Email-provider policy** — minimum password length, password requirements (lowercase/uppercase/digits/symbols), HaveIBeenPwned k-anonymity leak check enforced at signup. Toggles persisted for upcoming features (secure email change, OTP) marked as "not enforced".
- **End users page** — list/disable/enable/delete/reset password for `auth.users` accounts; revokes active sessions on disable + password reset.
- **Realtime** — per-table pg_notify trigger toggled from `/admin/realtime`, SSE endpoint at `/realtime?schema=X&table=Y` (JWT-protected) with heartbeats and clean teardown.
- **Edge functions** — `_dashboard.functions` table, in-process JavaScript executor with timeout and audited invocations, function detail page with Overview / Code / Invocations / Logs tabs, CodeMirror JS editor with Ctrl/Cmd+S to save, public HTTP endpoint at `/functions/v1/<name>`. Capabilities: `req` (Web Request), `ctx.env`, `ctx.db.query`, `fetch`.
- **Encrypted environment variables** — global env vars at `/admin/functions/env`, AES-256-GCM stored in `auth.providers`-style ciphertext column, UI shows first-3-chars masked preview, edit modal never displays current value, ciphertext masked in the tables browser.
- **Cron jobs** — node-cron scheduler initialised via `instrumentation.ts`, per-job schedule + function binding, status / last-run / last-error tracked per job. Job invocations carry an `X-Cron-Trigger` header.

### Database

- Migrations 0001 → 0011 (users + audit, bucket policies, auth schema, auth settings, realtime, function env, function env encryption, cron jobs). The migration runner is unchanged; apply each in order on first upgrade.
- `dashboard_admin` granted `USAGE/CREATE` on `public` plus full table/sequence/function access with default privileges; `BYPASSRLS` so the operator console sees every row.

### Security

- Encryption at rest for global function env vars (AES-256-GCM, key from `FUNCTION_ENV_KEY`).
- Sensitive columns (`_dashboard.function_env.value*`, `_dashboard.users.password_hash`, `auth.users.encrypted_password`, `auth.sessions.refresh_token_hash`) are masked in the tables browser.
- Audit log records every state-change action (login, user CRUD, SQL run, storage policy / object change, function invoke / save, cron save, realtime toggle, etc.) with the hash chain extending across new actions.
- `audit_log.actor_id` removed from the hashed body — was unstable due to `ON DELETE SET NULL`; the immutable `actor` (email) is hashed instead.

### Breaking

- `_dashboard.admins` renamed to `_dashboard.users` with a new `role` column; existing rows are mapped during the 0001 migration (`admin` preserved, `guest` mapped to `read_only`). Hard-coded `guest` role removed.
- The dashboard's bundled Caddy is unchanged, but the project supports being fronted by an external reverse proxy (see `docs/DEPLOY.md` → Part 3 Option B) — in that mode the Caddyfile is patched locally to serve plain HTTP only.

## [0.1.0] - 2026-05-19

First milestone. Auth + reverse proxy + sample API working end-to-end. No dashboard features yet.

### Added
- Docker Compose orchestration for Postgres 16, PostgREST, MinIO, Caddy, and the dashboard.
- Postgres init scripts: `pgcrypto`, four roles (`anon`, `authenticated`, `service_role`, `dashboard_admin` + `authenticator` for PostgREST), private `_dashboard` schema, audit log table, sample `todos` table with RLS (anon SELECT, authenticated INSERT).
- Caddy reverse proxy with TLS — `tls internal` for local `*.localhost` dev; ACME / Let's Encrypt in prod.
- Next.js 15 admin dashboard with `/login`, an authenticated landing page, iron-session-encrypted cookies, Argon2id password hashing via `@node-rs/argon2`, and audit logging of login / logout.
- Interactive admin bootstrap CLI: `npm run create-admin` (no plaintext password ever touches `.env`).
- Container `HEALTHCHECK` on the dashboard; `scripts/deploy.sh` uses `up -d --no-deps --wait dashboard` so Postgres / MinIO / Caddy are untouched on deploy.
- GitHub Actions workflow that builds the dashboard image and publishes it to GHCR with `:latest` + `:<short-sha>` on main and `:X.Y.Z` + `:X.Y` on version tags.
- `SECURITY.md` and AGPL-3.0 LICENSE.

### Security
- Hard role separation: `dashboard_admin` is **not** granted to `authenticator`, so the dashboard's broad-privilege DB role is unreachable through PostgREST.
- Session cookies are encrypted with `SESSION_SECRET` (≥32 chars enforced at module load).
- Server actions on `/login` enforce same-origin posts (Next.js built-in).

[Unreleased]: https://github.com/OneCodeApS/Onebase/compare/v2.0.2...HEAD
[2.0.2]: https://github.com/OneCodeApS/Onebase/releases/tag/v2.0.2
[1.3.5]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.3.5
[1.3.2]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.3.2
[1.3.1]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.3.1
[1.3.0]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.3.0
[1.2.0]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.2.0
[1.1.0]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.1.0
[1.0.0]: https://github.com/OneCodeApS/Onebase/releases/tag/v1.0.0
[0.1.0]: https://github.com/OneCodeApS/Onebase/releases/tag/v0.1.0
