/**
 * @file status.ts
 * @description 本地 MCP 桥的运行态描述（Rust `McpBridgeStatus` 的镜像）。
 *
 * 单独成模块是为了让「设置面板 / 激活钩子」只依赖这几个纯数据，而不把传输层
 * （`transport.ts` → `@tauri-apps/api`）拖进它们的静态依赖图。
 */

export interface McpBridgeStatus {
  readonly running: boolean;
  readonly endpoint: string | null;
  readonly token: string | null;
  readonly error: string | null;
}

export const MCP_BRIDGE_STOPPED: McpBridgeStatus = Object.freeze({
  running: false,
  endpoint: null,
  token: null,
  error: null,
});
