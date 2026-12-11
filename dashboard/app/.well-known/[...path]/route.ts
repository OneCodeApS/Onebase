import {
  authorizationServerMetadata,
  connectorUrls,
  getConnectorConfig,
  notFound,
  protectedResourceMetadata,
} from "@/lib/mcp-connector/config";

// Root-path fallback for clients that look for discovery documents at
// /.well-known/<name>[/<resource path>] (RFC 8414 / 9728 path insertion).
// Only the API host answers: on the dashboard host nothing new becomes visible.
async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  if (!(await getConnectorConfig())) return notFound();
  if (req.headers.get("host") !== new URL(connectorUrls().base).host) return notFound();

  const [name] = (await ctx.params).path;
  let doc: Record<string, unknown>;
  if (name === "oauth-protected-resource") doc = protectedResourceMetadata();
  else if (name === "oauth-authorization-server" || name === "openid-configuration") doc = authorizationServerMetadata();
  else return notFound();
  return Response.json(doc, { headers: { "Cache-Control": "no-store" } });
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS };
