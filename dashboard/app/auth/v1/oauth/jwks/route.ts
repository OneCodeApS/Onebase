import { getConnectorConfig, notFound } from "@/lib/mcp-connector/config";

// Empty key set: connector tokens are opaque and no id_token is ever issued, but
// OIDC clients fetch jwks_uri anyway. Not found unless the connector is on.
async function handle(): Promise<Response> {
  if (!(await getConnectorConfig())) return notFound();
  return Response.json({ keys: [] }, { headers: { "Cache-Control": "no-store" } });
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS };
