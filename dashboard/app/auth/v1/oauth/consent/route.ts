import { NextResponse, type NextRequest } from "next/server";
import { getConnectorConfig, notFound } from "@/lib/mcp-connector/config";
import { denyConnection, getPendingForConsent, issueCode } from "@/lib/mcp-connector/connections";
import { consentPage, errorPage } from "@/lib/mcp-connector/pages";
import { checkRateLimit } from "@/lib/rate-limit";

// The consent step of a connector login. Authorize set the mcp_consent cookie
// (the browser token) and the Microsoft callback bound the user; only that
// cookie (SameSite=Lax, so a cross-site form post arrives without it) lets a
// decision through. Redirects go only to the redirect_uri stored on the row.

const COOKIE = "mcp_consent";
const INVALID = "This sign-in link has expired or was already used. Start again from Claude.";

export async function GET(req: NextRequest): Promise<Response> {
  const cfg = await getConnectorConfig();
  if (!cfg) return notFound();
  const c = req.nextUrl.searchParams.get("c") ?? "";
  const token = req.cookies.get(COOKIE)?.value;
  const pending = token ? await getPendingForConsent(c, token) : null;
  if (!pending) return errorPage(INVALID, 400);
  return consentPage(cfg, { connectionId: c, email: pending.email });
}

export async function POST(req: NextRequest): Promise<Response> {
  const cfg = await getConnectorConfig();
  if (!cfg) return notFound();

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const rl = await checkRateLimit("mcp_oauth", ip ?? "unknown");
  if (!rl.ok) {
    const res = errorPage("Too many attempts. Wait a minute and try again.", 429);
    res.headers.set("Retry-After", String(rl.retryAfter));
    return res;
  }

  const p = new URLSearchParams(await req.text());
  const c = p.get("c") ?? "";
  const decision = p.get("decision");
  const token = req.cookies.get(COOKIE)?.value;

  let back: { redirectUri: string; clientState: string | null } | null = null;
  let params: Record<string, string> = {};
  if (token && decision === "allow") {
    const issued = await issueCode(c, token);
    if (issued) {
      back = issued;
      params = { code: issued.code };
    }
  } else if (token && decision === "deny") {
    back = await denyConnection(c, token);
    params = { error: "access_denied", error_description: "The user denied access." };
  }
  if (!back) return errorPage(INVALID, 400);

  const url = new URL(back.redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (back.clientState !== null) url.searchParams.set("state", back.clientState);
  const res = NextResponse.redirect(url, 303);
  res.cookies.delete({
    name: COOKIE,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/auth/v1",
  });
  return res;
}

// Exported for every other method too: left to Next, OPTIONS/PUT/DELETE would
// answer 204/405 and reveal the route while the feature is off.
async function other(): Promise<Response> {
  if (!(await getConnectorConfig())) return notFound();
  return Response.json(
    { error: "invalid_request", error_description: "Use GET or POST." },
    { status: 405, headers: { Allow: "GET, POST" } },
  );
}
export { other as PUT, other as PATCH, other as DELETE, other as OPTIONS };
