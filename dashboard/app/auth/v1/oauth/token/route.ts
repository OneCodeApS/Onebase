import { connectorUrls, getConnectorConfig, notFound } from "@/lib/mcp-connector/config";
import { exchangeCode, rotateTokens } from "@/lib/mcp-connector/connections";
import { checkRateLimit } from "@/lib/rate-limit";

// OAuth token endpoint for the end-user MCP connector. Called by Claude's
// servers, not a browser, so no CORS. Every response carries no-store: a cached
// token response would hand one user's grant to the next caller.

const oauthError = (error: string, description: string, status = 400) =>
  Response.json({ error, error_description: description }, { status });

function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  return res;
}

async function handle(req: Request): Promise<Response> {
  const cfg = await getConnectorConfig();
  if (!cfg) return notFound();

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const rl = await checkRateLimit("mcp_oauth", ip ?? "unknown");
  if (!rl.ok) {
    return Response.json(
      { error: "too_many_requests" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  const type = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") {
    return oauthError("invalid_request", "The body must be application/x-www-form-urlencoded.");
  }
  const p = new URLSearchParams(await req.text());

  if (p.get("client_id") !== cfg.clientId) {
    return oauthError("invalid_client", "Unknown client.", 401);
  }
  // RFC 8707: tokens are only ever for this connector's MCP endpoint.
  if (!p.getAll("resource").every((r) => r === connectorUrls().resource)) {
    return oauthError("invalid_target", "The resource is not this server's MCP endpoint.");
  }

  const grantType = p.get("grant_type");
  let tokens;
  if (grantType === "authorization_code") {
    const code = p.get("code");
    const redirectUri = p.get("redirect_uri");
    const codeVerifier = p.get("code_verifier");
    if (!code || !redirectUri || !codeVerifier) {
      return oauthError("invalid_request", "code, redirect_uri and code_verifier are required.");
    }
    tokens = await exchangeCode({ code, clientId: cfg.clientId, redirectUri, codeVerifier });
    if (!tokens) return oauthError("invalid_grant", "The authorization code is invalid, expired or already used.");
  } else if (grantType === "refresh_token") {
    const refreshToken = p.get("refresh_token");
    if (!refreshToken) return oauthError("invalid_request", "refresh_token is required.");
    tokens = await rotateTokens(refreshToken, cfg.clientId);
    if (!tokens) return oauthError("invalid_grant", "The refresh token is invalid, expired or revoked.");
  } else if (!grantType) {
    return oauthError("invalid_request", "grant_type is required.");
  } else {
    return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }

  return Response.json({
    access_token: tokens.accessToken,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
  });
}

export async function POST(req: Request) {
  return noStore(await handle(req));
}

// Exported for every other method too: left to Next, OPTIONS/PUT/DELETE would
// answer 204/405 and reveal the route while the feature is off.
async function notPost(): Promise<Response> {
  if (!(await getConnectorConfig())) return noStore(notFound());
  return noStore(
    Response.json(
      { error: "invalid_request", error_description: "Use POST." },
      { status: 405, headers: { Allow: "POST" } },
    ),
  );
}
export { notPost as GET, notPost as PUT, notPost as PATCH, notPost as DELETE, notPost as OPTIONS };
