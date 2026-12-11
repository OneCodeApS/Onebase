-- 0036_mcp_connector.sql
-- Storage for the opt-in end-user MCP connector (Claude connects to a tenant's
-- data as the signed-in end user, via OAuth through the Microsoft provider).
--
-- WHY: the connector needs somewhere to keep the OAuth handshake and the
-- resulting grant. auth.mcp_connections holds one row per connection, from the
-- pending authorization through to the issued tokens; codes and tokens are
-- stored only as SHA-256 hex. _dashboard.functions.mcp carries the per-function
-- opt-in for exposing an edge function as a connector tool. The two rate-limit
-- areas cap /mcp/v1/user per connection and the OAuth endpoints per IP (high,
-- because every user's token request arrives from Anthropic's shared addresses).
--
-- ip is text, not inet as in auth.sessions: the value comes from a forwarded
-- header and must never make the insert fail.
--
-- Two readers run whether the connector is enabled or not: the operator tool
-- get_function reads the mcp column, and the daily retention sweep deletes old
-- rows from auth.mcp_connections. Both tolerate the objects being absent.
-- Nothing else reads them unless the connector is enabled, so existing
-- installations behave exactly as before. Idempotent. Mirrored into
-- postgres/init/06_auth.sql, 10_functions.sql and 13_rate_limits.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS auth.mcp_connections (
	id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	client_id           text NOT NULL,
	redirect_uri        text NOT NULL,
	resource            text,
	code_challenge      text NOT NULL,
	client_state        text,
	user_id             uuid REFERENCES auth.users(id) ON DELETE CASCADE,
	consent_token_hash  text,
	code_hash           text UNIQUE,
	code_expires_at     timestamptz,
	code_used_at        timestamptz,
	access_token_hash   text UNIQUE,
	access_expires_at   timestamptz,
	refresh_token_hash  text UNIQUE,
	refresh_expires_at  timestamptz,
	created_at          timestamptz NOT NULL DEFAULT now(),
	last_used_at        timestamptz,
	revoked_at          timestamptz,
	user_agent          text,
	ip                  text
);
CREATE INDEX IF NOT EXISTS mcp_connections_user_id_idx ON auth.mcp_connections (user_id);
GRANT ALL ON auth.mcp_connections TO dashboard_admin;

ALTER TABLE _dashboard.functions ADD COLUMN IF NOT EXISTS mcp jsonb;

INSERT INTO _dashboard.rate_limits (area, max_attempts, window_seconds) VALUES
	('mcp_user',  120, 60),
	('mcp_oauth', 300, 60)
ON CONFLICT (area) DO NOTHING;

COMMIT;
