import { NextResponse, type NextRequest } from "next/server";
import { signAccessToken } from "@/lib/auth-jwt";
import {
  exchangeMicrosoftCode,
  profileFromIdToken,
} from "@/lib/auth-oauth-microsoft";
import {
  createSession,
  createUser,
  findUserByEmail,
  findUserByIdentity,
  touchLastSignIn,
  upsertIdentity,
  type AuthUser,
} from "@/lib/auth-users";
import { isProviderEnabled } from "@/lib/auth-settings";
import { corsPreflight, validateRedirectTarget, withCors } from "@/lib/cors";
import { connectorUrls, getConnectorConfig } from "@/lib/mcp-connector/config";
import { bindUser, pendingMatchesBrowser } from "@/lib/mcp-connector/connections";
import { resolveConnectorLogin } from "@/lib/mcp-connector/login";
import { errorPage } from "@/lib/mcp-connector/pages";
import { parseConnectorState } from "@/lib/mcp-connector/pure";

const METHODS = ["GET"] as const;

// Handles the redirect back from Microsoft. Validates state against the cookie
// we set in `/start`, exchanges the code for tokens, then either:
//   - finds an existing local user by Microsoft `oid`, OR
//   - finds an existing local user by email and links the Microsoft identity, OR
//   - creates a new local user with the Microsoft email.
// On success, redirects to the original return_to URL with tokens in the
// query string — apps should immediately read those, store them, and replace
// the URL (e.g. via history.replaceState) so tokens don't linger in the bar.
async function handler(req: NextRequest) {
  if (!(await isProviderEnabled("microsoft"))) {
    return NextResponse.json(
      { error: "microsoft_provider_disabled" },
      { status: 403 },
    );
  }
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const errParam = req.nextUrl.searchParams.get("error");

  // End-user MCP connector login: a `<nonce>.mcp.<connection id>` state from
  // /auth/v1/oauth/authorize, taken only while the connector is on. Any other
  // state, or the connector off, falls through to the code below untouched.
  const connectorState = parseConnectorState(state);
  const connector = connectorState ? await getConnectorConfig() : null;
  if (connectorState && connector) {
    if (errParam || !code || connectorState.nonce !== req.cookies.get("auth_ms_nonce")?.value) {
      return errorPage("The Microsoft sign-in did not complete. Start again from Claude.", 400);
    }
    // The nonce travels in the URL with the connection id; the browser token (set by
    // authorize, never in a URL) proves this is the browser that started the flow.
    // Checked before the code exchange, so a stranger's browser links no identity.
    const expired = () => errorPage("This sign-in link has expired. Start again from Claude.", 400);
    const browserToken = req.cookies.get("mcp_consent")?.value;
    if (!browserToken || !(await pendingMatchesBrowser(connectorState.connectionId, browserToken))) {
      return expired();
    }
    const login = await resolveConnectorLogin(code, connector.allowedTenantIds);
    if (!login.ok) {
      // One message for all three refusals: which one applied is not the visitor's business.
      const refused = ["tenant_not_allowed", "user_not_found", "account_disabled"].includes(login.error);
      return refused
        ? errorPage("This account cannot connect. Ask your administrator if you think it should.", 403)
        : errorPage("Signing in with Microsoft failed. Start again from Claude.", 502);
    }
    if (!(await bindUser(connectorState.connectionId, login.user.id, browserToken))) {
      return expired();
    }
    const consentUrl = new URL(`${connectorUrls().base}/auth/v1/oauth/consent`);
    consentUrl.searchParams.set("c", connectorState.connectionId);
    const res = NextResponse.redirect(consentUrl);
    res.cookies.delete({ name: "auth_ms_nonce", path: "/auth/v1/microsoft" });
    return res;
  }

  if (errParam) {
    return NextResponse.json(
      { error: "provider_error", detail: errParam },
      { status: 400 },
    );
  }
  if (!code) {
    return NextResponse.json({ error: "missing_code" }, { status: 400 });
  }

  const [stateNonce, encodedReturnTo] = state.split(".");
  const cookieNonce = req.cookies.get("auth_ms_nonce")?.value;

  // Decode + validate return_to up front — before minting any tokens — so a
  // tampered or unallowlisted return_to can't lure a victim through /start and
  // collect their freshly-issued tokens from the redirect fragment. Mirrors the
  // magic-link verify path. An empty return_to falls back to a JSON token
  // response below.
  const returnTo = encodedReturnTo
    ? Buffer.from(encodedReturnTo, "base64url").toString("utf8")
    : "";
  const validatedReturnTo = returnTo ? await validateRedirectTarget(returnTo) : "";

  if (!stateNonce || !cookieNonce || stateNonce !== cookieNonce) {
    // A missing/stale nonce cookie is usually user-recoverable (login finished
    // in another browser, Back after success, >10 min), so hand control back to
    // the app to offer a retry. No tokens are issued and the target is allowlisted.
    if (validatedReturnTo) {
      const url = new URL(validatedReturnTo);
      url.hash = "error=invalid_state";
      return NextResponse.redirect(url);
    }
    return NextResponse.json({ error: "invalid_state" }, { status: 400 });
  }

  if (returnTo && !validatedReturnTo) {
    return NextResponse.json({ error: "invalid_redirect" }, { status: 400 });
  }

  let tokens;
  try {
    tokens = await exchangeMicrosoftCode(code);
  } catch (e) {
    return NextResponse.json(
      { error: "token_exchange_failed", detail: (e as Error).message },
      { status: 502 },
    );
  }

  let profile;
  try {
    profile = profileFromIdToken(tokens.id_token);
  } catch (e) {
    return NextResponse.json(
      { error: "bad_id_token", detail: (e as Error).message },
      { status: 502 },
    );
  }

  // Resolve user: by existing identity → by email → create new.
  let user: AuthUser | null = await findUserByIdentity("microsoft", profile.oid);
  if (!user) {
    user = await findUserByEmail(profile.email);
    if (!user) {
      user = await createUser({
        email: profile.email,
        encrypted_password: null,
        metadata: { full_name: profile.name ?? null },
      });
    }
  }

  if (user.disabled_at) {
    return NextResponse.json({ error: "account_disabled" }, { status: 403 });
  }

  await upsertIdentity({
    user_id: user.id,
    provider: "microsoft",
    provider_user_id: profile.oid,
    identity_data: {
      email: profile.email,
      name: profile.name,
    },
  });

  const ua = req.headers.get("user-agent");
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const session = await createSession({ user_id: user.id, user_agent: ua, ip });
  await touchLastSignIn(user.id);
  const access = await signAccessToken({ id: user.id, email: user.email });

  // If no return_to was provided, just hand back the tokens as JSON. Useful
  // for debugging / API testing.
  if (!returnTo) {
    const res = NextResponse.json({
      user: { id: user.id, email: user.email },
      access_token: access.token,
      token_type: "bearer",
      expires_in: access.expiresIn,
      refresh_token: session.refreshToken,
      refresh_expires_at: session.expiresAt.toISOString(),
    });
    res.cookies.delete("auth_ms_nonce");
    return res;
  }

  // Otherwise redirect back to the requesting app with tokens in the fragment.
  // Using fragment (#) rather than query (?) so tokens never reach the server-
  // side logs of the destination — only the JS in the browser sees them.
  const params = new URLSearchParams({
    access_token: access.token,
    token_type: "bearer",
    expires_in: String(access.expiresIn),
    refresh_token: session.refreshToken,
    refresh_expires_at: session.expiresAt.toISOString(),
  });
  const url = `${validatedReturnTo}#${params.toString()}`;
  const res = NextResponse.redirect(url);
  res.cookies.delete("auth_ms_nonce");
  return res;
}

export const GET = withCors(handler, { methods: METHODS });
export const OPTIONS = corsPreflight({ methods: METHODS });
