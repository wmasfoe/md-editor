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
    if (!enabled) {
      setStatus(MCP_BRIDGE_STOPPED);
      // 关闭时也要让可能已加载的实现收尾（清空授权/对话框）。
      void import("./session").then(({ resetMcpBridgeSession }) => resetMcpBridgeSession());
      void import("./transport").then(({ stopMcpBridge }) => stopMcpBridge());
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;
    setStatus(MCP_BRIDGE_STOPPED);
    void (async () => {
      const [{ createAppMcpHost, createInkpointMcpServer, resetMcpBridgeSession }, transport] =
        await Promise.all([import("./session"), import("./transport")]);
      if (disposed) return;
      const host = createAppMcpHost(() => {
        const access = rendererPortsRef.current();
        return access.status === "available"
          ? { status: "available", ports: access.ports }
          : { status: "unavailable", ports: null };
      });
      const server = createInkpointMcpServer(host);
      const status = await transport.startMcpBridge();
      if (disposed) {
        await transport.stopMcpBridge();
        return;
      }
      setStatus(status);
      if (!status.running) return;
      const dispose = await transport.listenToMcpBridgeRequests((payload) =>
        server.handlePayload(payload),
      );
      if (disposed) {
        dispose();
        await transport.stopMcpBridge();
        return;
      }
      unlisten = () => {
        dispose();
        resetMcpBridgeSession();
      };
    })();

    return () => {
      disposed = true;
      unlisten?.();
      unlisten = null;
      void import("./session").then(({ resetMcpBridgeSession }) => resetMcpBridgeSession());
      void import("./transport").then(({ stopMcpBridge }) => stopMcpBridge());
    };
  }, [enabled, setStatus]);

  // 文档边界：换文档即作废旧授权与打开中的对话框。
  //
  // 同一篇文档的重装载（外部变更刷新 / 安全合并、载入磁盘版本）**不是**文档边界：它的
  // `replaceIntent` 是 `same`（且外部核对现在根本不发 `document-replace`，只发 `external-reconcile`）。
  // 那些跃迁已经会让旧授权因文档代际/内容版本变化而失效，
  // 也会让评审里的依据在接受时被编辑器端口复核拦住；但如果在这里清空会话，一次外部写入
  // 就会悄悄关掉正在评审的提案，客户端拿到的 `pending-review`（「评审仍然开着」）也因此变成假话。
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
