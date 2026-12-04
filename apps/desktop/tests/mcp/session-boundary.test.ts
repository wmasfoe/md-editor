// @vitest-environment jsdom
/**
 * @file session-boundary.test.ts
 * @description 本地 MCP 桥的**文档边界**契约：什么时候必须作废会话，什么时候不能。
 *
 * 桥的作用域是「这个窗口 + 当前文档」。换文档必须清空授权与打开中的对话框；
 * 但同一篇文档被外部重装载（外部变更刷新 / 安全合并、载入磁盘版本）不是文档边界——
 * 那些跃迁已经会让旧授权因代际变化失效，若顺手清空会话，一次外部写入就会悄悄关掉
 * 正在评审的提案，客户端拿到的「评审仍然开着」也变成假话。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listener: null as ((event: unknown) => void) | null,
  unsubscribe: vi.fn(),
  resetSession: vi.fn(),
  stopBridge: vi.fn(),
}));

vi.mock("../../src/app/runtime/editor-runtime", () => ({
  runtime: {
    document: {
      subscribeTransitions: (listener: (event: unknown) => void) => {
        mocks.listener = listener;
        return mocks.unsubscribe;
      },
    },
  },
}));
vi.mock("../../src/mcp/session", () => ({ resetMcpBridgeSession: mocks.resetSession }));
vi.mock("../../src/mcp/transport", () => ({
  startMcpBridge: async () => ({ running: false, endpoint: null, token: null, error: null }),
  stopMcpBridge: mocks.stopBridge,
  listenToMcpBridgeRequests: async () => () => {},
}));
vi.mock("@md-editor/app-ui", () => ({
  useEditorUiActions: () => ({ getRendererPorts: () => ({ status: "unavailable" }) }),
}));

import { useMcpBridgeActivation } from "../../src/mcp/use-mcp-bridge";

let root: Root;

function Probe(): null {
  useMcpBridgeActivation(false);
  return null;
}

/** 让跃迁监听器收到一个事件，并把事件之后的动态 import 都刷完。 */
async function transition(event: unknown): Promise<void> {
  await act(async () => {
    mocks.listener?.(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function documentReplace(replaceIntent: "same" | "different"): unknown {
  return {
    snapshot: { filePath: "/notes/post.md", replaceIntent },
    transition: {
      kind: "document-replace",
      origin: { kind: "command", commandId: "file.externalChange" },
    },
  };
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.listener = null;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  // 挂载本身会收尾一次（开关默认关闭），从零开始数「文档边界」的清空次数。
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  mocks.resetSession.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
});

describe("MCP session document boundary", () => {
  it("keeps the session when the same document is reloaded from disk", async () => {
    await transition(documentReplace("same"));
    await transition(documentReplace("same"));
    expect(mocks.resetSession).not.toHaveBeenCalled();

    // 换文档才是文档边界。
    await transition(documentReplace("different"));
    expect(mocks.resetSession).toHaveBeenCalledOnce();
  });

  it("ignores transitions that are not document replacements", async () => {
    await transition({
      snapshot: { filePath: "/notes/post.md", replaceIntent: "same" },
      transition: { kind: "content", origin: { kind: "renderer" }, operationId: "edit:1" },
    });
    expect(mocks.resetSession).not.toHaveBeenCalled();
  });
});
