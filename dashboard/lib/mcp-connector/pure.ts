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
