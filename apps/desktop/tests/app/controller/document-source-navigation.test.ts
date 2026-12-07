// @vitest-environment jsdom
/**
 * @file document-source-navigation.test.ts
 * @description 「打开文档并滚动到某一行」的宿主行为：只在目标文档确实在前台时滚动。
 *
 * 回归场景：等待打开/刷新期间用户切走文档，旧实现会把另一篇滚到同一行。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocumentSourceNavigation } from "../../../src/app/controller/use-document-source-navigation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

function createDeps(overrides: Record<string, unknown> = {}) {
  const scrollToLine = vi.fn();
  return {
    scrollToLine,
    openDocumentAtPath: vi.fn(async (path: string) => ({ filePath: path, markdown: "# doc\n" })),
    deps: {
      ensureDiscardAllowed: async () => true,
      replaceDocument: vi.fn(),
      refreshFolderForDocumentPath: async () => {},
      getRendererPorts: () => ({ status: "available", ports: { scrollToLine } }),
      currentFilePath: () => "/ws/a.md",
      currentMarkdown: () => "# doc\n",
      ...overrides,
    } as never,
  };
}

/** 把 hook 的返回值挂到全局，测试里直接调用。 */
function mountHook(deps: ReturnType<typeof createDeps>["deps"] & { openDocumentAtPath: unknown }) {
  const ref: { run: ((path: string, line: number) => Promise<void>) | null } = { run: null };
  function Probe() {
    ref.run = useDocumentSourceNavigation(deps);
    return null;
  }
  return { ref, node: createElement(Probe) };
}

function mountWith(deps: Parameters<typeof useDocumentSourceNavigation>[0]) {
  const ref: { run: ((path: string, line: number, offset?: number) => Promise<void>) | null } = {
    run: null,
  };
  function Probe() {
    ref.run = useDocumentSourceNavigation(deps);
    return null;
  }
  return { ref, node: createElement(Probe), deps };
}

describe("useDocumentSourceNavigation", () => {
  it("scrolls the requested line when the target document is in front", async () => {
    const { scrollToLine, deps } = createDeps();
    const { ref, node } = mountHook({ ...deps, openDocumentAtPath: vi.fn() });
    await act(async () => root.render(node));

    await act(async () => {
      await ref.run!("/ws/a.md", 12);
    });

    expect(scrollToLine).toHaveBeenCalledWith(12);
  });

  it("does not scroll when another document is active after opening", async () => {
    const { scrollToLine, deps, openDocumentAtPath } = createDeps({
      currentFilePath: () => "/ws/other.md",
    });
    const { ref, node } = mountHook({
      ...deps,
      fileService: { openDocumentAtPath },
    });
    await act(async () => root.render(node));

    await act(async () => {
      await ref.run!("/ws/a.md", 12);
    });

    expect(scrollToLine).not.toHaveBeenCalled();
  });

  it("does not replace the document when the user switched or typed while opening", async () => {
    const replaceDocument = vi.fn();
    let resolveOpen: ((value: { filePath: string; markdown: string }) => void) | null = null;
    const openDocumentAtPath = vi.fn(
      () =>
        new Promise<{ filePath: string; markdown: string }>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const state = { path: "/ws/a.md", markdown: "# a\n" };
    const { node, ref } = mountWith({
      ensureDiscardAllowed: async () => true,
      fileService: { openDocumentAtPath },
      replaceDocument,
      refreshFolderForDocumentPath: async () => {},
      getRendererPorts: () => ({ status: "available", ports: { scrollToLine: vi.fn() } }),
      currentFilePath: () => state.path,
      currentMarkdown: () => state.markdown,
    });

    await act(async () => root.render(node));
    const pending = ref.run!("/ws/b.md", 3);
    // 让 hook 走到「正在读取」这一步，再模拟用户在等待期间切到 C 并继续写。
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    state.path = "/ws/c.md";
    state.markdown = "# c 修改中\n";
    await act(async () => {
      resolveOpen?.({ filePath: "/ws/b.md", markdown: "# b\n" });
      await pending;
    });

    expect(replaceDocument).not.toHaveBeenCalled();
  });
});
