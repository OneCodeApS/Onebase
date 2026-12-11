import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { microsoftAuthorizeUrl } from "@/lib/auth-oauth-microsoft";
import { connectorUrls, getConnectorConfig, notFound } from "@/lib/mcp-connector/config";
import { createPendingConnection } from "@/lib/mcp-connector/connections";
import { errorPage } from "@/lib/mcp-connector/pages";
import { encodeConnectorState } from "@/lib/mcp-connector/pure";
import { checkRateLimit } from "@/lib/rate-limit";

// OAuth authorization endpoint for the end-user MCP connector. The browser
// comes here from Claude and goes on to Microsoft; the Microsoft callback
// recognises the `<nonce>.mcp.<connection id>` state and leads to consent.
// Nothing redirects back to the client until client_id and redirect_uri have
// both matched the configuration exactly: before that, an error page only.

export async function GET(req: NextRequest): Promise<Response> {
  const cfg = await getConnectorConfig();
  if (!cfg) return notFound();

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const rl = await checkRateLimit("mcp_oauth", ip ?? "unknown");
  if (!rl.ok) {
    const res = errorPage("Too many attempts. Wait a minute and try again.", 429);
    res.headers.set("Retry-After", String(rl.retryAfter));
    return res;
  }

  const p = req.nextUrl.searchParams;
  if (p.get("client_id") !== cfg.clientId) {
    return errorPage("This application is not allowed to connect.", 400);
  }
  const redirectUri = p.get("redirect_uri") ?? "";
  if (!cfg.redirectUris.includes(redirectUri)) {
    return errorPage("This application's return address is not allowed.", 400);
  }

  // The redirect URI is trusted from here on, so errors go back to the client (RFC 6749 §4.1.2.1).
  // This endpoint needs no login and keeps a row for up to a day, so what it stores is bounded;
  // an over-long state is not echoed either.
  const rawState = p.get("state");
  const clientState = rawState !== null && rawState.length > 2000 ? null : rawState;
  const fail = (error: string, description: string) => {
    const url = new URL(redirectUri);
    url.searchParams.set("error", error);
    url.searchParams.set("error_description", description);
    if (clientState !== null) url.searchParams.set("state", clientState);
    return NextResponse.redirect(url, 302);
  };
  if (clientState !== rawState) {
    return fail("invalid_request", "state must be at most 2000 characters.");
  }
  if (p.get("response_type") !== "code") {
    return fail("unsupported_response_type", "Only response_type=code is supported.");
  }
  const codeChallenge = p.get("code_challenge");
  if (!codeChallenge || p.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  // An S256 challenge is always 43 base64url characters.
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
    return fail("invalid_request", "code_challenge must be 43 base64url characters.");
  }
  // RFC 8707: tokens are only ever for this connector's MCP endpoint.
  const { resource } = connectorUrls();
  if (!p.getAll("resource").every((r) => r === resource)) {
    return fail("invalid_target", "The resource is not this server's MCP endpoint.");
  }

  const pending = await createPendingConnection({
    clientId: cfg.clientId,
    redirectUri,
    resource: p.get("resource"),
    codeChallenge,
    clientState,
    userAgent: req.headers.get("user-agent")?.slice(0, 500) ?? null,
    ip,
  });
  if (!pending) return notFound();

  const nonce = crypto.randomBytes(16).toString("hex");
  const res = NextResponse.redirect(await microsoftAuthorizeUrl(encodeConnectorState(nonce, pending.id)), 302);
  // The same cookie /auth/v1/microsoft/start sets, so the callback checks the round trip the same way.
  res.cookies.set("auth_ms_nonce", nonce, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 600,
    path: "/auth/v1/microsoft",
  });
  // The browser token never appears in a URL, so only this browser can finish the
  // flow. /auth/v1 so that both the Microsoft callback and the consent route get it.
  res.cookies.set("mcp_consent", pending.browserToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 600,
    path: "/auth/v1",
  });
  return res;
}

// Exported for every other method too: left to Next, OPTIONS/PUT/DELETE would
// answer 204/405 and reveal the route while the feature is off.
async function notGet(): Promise<Response> {
  if (!(await getConnectorConfig())) return notFound();
  return Response.json(
    { error: "invalid_request", error_description: "Use GET." },
    { status: 405, headers: { Allow: "GET" } },
  );
}
export { notGet as POST, notGet as PUT, notGet as PATCH, notGet as DELETE, notGet as OPTIONS };
