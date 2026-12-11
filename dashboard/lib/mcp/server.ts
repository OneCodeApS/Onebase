import { audit, type AuditEntry } from "../audit";
import type { ToolResult } from "./types";
import { version as APP_VERSION } from "@/package.json";

// Minimal MCP server over Streamable HTTP in stateless mode: every POST is
// independent, no session ids, no server-initiated streams. The protocol
// surface a tools-only stateless server needs is four methods — small enough
// that implementing it directly beats adapting the SDK's Node req/res
// transport to Next route handlers, and keeps the dependency count at zero.

const LATEST_PROTOCOL = "2025-06-18";
const SUPPORTED_PROTOCOLS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

type JsonRpcId = string | number | null;

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
};

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
};

export type McpToolInfo = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean };

// What one endpoint plugs into the shared JSON-RPC core: its identity, the tools
// this caller may see and call, and how a call is attributed in the audit log.
export type McpHost = {
  serverInfo: { name: string; title: string };
  instructions: string;
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult | null>; // null = no such tool for this caller
  unknownToolMessage(name: string): string;
  auditEntry(toolName: string, args: Record<string, unknown>):
    Omit<AuditEntry, "success" | "metadata"> & { metadata: Record<string, unknown> };
};

function ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function err(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

// Handles one JSON-RPC message. Returns null for notifications (nothing to
// send back).
export async function handleMcpMessage(
  msg: unknown,
  host: McpHost,
): Promise<JsonRpcResponse | null> {
  if (typeof msg !== "object" || msg === null) {
    return err(null, -32600, "Invalid request");
  }
  const { jsonrpc, id, method, params } = msg as JsonRpcMessage;
  if (jsonrpc !== "2.0") return err(id ?? null, -32600, "jsonrpc must be \"2.0\"");

  // Notifications (no id) require no response. notifications/initialized is
  // the only one clients send in stateless mode; ignore the rest too.
  if (id === undefined || id === null) return null;
  if (typeof method !== "string") return err(id, -32600, "Missing method");

  switch (method) {
    case "initialize": {
      const requested = String(params?.protocolVersion ?? "");
      return ok(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.has(requested) ? requested : LATEST_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: host.serverInfo.name, title: host.serverInfo.title, version: APP_VERSION },
        instructions: host.instructions,
      });
    }

    case "ping":
      return ok(id, {});

    case "tools/list":
      return ok(id, {
        tools: (await host.listTools()).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: t.readOnly },
        })),
      });

    case "tools/call":
      return ok(id, await callTool(params ?? {}, host));

    default:
      return err(id, -32601, `Method not found: ${method}`);
  }
}

async function callTool(
  params: Record<string, unknown>,
  host: McpHost,
): Promise<{ content: { type: "text"; text: string }[]; isError: boolean }> {
  const name = String(params.name ?? "");
  const args =
    typeof params.arguments === "object" && params.arguments !== null
      ? (params.arguments as Record<string, unknown>)
      : {};

  const started = Date.now();
  let result: ToolResult | null;
  try {
    result = await host.callTool(name, args);
  } catch (e) {
    result = { text: `Tool failed: ${(e as Error).message}`, isError: true };
  }
  if (result === null) {
    return {
      content: [{ type: "text", text: host.unknownToolMessage(name) }],
      isError: true,
    };
  }

  // Every call lands in the hash-chained audit log, attributed to the token's
  // owner with the token as the session — a chain of agent actions is
  // traceable the same way a dashboard login session is. Fail CLOSED: if the
  // audit write fails, the agent does not get the result.
  try {
    const entry = host.auditEntry(name, args);
    await audit({
      ...entry,
      success: !result.isError,
      metadata: { ...entry.metadata, duration_ms: Date.now() - started },
    });
  } catch {
    return {
      content: [{ type: "text", text: "Refused: the audit log is unavailable, so the action result was withheld." }],
      isError: true,
    };
  }

  return {
    content: [{ type: "text", text: result.text }],
    isError: result.isError ?? false,
  };
}
