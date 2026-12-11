import { connectorUrls, getConnectorConfig, notFound } from "@/lib/mcp-connector/config";
import { touchConnection, verifyAccessToken } from "@/lib/mcp-connector/connections";
import { connectorHost } from "@/lib/mcp-connector/tools";
import { clientIp, originAllowed, rpcError } from "@/lib/mcp/http";
import { handleMcpMessage, type JsonRpcResponse } from "@/lib/mcp/server";
import { checkRateLimit } from "@/lib/rate-limit";

// End-user MCP endpoint: the operator endpoint's stateless transport (see
// app/mcp/v1/route.ts), but authenticated by a connector access token from the
// OAuth flow and serving the project's opted-in edge functions as the end user.
// The token never leaves this route: tools get a per-call JWT instead.
// Every method answers 404 while the connector is off.

export async function POST(req: Request) {
  const cfg = await getConnectorConfig();
  if (!cfg) return notFound();

  const origin = req.headers.get("origin");
  if (origin && !originAllowed(origin)) {
    return Response.json(rpcError(-32000, "Origin not allowed"), { status: 403 });
  }

  // Only a connector access token gets past here; a personal access token or a
  // user JWT is refused like an expired or revoked one.
  const match = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
  const auth = match ? await verifyAccessToken(match[1].trim()) : null;
  if (!auth) {
    return Response.json(rpcError(-32001, "Unauthorized. Connect this app again to get a new access token."), {
      status: 401,
      headers: { "WWW-Authenticate": `Bearer resource_metadata="${connectorUrls().resourceMetadata}"` },
    });
  }

  // Per-connection throttle, shared across replicas (Admin → Rate limits, area "mcp_user").
  const rl = await checkRateLimit("mcp_user", auth.connectionId);
  if (!rl.ok) {
    return Response.json(rpcError(-32000, "Rate limit exceeded — slow down."), {
      status: 429,
      headers: { "Retry-After": String(rl.retryAfter) },
    });
  }

  touchConnection(auth.connectionId);

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return Response.json(rpcError(-32700, "Parse error: body must be JSON"), { status: 400 });
  }

  const messages = Array.isArray(parsed) ? parsed : [parsed];
  if (messages.length === 0 || messages.length > 20) {
    return Response.json(rpcError(-32600, "Batch must contain 1-20 messages"), { status: 400 });
  }

  const host = connectorHost(auth, cfg, clientIp(req));
  const responses: JsonRpcResponse[] = [];
  for (const msg of messages) {
    const r = await handleMcpMessage(msg, host);
    if (r !== null) responses.push(r);
  }

  if (responses.length === 0) return new Response(null, { status: 202 });

  return Response.json(Array.isArray(parsed) ? responses : responses[0]);
}

export async function GET() {
  if (!(await getConnectorConfig())) return notFound();
  return Response.json(rpcError(-32000, "This MCP server is stateless: POST JSON-RPC messages to this endpoint."), {
    status: 405,
    headers: { Allow: "POST" },
  });
}

export async function DELETE() {
  if (!(await getConnectorConfig())) return notFound();
  return Response.json(rpcError(-32000, "No session to delete (stateless server)."), {
    status: 405,
    headers: { Allow: "POST" },
  });
}

// What Next answers on the operator route for the methods it does not export,
// reproduced here only so they can answer 404 while the connector is off.
async function notServed(req: Request): Promise<Response> {
  if (!(await getConnectorConfig())) return notFound();
  return req.method === "OPTIONS"
    ? new Response(null, { status: 204, headers: { Allow: "DELETE, GET, HEAD, OPTIONS, POST" } })
    : new Response(null, { status: 405 });
}
export { notServed as OPTIONS, notServed as PUT, notServed as PATCH };
