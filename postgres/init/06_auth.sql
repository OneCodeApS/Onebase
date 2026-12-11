-- Application end-user authentication. Strictly separate from _dashboard
-- which is for OneCode operators.
--
-- - auth.users        — one row per end user, regardless of provider
-- - auth.identities   — links a user to one or more providers (email, microsoft, …)
-- - auth.sessions     — refresh-token bearer records, one row per active session

CREATE SCHEMA IF NOT EXISTS auth;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO dashboard_admin;

CREATE TABLE auth.users (
	id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	email               text UNIQUE NOT NULL,
	-- NULL when the user signed up via SSO only and never set a password.
	encrypted_password  text,
	email_verified_at   timestamptz,
	created_at          timestamptz NOT NULL DEFAULT now(),
	updated_at          timestamptz NOT NULL DEFAULT now(),
	last_sign_in_at     timestamptz,
	disabled_at         timestamptz,
	raw_user_metadata   jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX users_email_idx ON auth.users (lower(email));

CREATE TABLE auth.identities (
	id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
	-- 'email', 'microsoft', 'google', etc.
	provider            text NOT NULL,
	-- Provider's own user identifier — Microsoft oid, etc.
	provider_user_id    text NOT NULL,
	-- Last-seen provider profile, for display name etc.
	identity_data       jsonb NOT NULL DEFAULT '{}'::jsonb,
	created_at          timestamptz NOT NULL DEFAULT now(),
	updated_at          timestamptz NOT NULL DEFAULT now(),
	UNIQUE (provider, provider_user_id)
);

CREATE INDEX identities_user_id_idx ON auth.identities (user_id);

CREATE TABLE auth.sessions (
	id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
	-- Refresh tokens are stored hashed; the plaintext is only returned to the
	-- client at issue time.
	refresh_token_hash  text UNIQUE NOT NULL,
	created_at          timestamptz NOT NULL DEFAULT now(),
	expires_at          timestamptz NOT NULL,
	revoked_at          timestamptz,
	user_agent          text,
	ip                  inet
);

CREATE INDEX sessions_user_id_idx ON auth.sessions (user_id);

-- End-user MCP connector grants (migration 0036). Codes and tokens are stored
-- as sha256 hex only; ip is text because it comes from a forwarded header.
CREATE TABLE auth.mcp_connections (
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

CREATE INDEX mcp_connections_user_id_idx ON auth.mcp_connections (user_id);

CREATE TABLE auth.magic_link_tokens (
	id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
	-- sha256 hex of the raw token; the plaintext only exists in the emailed link.
	token_hash   text UNIQUE NOT NULL,
	-- Validated against the CORS origin allowlist + pinned at request time.
	redirect_to  text NOT NULL,
	created_at   timestamptz NOT NULL DEFAULT now(),
	expires_at   timestamptz NOT NULL,
	consumed_at  timestamptz,
	request_ip   inet,
	-- Invitation tokens (migration 0035): a sign-in does not consume the token
	-- while the user has no password; setting one does. false = single-use.
	reusable_until_password boolean NOT NULL DEFAULT false
);

-- (user_id, created_at) backs the per-user rate-limit count;
-- (expires_at) backs the opportunistic cleanup delete.
CREATE INDEX magic_link_tokens_user_created_idx ON auth.magic_link_tokens (user_id, created_at);
CREATE INDEX magic_link_tokens_expires_idx ON auth.magic_link_tokens (expires_at);

-- Global auth flags. Single-row table; the id = 1 CHECK keeps it that way.
-- (Mirrors postgres/migrations/0004_auth_settings.sql for fresh installs.)
CREATE TABLE auth.settings (
	id              smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
	allow_signups   boolean NOT NULL DEFAULT true,
	confirm_email   boolean NOT NULL DEFAULT false,
	updated_at      timestamptz NOT NULL DEFAULT now(),
	updated_by      uuid REFERENCES _dashboard.users(id) ON DELETE SET NULL
);

INSERT INTO auth.settings (id) VALUES (1);

-- One row per identity provider (email, microsoft, …). config is jsonb so
-- each provider can carry whatever fields it needs.
CREATE TABLE auth.providers (
	name        text PRIMARY KEY,
	enabled     boolean NOT NULL DEFAULT false,
	config      jsonb NOT NULL DEFAULT '{}'::jsonb,
	updated_at  timestamptz NOT NULL DEFAULT now(),
	updated_by  uuid REFERENCES _dashboard.users(id) ON DELETE SET NULL
);

-- Email/password is enabled by default so the existing flow keeps working.
INSERT INTO auth.providers (name, enabled, config) VALUES ('email', true, '{}'::jsonb);
-- Microsoft is disabled by default — admin must enter client_id/secret first.
INSERT INTO auth.providers (name, enabled, config) VALUES ('microsoft', false, '{}'::jsonb);
-- Magic link is disabled by default — admin must configure SMTP first.
INSERT INTO auth.providers (name, enabled, config) VALUES ('magiclink', false, '{}'::jsonb);

GRANT ALL ON ALL TABLES    IN SCHEMA auth TO dashboard_admin;
GRANT ALL ON ALL SEQUENCES IN SCHEMA auth TO dashboard_admin;
