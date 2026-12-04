/**
 * @file protocol.ts
 * @description MCP（Model Context Protocol）JSON-RPC 服务端的**纯协议层**。
 *
 * 只做协议本身：解析报文、版本协商、能力声明、`tools/list` 与 `tools/call` 路由、
 * 通知的 202 语义，以及 JSON-RPC / 工具执行两级错误的区分。没有 Tauri、没有文档状态、
 * 没有网络——传输在 `transport.ts`，文档语义在 `desktop-host.ts`，工具清单在 `tools.ts`。
 *
 * 依据官方 Streamable HTTP 传输契约（`2025-06-18`）：
 * - 每个 HTTP POST 承载**一条** JSON-RPC 消息；
 * - 通知（无 `id`）→ 202 无正文；请求 → 单条 JSON 应答；
 * - JSON-RPC 批处理在该版本已移除，数组报文一律拒绝。
 */

declare const __APP_VERSION__: string | undefined;

/** 服务端首选协议版本；客户端请求的版本受支持时按客户端回显（规范要求服务端二选一）。 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";
/** 兼容的历史版本：客户端用旧版本初始化时不需要降级到「协议不兼容」错误。 */
export const MCP_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  MCP_PROTOCOL_VERSION,
  "2025-03-26",
  "2024-11-05",
];

export const MCP_SERVER_NAME = "inkpoint";

/** 首次 `initialize` 返回给客户端的服务级说明：前 512 字符必须自包含（Codex 文档要求）。 */
export const MCP_SERVER_INSTRUCTIONS = [
  "Inkpoint is a local Markdown editor. This server bridges exactly one MCP client to the Inkpoint window the user has open.",
  "Only two operations exist: read_active_selection returns the user's current non-empty selection together with a stable document/version context, and submit_selection_replacement proposes a replacement for that same selection.",
  "Reading requires the user to approve the request inside Inkpoint; approval is scoped to the current window, document and selection, and expires.",
  "Submitting is review-only: nothing changes until the user accepts the proposal in Inkpoint's diff review, which applies the replacement as a single undoable edit. Inkpoint does not autosave: the edit stays a dirty draft until the user saves the document explicitly (Cmd+S / Save).",
  "There is no filesystem, folder, or whole-document access. Call read_active_selection again after any document switch or edit; stale authorization ids are rejected instead of being applied.",
].join(" ");

/** 传给传输层的 HTTP 应答（body 缺省表示无正文，例如 202）。 */
export interface McpHttpResponse {
  readonly status: number;
  readonly body?: string;
}

/** JSON-RPC / MCP 错误码（协议级错误，与工具执行错误区分）。 */
export const MCP_ERROR_CODES = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  notInitialized: -32002,
} as const;

/** 工具执行明确定义在工具层：这里只认识「调用什么」。 */
export interface McpToolCallRequest {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/** 单个客户端会话的协议状态；Streamable HTTP 下由传输层持有。 */
export interface McpServerSession {
  initialized: boolean;
}

export interface McpServerOptions {
  /** 可用工具清单（每次 `tools/list` 读取，便于热更新）。 */
  readonly listTools: () => readonly unknown[];
  /** 执行一次工具调用；协议层不解释 `status` 的含义。 */
  readonly callTool: (request: McpToolCallRequest) => Promise<unknown>;
  /** 会话状态；缺省由 `createMcpServer` 自行持有。 */
  readonly session?: McpServerSession;
  readonly serverVersion?: string;
}

export interface McpServer {
  /** 处理一条原始 JSON-RPC 报文，返回可直接写回 HTTP 的应答。 */
  handlePayload(payload: string): Promise<McpHttpResponse>;
  /** 当前会话是否已完成 `initialize` 握手。 */
  isInitialized(): boolean;
}

interface JsonRpcRequestMessage {
  readonly jsonrpc: "2.0";
  readonly id: string | number;
  readonly method: string;
  readonly params?: unknown;
}

function resolveServerVersion(explicit?: string): string {
  if (explicit) return explicit;
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
}

function jsonResponse(status: number, payload: unknown): McpHttpResponse {
  return { status, body: JSON.stringify(payload) };
}

function errorResponse(
  status: number,
  code: number,
  message: string,
  id: string | number | null = null,
): McpHttpResponse {
  return jsonResponse(status, { jsonrpc: "2.0", id, error: { code, message } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcRequest(message: Record<string, unknown>): message is JsonRpcRequestMessage & {
  readonly [key: string]: unknown;
} {
  return (
    typeof message.method === "string" &&
    (typeof message.id === "string" || typeof message.id === "number")
  );
}

/**
 * 创建一台 MCP 服务端（单会话）。
 *
 * 状态只有「是否已初始化」：本桥刻意不做会话恢复，也不做服务端主动请求/通知，
 * 因此 Streamable HTTP 的服务端推送通路（GET/SSE）被传输层明确拒绝。
 */
export function createMcpServer(options: McpServerOptions): McpServer {
  const session: McpServerSession = options.session ?? { initialized: false };
  const serverVersion = resolveServerVersion(options.serverVersion);

  function handleInitialize(params: unknown, id: string | number): McpHttpResponse {
    const requested = isRecord(params) ? params.protocolVersion : undefined;
    const protocolVersion =
      typeof requested === "string" && MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : MCP_PROTOCOL_VERSION;
    session.initialized = true;
    return jsonResponse(200, {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, version: serverVersion },
        instructions: MCP_SERVER_INSTRUCTIONS,
      },
    });
  }

  async function handleToolsCall(params: unknown, id: string | number): Promise<McpHttpResponse> {
    const name = isRecord(params) ? params.name : undefined;
    if (typeof name !== "string" || name.length === 0) {
      return errorResponse(
        400,
        MCP_ERROR_CODES.invalidParams,
        "tools/call requires a tool name",
        id,
      );
    }
    const args = isRecord(params) && isRecord(params.arguments) ? params.arguments : {};
    const known = options.listTools().some((tool) => isRecord(tool) && tool.name === name);
    if (!known) {
      return errorResponse(400, MCP_ERROR_CODES.invalidParams, `Unknown tool: ${name}`, id);
    }
    // 工具执行结果（含「用户拒绝授权」「依据过期」这类可预期失败）走 result.isError，
    // 而不是 JSON-RPC error：模型需要看到失败原因并据此改变行为。
    const result = await options.callTool({ name, args });
    return jsonResponse(200, { jsonrpc: "2.0", id, result });
  }

  return {
    isInitialized: () => session.initialized,
    async handlePayload(payload: string): Promise<McpHttpResponse> {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch (error) {
        return errorResponse(
          400,
          MCP_ERROR_CODES.parse,
          `Cannot parse JSON-RPC payload: ${error instanceof Error ? error.message : "invalid JSON"}`,
        );
      }
      if (Array.isArray(parsed)) {
        // JSON-RPC 批处理在 2025-06-18 已移除；明确拒绝而不是静默丢弃。
        return errorResponse(
          400,
          MCP_ERROR_CODES.invalidRequest,
          "JSON-RPC batching is not supported",
        );
      }
      if (!isRecord(parsed) || parsed.jsonrpc !== "2.0") {
        return errorResponse(400, MCP_ERROR_CODES.invalidRequest, "Not a JSON-RPC 2.0 message");
      }
      if (!isJsonRpcRequest(parsed)) {
        // 无 id：通知。服务端不需要从客户端接受任何通知内容（initialized/cancelled 只影响
        // 会话记账），统一 202 无正文。
        return { status: 202 };
      }

      const id = parsed.id;
      switch (parsed.method) {
        case "initialize":
          return handleInitialize(parsed.params, id);
        case "ping":
          return jsonResponse(200, { jsonrpc: "2.0", id, result: {} });
        case "tools/list":
          if (!session.initialized) {
            return errorResponse(
              400,
              MCP_ERROR_CODES.notInitialized,
              "Server is not initialized; send initialize first",
              id,
            );
          }
          return jsonResponse(200, {
            jsonrpc: "2.0",
            id,
            result: { tools: options.listTools() },
          });
        case "tools/call":
          if (!session.initialized) {
            return errorResponse(
              400,
              MCP_ERROR_CODES.notInitialized,
              "Server is not initialized; send initialize first",
              id,
            );
          }
          return handleToolsCall(parsed.params, id);
        default:
          return errorResponse(
            400,
            MCP_ERROR_CODES.methodNotFound,
            `Unknown method: ${parsed.method}`,
            id,
          );
      }
    },
  };
}
