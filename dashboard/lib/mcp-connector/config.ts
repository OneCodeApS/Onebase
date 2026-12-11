import { getSetting } from "@/lib/settings";
import { isProviderEnabled } from "@/lib/auth-settings";
import { authRedirectBase } from "@/lib/auth-oauth-microsoft";
import { parseConnectorConfig, type ConnectorConfig } from "./pure";

// Called on every request to the connector routes, including on installations
// where the feature is off or migration 0036 is not applied: never throws.
type Cached = { at: number; value: ConnectorConfig | null };
const CACHE_TTL_MS = 5_000;
const g = globalThis as unknown as { __mcpConnectorConfig?: Cached };

export async function getConnectorConfig(): Promise<ConnectorConfig | null> {
  const now = Date.now();
  if (g.__mcpConnectorConfig && now - g.__mcpConnectorConfig.at < CACHE_TTL_MS) {
    return g.__mcpConnectorConfig.value;
  }
  let value: ConnectorConfig | null = null;
  try {
    value = parseConnectorConfig(await getSetting("mcp_connector"));
    if (value && (!authRedirectBase() || !(await isProviderEnabled("microsoft")))) value = null;
  } catch {
    value = null;
  }
  g.__mcpConnectorConfig = { at: now, value };
  return value;
}

export function connectorUrls(): { base: string; resource: string; issuer: string; resourceMetadata: string } {
  const base = authRedirectBase();
  const resource = `${base}/mcp/v1/user`;
  return {
    base,
    resource,
    issuer: `${base}/auth/v1/oauth`,
    resourceMetadata: `${resource}/.well-known/oauth-protected-resource`,
  };
}

export function protectedResourceMetadata(): Record<string, unknown> {
  const u = connectorUrls();
  return { resource: u.resource, authorization_servers: [u.issuer], bearer_methods_supported: ["header"] };
}

export function authorizationServerMetadata(): Record<string, unknown> {
  const { issuer } = connectorUrls();
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
  };
}

export function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}
