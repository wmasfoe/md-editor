/**
 * @file transport.ts
 * @description 与 Rust 传输层之间的唯一接线处：启动/停止回环端点、接收报文、写回应答。
 *
 * 传输层（`apps/desktop/src-tauri/src/mcp_bridge.rs`）只做 HTTP 与鉴权，协议语义在
 * `protocol.ts`。两边的契约只有三条：
 * 1. `md-editor:mcp-bridge-request` 事件携带 `{ requestId, body }`；
 * 2. 前端必须用 `mcp_bridge_respond({ requestId, response })` 回一封 `{ status, body? }`；
 * 3. `start/stop/status` 三个命令的返回值形状固定（`McpBridgeStatus`）。
 *
 * 停止或窗口关闭后，Rust 会丢弃迟到的应答；这里不需要额外的清理协议。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { McpHttpResponse } from "./protocol";
import { MCP_BRIDGE_STOPPED, type McpBridgeStatus } from "./status";

export const MCP_BRIDGE_REQUEST_EVENT = "md-editor:mcp-bridge-request";

export { MCP_BRIDGE_STOPPED };
export type { McpBridgeStatus };

interface McpBridgeRequestEvent {
  readonly requestId: number;
  readonly body: string;
}

function emptyStatus(error: string): McpBridgeStatus {
  return { running: false, endpoint: null, token: null, error };
}

/** 启动（或复用）本地桥。非 Tauri 环境（Web 预览）直接返回停止态。 */
export async function startMcpBridge(): Promise<McpBridgeStatus> {
  if (!isTauri()) return MCP_BRIDGE_STOPPED;
  try {
    return await invoke<McpBridgeStatus>("start_mcp_bridge");
  } catch (error) {
    return emptyStatus(error instanceof Error ? error.message : String(error));
  }
}

export async function stopMcpBridge(): Promise<McpBridgeStatus> {
  if (!isTauri()) return MCP_BRIDGE_STOPPED;
  try {
    return await invoke<McpBridgeStatus>("stop_mcp_bridge");
  } catch (error) {
    return emptyStatus(error instanceof Error ? error.message : String(error));
  }
}

export async function readMcpBridgeStatus(): Promise<McpBridgeStatus> {
  if (!isTauri()) return MCP_BRIDGE_STOPPED;
  try {
    return await invoke<McpBridgeStatus>("mcp_bridge_status");
  } catch (error) {
    return emptyStatus(error instanceof Error ? error.message : String(error));
  }
}

async function respond(requestId: number, response: McpHttpResponse): Promise<void> {
  await invoke("mcp_bridge_respond", { requestId, response });
}

/**
 * 订阅传输层转来的报文。
 *
 * 返回注销函数；注销后迟到的报文会由 Rust 侧超时丢弃。单条报文处理失败也必须回一封
 * 错误应答，否则客户端会一直等到传输层超时。
 */
export async function listenToMcpBridgeRequests(
  handlePayload: (payload: string) => Promise<McpHttpResponse>,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const dispose = await listen<McpBridgeRequestEvent>(MCP_BRIDGE_REQUEST_EVENT, (event) => {
    const { requestId, body } = event.payload;
    void handlePayload(body)
      .then((response) => respond(requestId, response))
      .catch(async (error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        await respond(requestId, {
          status: 500,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32000, message: `Inkpoint failed to handle the request: ${message}` },
          }),
        }).catch(() => undefined);
      });
  });
  return () => {
    void dispose();
  };
}
