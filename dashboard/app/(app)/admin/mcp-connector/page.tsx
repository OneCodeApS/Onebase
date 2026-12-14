import { getSetting } from "@/lib/settings";
import { getProvider } from "@/lib/auth-settings";
import { authRedirectBase } from "@/lib/auth-oauth-microsoft";
import { pool } from "@/lib/db";
import { connectorUrls } from "@/lib/mcp-connector/config";
import { listConnectorTools } from "@/lib/mcp-connector/tools";
import {
  connectorFormFromRow,
  connectorStatusReason,
  isTenantId,
  parseConnectorConfig,
} from "@/lib/mcp-connector/pure";
import { Card } from "../../_components/Card";
import { ConnectorForm } from "./_components/ConnectorForm";

// The connector's built-in consent wording, taken from its own parser so the
// placeholders cannot drift from what people actually see.
const CONSENT_DEFAULTS = parseConnectorConfig({
  enabled: true,
  client_id: "x",
  redirect_uris: ["x"],
  allowed_tenant_ids: ["x"],
})!.consent;

export default async function McpConnectorPage() {
  // Read fresh on every load, not through the connector's 5-second cache, so
  // the status reflects a save at once.
  const [row, migrated, provider, tools] = await Promise.all([
    getSetting("mcp_connector"),
    pool()
      .query<{ ok: boolean }>("SELECT to_regclass('auth.mcp_connections') IS NOT NULL AS ok")
      .then((r) => r.rows[0]?.ok === true),
    getProvider("microsoft"),
    listConnectorTools(),
  ]);

  const baseUrl = authRedirectBase();
  const reason = connectorStatusReason({
    migrated,
    row,
    providerEnabled: !!provider?.enabled,
    baseUrl,
  });

  const storedClientId =
    row && typeof row === "object" && !Array.isArray(row)
      ? (row as Record<string, unknown>).client_id
      : null;
  const clientId = typeof storedClientId === "string" && storedClientId !== "" ? storedClientId : null;

  const providerTenant = provider?.config?.tenant;
  const envTenant = process.env.MICROSOFT_TENANT ?? "";
  const tenantHint =
    typeof providerTenant === "string" && isTenantId(providerTenant)
      ? providerTenant
      : isTenantId(envTenant)
        ? envTenant
        : null;

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="mt-4 text-2xl font-semibold">MCP connector</h1>
      <p className="mt-2 text-sm text-neutral-400">
        Lets the people who use your app connect Claude with their Microsoft sign-in
        and call the edge functions you have marked as tools, with their own rights.
      </p>

      <Card padded className="mt-6">
        <h2 className="text-lg font-medium">Status</h2>
        {reason === null ? (
          <p className="mt-2 text-sm text-emerald-300">On</p>
        ) : (
          <p className="mt-2 text-sm text-amber-300">Off: {reason}</p>
        )}
        <p className="mt-2 text-sm text-neutral-400">
          {tools.length} edge {tools.length === 1 ? "function is" : "functions are"} marked
          as {tools.length === 1 ? "a tool" : "tools"}.
          {tools.length === 0 && (
            <>
              {" "}
              People can connect, but Claude will have no tools until a function is
              deployed with <span className="font-mono text-neutral-300">mcp</span>{" "}
              metadata.
            </>
          )}
        </p>
      </Card>

      <Card padded className="mt-6">
        <h2 className="text-lg font-medium">Enter in Claude</h2>
        <p className="mt-1 text-sm text-neutral-500">
          An owner of the Claude organization adds a custom connector with these values.
        </p>
        <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
          <dt className="text-neutral-400">Address</dt>
          <dd className="break-all font-mono text-neutral-200">
            {baseUrl ? connectorUrls().resource : "Set API_PUBLIC_URL first."}
          </dd>
          <dt className="text-neutral-400">Client ID</dt>
          <dd className="break-all font-mono text-neutral-200">
            {clientId ?? "Save the form first."}
          </dd>
          <dt className="text-neutral-400">Client secret</dt>
          <dd className="text-neutral-200">Leave empty.</dd>
        </dl>
      </Card>

      <Card padded className="mt-6">
        <h2 className="mb-4 text-lg font-medium">Configuration</h2>
        <ConnectorForm
          initial={connectorFormFromRow(row)}
          tenantHint={tenantHint}
          consentDefaults={CONSENT_DEFAULTS}
        />
      </Card>
    </main>
  );
}
