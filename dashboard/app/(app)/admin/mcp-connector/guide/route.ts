import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getSetting } from "@/lib/settings";
import { connectorUrls } from "@/lib/mcp-connector/config";
import { listConnectorTools } from "@/lib/mcp-connector/tools";
import { connectorStatusReason, parseConnectorConfig } from "@/lib/mcp-connector/pure";
import { connectorGuideHtml, GUIDE_FILENAME } from "@/lib/mcp-connector/guide";
import { connectorSurroundings } from "../surroundings";

// The setup guide for the customer, as a download. Only for a connector that is
// on, so the guide never carries blank or half-saved values.
export async function GET() {
  const session = await getSession();
  if (session.role !== "admin") return new NextResponse("Not Found", { status: 404 });

  const [row, around, tools] = await Promise.all([
    getSetting("mcp_connector"),
    connectorSurroundings(),
    listConnectorTools(),
  ]);
  const reason = connectorStatusReason({ ...around, row });
  const cfg = parseConnectorConfig(row);
  if (reason !== null || !cfg) {
    return new NextResponse(reason ?? "The stored configuration is incomplete.", {
      status: 409,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  // As the Microsoft sign-in resolves it: the provider's stored client ID, else the environment.
  const storedAppId = around.provider?.config?.client_id;
  const microsoftAppId =
    (typeof storedAppId === "string" && storedAppId !== "" ? storedAppId : process.env.MICROSOFT_CLIENT_ID) || null;

  const html = connectorGuideHtml({
    appName: cfg.appName,
    address: connectorUrls().resource,
    clientId: cfg.clientId,
    tenantIds: cfg.allowedTenantIds,
    microsoftAppId,
    tools: tools.map((t) => ({ name: t.info.name, readOnly: t.info.readOnly })),
    allowLabel: cfg.consent.allowLabel,
    generatedOn: new Date().toISOString().slice(0, 10),
  });
  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${GUIDE_FILENAME}"`,
      "Cache-Control": "no-store",
    },
  });
}
