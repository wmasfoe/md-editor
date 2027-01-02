/**
 * @file use-mcp-bridge.ts
 * @description 本地 MCP 桥的 React 接入层：设置开关 → 启动/停止端点、订阅报文、
 * 在文档边界作废旧授权，并暴露桥状态给设置面板。
 *
 * 这个模块刻意**不静态引入**桥的任何实现（协议/宿主/对话框）：它默认关闭，
 * 大多数用户不会打开，因此实现与三个对话框都在开关打开时才按需加载，
 * 不占启动包体（见 `docs/agent/architecture/local_mcp_bridge.md`）。
 */

import { useEffect, useRef } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { create } from "zustand";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { windowOperations } from "../app/runtime/workspace-operations";
import { runtime } from "../app/runtime/editor-runtime";
import { MCP_BRIDGE_STOPPED, type McpBridgeStatus } from "./status";

interface McpBridgeStatusStore {
  readonly status: McpBridgeStatus;
  readonly setStatus: (status: McpBridgeStatus) => void;
}

export const useMcpBridgeStatusStore = create<McpBridgeStatusStore>((set) => ({
  status: MCP_BRIDGE_STOPPED,
  setStatus: (status) => set({ status }),
}));

/** 当前桥状态（设置面板展示端点与令牌）。 */
export function useMcpBridgeStatus(): McpBridgeStatus {
  return useMcpBridgeStatusStore((state) => state.status);
}

/**
 * 让本地桥跟随设置开关（只在主窗口挂载）。
 *
 * 桥的作用域就是「这个应用窗口 + 当前文档」，所以设置/关于窗口不挂这个钩子。
 * 打开时动态加载实现：默认关闭的用户不会为它付启动成本。
 */
export function useMcpBridgeActivation(enabled: boolean): void {
  const { getRendererPorts } = useEditorUiActions();
  const setStatus = useMcpBridgeStatusStore((state) => state.setStatus);
  // 端口访问器经 ref 读取：`getRendererPorts` 的身份可能每次渲染变化，
  // 但授权账本与对话框必须保持同一实例，否则旧的授权 id 会全部失效。
  const rendererPortsRef = useRef(getRendererPorts);
  rendererPortsRef.current = getRendererPorts;

  useEffect(() => {
    if (!enabled || !isTauri()) {
      setStatus(MCP_BRIDGE_STOPPED);
      // 关闭时也要让可能已加载的实现收尾（清空授权/对话框）。
      void import("./session").then(({ resetMcpBridgeSession }) => resetMcpBridgeSession());
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;
    setStatus(MCP_BRIDGE_STOPPED);
    void (async () => {
      const [{ createAppMcpHost, createInkpointMcpServer, resetMcpBridgeSession }, transport] =
        await Promise.all([import("./session"), import("./transport")]);
      if (disposed) return;
      const host = createAppMcpHost(
        () => {
          const access = rendererPortsRef.current();
          return access.status === "available" &&
            document.hasFocus() &&
            !windowOperations.isFrozen()
            ? { status: "available", ports: access.ports }
            : { status: "unavailable", ports: null };
        },
        { windowLabel: getCurrentWebviewWindow().label },
      );
      const server = createInkpointMcpServer(host);
      const dispose = await transport.listenToMcpBridgeRequests((payload) =>
        server.handlePayload(payload),
      );
      if (disposed) {
        dispose();
        return;
      }
      window.addEventListener("blur", resetMcpBridgeSession);
      unlisten = () => {
        dispose();
        window.removeEventListener("blur", resetMcpBridgeSession);
        resetMcpBridgeSession();
      };
      const status = await transport.readMcpBridgeStatus();
      if (!disposed) setStatus(status);
    })().catch(console.error);

    return () => {
      disposed = true;
      unlisten?.();
      unlisten = null;
      void import("./session").then(({ resetMcpBridgeSession }) => resetMcpBridgeSession());
    };
  }, [enabled, setStatus]);

  // 文档边界：换文档即作废旧授权与打开中的对话框。
  //
  // 同一篇文档的重装载（`replaceIntent` 为 `same`，例如把同一份内容重新载入）**不是**文档边界：
  // 这类跃迁已经会让旧授权因文档代际/内容版本变化而失效，也会让评审里的依据在接受时被编辑器
  // 端口复核拦住；但如果在这里清空会话，一次同文档载入就会悄悄关掉正在评审的提案，客户端
  // 拿到的 `pending-review`（「评审仍然开着」）也因此变成假话。
  useEffect(
    () =>
      runtime.document.subscribeTransitions((event) => {
        if (event.transition.kind !== "document-replace") return;
        if (event.snapshot.replaceIntent === "same") return;
        void import("./session").then(({ resetMcpBridgeSession }) => resetMcpBridgeSession());
      }),
    [],
  );
}
