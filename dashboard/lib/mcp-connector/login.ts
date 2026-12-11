import {
  exchangeMicrosoftCode,
  profileFromIdToken,
  type MicrosoftProfile,
} from "@/lib/auth-oauth-microsoft";
import { findUserByEmail, findUserByIdentity, upsertIdentity, type AuthUser } from "@/lib/auth-users";
import { tenantAllowed } from "./pure";

export type ConnectorLoginResult =
  | { ok: true; user: AuthUser; profile: MicrosoftProfile }
  | {
      ok: false;
      error: "token_exchange_failed" | "bad_id_token" | "tenant_not_allowed" | "user_not_found" | "account_disabled";
      detail?: string;
    };

// The visitor sees only "Signing in with Microsoft failed", so the reason goes to the server
// log. A JSON SyntaxError's message can quote the text it was parsing (a token response or
// an id_token payload), so only its type is logged; a network failure's reason is its cause.
function failed(error: "token_exchange_failed" | "bad_id_token", e: unknown): ConnectorLoginResult {
  const err = e as Error;
  const detail =
    err instanceof SyntaxError
      ? "SyntaxError (message not logged: it can quote token text)"
      : err.message + (err.cause instanceof Error ? ` (${err.cause.message})` : "");
  console.error(`[mcp-connector] Microsoft sign-in failed (${error}): ${detail}`);
  return { ok: false, error, detail };
}

// The Microsoft leg of a connector login. Unlike the regular callback it never
// creates a user, and the order of the steps is the security property: the
// tenant is checked before any user lookup, and the identity is linked only
// after every check has passed, so a refused sign-in leaves nothing behind.
export async function resolveConnectorLogin(
  code: string,
  allowedTenantIds: string[],
): Promise<ConnectorLoginResult> {
  // 1. Exchange the code with Microsoft.
  let tokens;
  try {
    tokens = await exchangeMicrosoftCode(code);
  } catch (e) {
    return failed("token_exchange_failed", e);
  }

  // 2. Read the profile from the id_token.
  let profile: MicrosoftProfile;
  try {
    profile = profileFromIdToken(tokens.id_token);
  } catch (e) {
    return failed("bad_id_token", e);
  }

  // 3. Tenant check, before any user lookup.
  if (!tenantAllowed(profile.tid, allowedTenantIds)) {
    return { ok: false, error: "tenant_not_allowed" };
  }

  // 4. Find an existing user: by Microsoft identity, then by email. Never create one.
  const user =
    (await findUserByIdentity("microsoft", profile.oid)) ?? (await findUserByEmail(profile.email));
  if (!user) return { ok: false, error: "user_not_found" };
  if (user.disabled_at) return { ok: false, error: "account_disabled" };

  // 5. Every check passed: link the identity, with the same arguments as the regular callback.
  await upsertIdentity({
    user_id: user.id,
    provider: "microsoft",
    provider_user_id: profile.oid,
    identity_data: {
      email: profile.email,
      name: profile.name,
    },
  });
  return { ok: true, user, profile };
}
