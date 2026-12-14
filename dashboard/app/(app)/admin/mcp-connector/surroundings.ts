import { getProvider } from "@/lib/auth-settings";
import { authRedirectBase } from "@/lib/auth-oauth-microsoft";
import { pool } from "@/lib/db";

// What the connector needs besides its settings row. Read fresh, not through the
// connector's 5-second cache, so the page and the save message reflect a change
// at once.
export async function connectorSurroundings() {
  const [migrated, provider] = await Promise.all([
    pool()
      .query<{ ok: boolean }>("SELECT to_regclass('auth.mcp_connections') IS NOT NULL AS ok")
      .then((r) => r.rows[0]?.ok === true),
    getProvider("microsoft"),
  ]);
  return { migrated, provider, providerEnabled: !!provider?.enabled, baseUrl: authRedirectBase() };
}
