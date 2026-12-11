import { getConnectorConfig, notFound, authorizationServerMetadata } from "@/lib/mcp-connector/config";

// Authorization server metadata (OIDC discovery). Not found unless the connector is on; the document holds no secrets but
// must not exist on installations that have not enabled it.
async function handle(): Promise<Response> {
  if (!(await getConnectorConfig())) return notFound();
  return Response.json(authorizationServerMetadata(), { headers: { "Cache-Control": "no-store" } });
}

// Every method answers, so OPTIONS/PUT/DELETE do not reveal the route while off.
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS };
