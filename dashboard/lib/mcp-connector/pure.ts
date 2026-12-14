// Pure helpers for the end-user MCP connector. Imports nothing but node:crypto
// and uses only erasable TypeScript, so the unit test can load it with plain Node.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type ConnectorConfig = {
  clientId: string;
  redirectUris: string[];
  allowedTenantIds: string[];
  appName: string;
  instructions: string;
  consent: { title: string; body: string; allowLabel: string; denyLabel: string };
};

export const TOKEN_PREFIX = {
  access: "ob_mcpa_",
  refresh: "ob_mcpr_",
  code: "ob_mcpc_",
  consent: "ob_mcps_",
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

const str = (v: unknown, fallback: string): string =>
  typeof v === "string" && v.trim() !== "" ? v : fallback;

const strList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x !== "")
    ? (v as string[])
    : null;

// The settings row is operator-written JSON: anything not fully trusted means off.
export function parseConnectorConfig(raw: unknown): ConnectorConfig | null {
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (r.enabled !== true) return null;
    if (typeof r.client_id !== "string" || r.client_id === "") return null;
    const redirectUris = strList(r.redirect_uris);
    const allowedTenantIds = strList(r.allowed_tenant_ids);
    if (!redirectUris || !allowedTenantIds) return null;
    const c =
      r.consent && typeof r.consent === "object" && !Array.isArray(r.consent)
        ? (r.consent as Record<string, unknown>)
        : {};
    return {
      clientId: r.client_id,
      redirectUris,
      allowedTenantIds,
      appName: str(r.app_name, "Onebase"),
      instructions: str(r.instructions, ""),
      consent: {
        title: str(c.title, "Connect Claude to {app}"),
        body: str(
          c.body,
          "Claude will be able to act in {app} as {email}, with the rights this account already has.",
        ),
        allowLabel: str(c.allow_label, "Allow"),
        denyLabel: str(c.deny_label, "Deny"),
      },
    };
  } catch {
    return null;
  }
}

export function newToken(kind: keyof typeof TOKEN_PREFIX): string {
  return TOKEN_PREFIX[kind] + randomBytes(32).toString("hex");
}

export function hashToken(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (typeof verifier !== "string" || typeof challenge !== "string") return false;
  if (!VERIFIER_RE.test(verifier)) return false;
  const a = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function encodeConnectorState(nonce: string, connectionId: string): string {
  return `${nonce}.mcp.${connectionId}`;
}

export function parseConnectorState(state: string): { nonce: string; connectionId: string } | null {
  if (typeof state !== "string") return null;
  const parts = state.split(".");
  if (parts.length !== 3 || parts[0] === "" || parts[1] !== "mcp" || !UUID_RE.test(parts[2])) {
    return null;
  }
  return { nonce: parts[0], connectionId: parts[2] };
}

export function tenantAllowed(tid: string | undefined, allowed: string[]): boolean {
  if (!tid) return false;
  const t = tid.toLowerCase();
  return allowed.some((a) => a.toLowerCase() === t);
}

export function isMissingSchemaObject(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "42703";
}

export function truncateResult(text: string, max = 50_000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[truncated at ${max} of ${text.length} characters]`;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fillTemplate(s: string, vars: { app: string; email: string }): string {
  // Single pass so a value containing "{email}" is not expanded again.
  return s.replace(/\{(app|email)\}/g, (_, k: "app" | "email") => vars[k]);
}

// --- The dashboard's settings page (Authentication → MCP connector) ---
// The page and its action only fetch and render; what decides something is here.

export type ConnectorForm = {
  enabled: boolean;
  clientId: string;
  tenantIds: string; // text area, one per line
  redirectUris: string; // text area, one per line
  appName: string;
  instructions: string;
  consentTitle: string;
  consentBody: string;
  consentAllow: string;
  consentDeny: string;
};

export const CONNECTOR_FORM_DEFAULTS: ConnectorForm = {
  enabled: false,
  clientId: "claude-connector",
  tenantIds: "",
  redirectUris: "https://claude.ai/api/mcp/auth_callback\nhttps://claude.com/api/mcp/auth_callback",
  appName: "",
  instructions: "",
  consentTitle: "",
  consentBody: "",
  consentAllow: "",
  consentDeny: "",
};

export function isTenantId(s: string): boolean {
  return UUID_RE.test(s);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const lines = (s: string): string[] => [
  ...new Set(
    s
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

// Shows a stored row as it is, including one written by SQL with the wrong
// types: never throws. A field of the wrong type shows empty, not its default,
// so the form never pretends something is saved that is not.
export function connectorFormFromRow(raw: unknown): ConnectorForm {
  if (!isPlainObject(raw)) return { ...CONNECTOR_FORM_DEFAULTS };
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  const list = (v: unknown): string =>
    Array.isArray(v) ? v.filter((x) => typeof x === "string").join("\n") : "";
  const c = isPlainObject(raw.consent) ? raw.consent : {};
  return {
    enabled: raw.enabled === true,
    clientId: text(raw.client_id),
    tenantIds: list(raw.allowed_tenant_ids),
    redirectUris: list(raw.redirect_uris),
    appName: text(raw.app_name),
    instructions: text(raw.instructions),
    consentTitle: text(c.title),
    consentBody: text(c.body),
    consentAllow: text(c.allow_label),
    consentDeny: text(c.deny_label),
  };
}

// The authorize endpoint compares a redirect URI character for character, so
// only text a client could send exactly is accepted: plain printable ASCII,
// lower-case https://, no user name, password or fragment. `new URL` alone would
// "repair" a space or a missing slash and let a value through that never matches.
function isPlainHttpsAddress(u: string): boolean {
  if (!/^https:\/\/[!-~]+$/.test(u)) return false;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

// Everything is checked when switching on. Switching off always saves, whatever
// the fields hold: an off switch must never be refused, and a half-filled
// configuration can be kept while the connector is off.
export function buildConnectorRow(
  form: ConnectorForm,
): { row: Record<string, unknown> } | { error: string } {
  const tenants = lines(form.tenantIds);
  const redirects = lines(form.redirectUris);
  const clientId = form.clientId.trim();
  if (form.enabled) {
    for (const t of tenants) {
      if (!isTenantId(t)) {
        return {
          error: `Allowed tenant IDs: "${t}" is not a tenant ID. Use the GUID shown as "Tenant ID" in the Microsoft Entra admin center.`,
        };
      }
    }
    for (const u of redirects) {
      if (!isPlainHttpsAddress(u)) {
        return {
          error: `Redirect URIs: "${u}" is not a plain https:// address. One address per line, without spaces.`,
        };
      }
    }
    if (!clientId) return { error: "Client ID is required to enable the connector." };
    if (tenants.length === 0) return { error: "Add at least one allowed tenant ID to enable the connector." };
    if (redirects.length === 0) return { error: "Add at least one redirect URI to enable the connector." };
  }
  const row = {
    enabled: form.enabled,
    client_id: clientId,
    redirect_uris: redirects,
    allowed_tenant_ids: tenants,
    app_name: form.appName.trim(),
    instructions: form.instructions.trim(),
    consent: {
      title: form.consentTitle.trim(),
      body: form.consentBody.trim(),
      allow_label: form.consentAllow.trim(),
      deny_label: form.consentDeny.trim(),
    },
  };
  // The connector's own parser has the last word: never save a row it reads as off.
  if (form.enabled && !parseConnectorConfig(row)) return { error: "The configuration is not valid." };
  return { row };
}

// What the admin reads next to the Save button. `reason` is connectorStatusReason
// for the row just stored. "Within a few seconds": each dashboard replica keeps
// the connector's configuration for up to 5 seconds.
export function connectorSaveMessage(enabled: boolean, reason: string | null): string {
  if (!enabled) return "Saved. The connector will be off within a few seconds.";
  return reason === null
    ? "Saved. The connector will be on within a few seconds."
    : `Saved, but the connector is still off: ${reason}`;
}

// Why the connector is off: the first reason that applies, in the order an admin
// would fix them. null when it is on.
export function connectorStatusReason(i: {
  migrated: boolean;
  row: unknown;
  providerEnabled: boolean;
  baseUrl: string;
}): string | null {
  if (!i.migrated) return "Migration 0036 is not applied.";
  if (!isPlainObject(i.row) || i.row.enabled !== true) return "The connector is not enabled.";
  if (!parseConnectorConfig(i.row)) {
    return "The stored configuration is incomplete. Save the form below to see which field is missing.";
  }
  if (!i.providerEnabled) return "The Microsoft provider is disabled. Enable it under Auth providers.";
  if (!i.baseUrl) return "The public API URL is not set (API_PUBLIC_URL).";
  return null;
}
