/**
 * @file session.ts
 * @description 本地 MCP 桥的**会话装配**：单例授权账本 / 对话框仲裁者、工具路由，
 * 以及「IPC 里来的一串 JSON-RPC 报文 → 一封 HTTP 应答」的完整链路。
 *
 * 分层：`protocol.ts`（协议）→ `tools.ts`（工具契约）→ `desktop-host.ts`（文档语义）
 * → 本文件（装配）。这里不碰 Tauri：`transport.ts` 才负责事件与 invoke。
 */

import { t } from "@md-editor/i18n";
import { runtime } from "../app/runtime/editor-runtime";
import { useToastStore } from "../app/stores/toast-store";
import { createSelectionAuthorizations } from "./authorization";
import {
  createDesktopInkpointMcpHost,
  type DesktopInkpointMcpHostDeps,
  type InkpointEditorAccess,
  type InkpointUserNotice,
} from "./desktop-host";
import { createMcpDialogBroker } from "./dialog-broker";
import { createMcpServer, type McpServer } from "./protocol";
import {
  MCP_TOOL_DEFINITIONS,
  READ_SELECTION_TOOL_NAME,
  SUBMIT_REPLACEMENT_TOOL_NAME,
  toMcpToolResult,
  validateSubmitArguments,
  type InkpointMcpHost,
  type InkpointToolOutcome,
} from "./tools";

/** 桥的单例授权账本：进程内只有一份，关闭桥时清空。 */
export const mcpAuthorizations = createSelectionAuthorizations();

/** 桥的单例对话框仲裁者：读取审批与替换评审共用同一个「一次一个」通道。 */
export const mcpDialogBroker = createMcpDialogBroker();

/** 用运行中的编辑器运行时装配桌面宿主（`getEditorAccess` 由 React 上下文提供）。 */
export function createAppMcpHost(
  getEditorAccess: () => InkpointEditorAccess,
  overrides: Partial<DesktopInkpointMcpHostDeps> = {},
): InkpointMcpHost {
  return createDesktopInkpointMcpHost({
    getSnapshot: () => runtime.document.getSnapshot(),
    getEditSignal: () => runtime.document.getEditSignal?.(),
    getEditorPorts: getEditorAccess,
    dialogs: mcpDialogBroker,
    authorizations: mcpAuthorizations,
    notifyUser: notifyUserOfReplacement,
    ...overrides,
  });
}

/**
 * 接受没落地时的应用内提示。
 *
 * 文案在这里（而不是宿主里）：宿主只报告「什么原因没落地」，本地化与提示通道属于接入层。
 */
function notifyUserOfReplacement(notice: InkpointUserNotice): void {
  const message =
    notice.reason === "stale"
      ? t("mcp.review.notAppliedStale")
      : notice.reason === "composing"
        ? t("mcp.review.notAppliedComposing")
        : t("mcp.review.notAppliedUnavailable");
  useToastStore.getState().showToast(message);
}

function internalError(error: unknown): InkpointToolOutcome {
  return {
    status: "internal-error",
    message: `Inkpoint could not handle the tool call: ${
      error instanceof Error ? error.message : "unknown error"
    }`,
  };
}

/** 把工具清单与宿主端口装成一台 MCP 服务端。 */
export function createInkpointMcpServer(host: InkpointMcpHost): McpServer {
  return createMcpServer({
    listTools: () => MCP_TOOL_DEFINITIONS,
    callTool: async ({ name, args }) => {
      try {
        if (name === READ_SELECTION_TOOL_NAME) {
          return toMcpToolResult(await host.readAuthorizedSelection());
        }
        if (name === SUBMIT_REPLACEMENT_TOOL_NAME) {
          const validated = validateSubmitArguments(args);
          if (!validated.ok) {
            return toMcpToolResult({ status: "authorization-invalid", message: validated.message });
          }
          return toMcpToolResult(
            await host.submitReplacement({
              authorizationId: validated.authorizationId,
              replacement: validated.replacement,
            }),
          );
        }
        // 协议层已按 `listTools` 过滤过一次；这里只防御清单被热更新后的竞态。
        return toMcpToolResult({
          status: "authorization-invalid",
          message: `Unknown tool: ${name}`,
        });
      } catch (error) {
        return toMcpToolResult(internalError(error));
      }
    },
  });
}

/** 文档切换 / 桥关闭时作废全部授权与打开中的对话框。 */
export function resetMcpBridgeSession(): void {
  mcpDialogBroker.dismissAll();
  mcpAuthorizations.clear();
}
