import type { JsonRpcResponse } from "./server";

// Request helpers shared by the MCP endpoints.

export function rpcError(code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id: null, error: { code, message } };
}

export function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip");
}

// MCP clients are non-browser processes and send no Origin header. If one IS
// present, require it to match our own hosts — stops DNS-rebinding and
// browser-based callers (which would be cross-origin anyway; there is no CORS
// on this route by design).
export function originAllowed(origin: string): boolean {
  const own = [process.env.API_PUBLIC_URL, process.env.DASHBOARD_PUBLIC_URL]
    .filter(Boolean)
    .map((u) => {
      try {
        return new URL(u as string).origin;
      } catch {
        return null;
      }
    });
  return own.includes(origin);
}
