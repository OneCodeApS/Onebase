"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import { setSetting } from "@/lib/settings";
import { audit } from "@/lib/audit";
import {
  buildConnectorRow,
  connectorFormFromRow,
  connectorSaveMessage,
  connectorStatusReason,
  type ConnectorForm,
} from "@/lib/mcp-connector/pure";
import { connectorSurroundings } from "./surroundings";

// `values` goes back to the form on every outcome, so a refused save does not
// lose what the admin typed. `warn`: saved, but the connector is still off.
export type SaveConnectorResult = {
  ok: boolean;
  warn?: boolean;
  message: string;
  values: ConnectorForm;
} | null;

async function clientIp(): Promise<string | null> {
  const h = await headers();
  const fwd = h.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return h.get("x-real-ip");
}

export async function saveConnector(
  _prev: SaveConnectorResult,
  formData: FormData,
): Promise<SaveConnectorResult> {
  const text = (name: string) => String(formData.get(name) ?? "");
  const values: ConnectorForm = {
    enabled: formData.get("enabled") === "on",
    clientId: text("client_id"),
    tenantIds: text("tenant_ids"),
    redirectUris: text("redirect_uris"),
    appName: text("app_name"),
    instructions: text("instructions"),
    consentTitle: text("consent_title"),
    consentBody: text("consent_body"),
    consentAllow: text("consent_allow"),
    consentDeny: text("consent_deny"),
  };

  const session = await getSession();
  if (session.role !== "admin") return { ok: false, message: "Admin only", values };

  const built = buildConnectorRow(values);
  if ("error" in built) return { ok: false, message: built.error, values };

  await setSetting("mcp_connector", built.row, session.userId ?? null);
  await audit({
    actor: session.email!,
    actorId: session.userId!,
    role: "admin",
    action: "settings.mcp_connector.update",
    target: "mcp_connector",
    ip: await clientIp(),
    sessionId: session.sessionId ?? null,
    // Counts only: the free-text fields stay out of the audit log.
    metadata: {
      enabled: values.enabled,
      tenants: (built.row.allowed_tenant_ids as string[]).length,
      redirect_uris: (built.row.redirect_uris as string[]).length,
    },
  });

  revalidatePath("/admin/mcp-connector");
  // The message sits next to the Save button, far below the Status card, so it
  // has to say itself whether the connector will be on.
  const reason = connectorStatusReason({ ...(await connectorSurroundings()), row: built.row });
  return {
    ok: true,
    warn: values.enabled && reason !== null,
    message: connectorSaveMessage(values.enabled, reason),
    // What was stored (trimmed, duplicates removed), not what was typed.
    values: connectorFormFromRow(built.row),
  };
}
