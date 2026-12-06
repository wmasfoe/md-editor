// @vitest-environment jsdom
/**
 * @file reference-graph-panel.test.ts
 * @description 关系面板骨架的状态与交互契约（纯 props，不依赖任何引用索引）。
 *
 * 面板只消费宿主算好的 `{ status, documents, errors }`：五种状态必须各自可辨，
 * 「重试」必须真的回调，单击展开与打开正文必须是两条可区分路径。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import {
  ReferenceGraphPanel,
  type ReferenceGraphStatus,
} from "../../src/components/ReferenceGraphPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC_A = { path: "/ws/a.md", name: "a.md" } as const;
const DOC_B = { path: "/ws/b.md", name: "b.md" } as const;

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

async function renderPanel(
  status: ReferenceGraphStatus,
  options: {
    readonly documents?: readonly { readonly path: string; readonly name: string }[];
    readonly errors?: readonly { readonly path: string }[];
    readonly onRetry?: () => void;
    readonly onSelectDocument?: (path: string) => void;
    readonly onOpenDocument?: (path: string) => void;
  } = {},
) {
  await act(async () =>
    root.render(
      createElement(ReferenceGraphPanel, {
        status,
        documents: options.documents ?? [],
        errors: options.errors ?? [],
        onRetry: options.onRetry ?? vi.fn(),
        onSelectDocument: options.onSelectDocument ?? vi.fn(),
        onOpenDocument: options.onOpenDocument ?? vi.fn(),
      }),
    ),
  );
  return container;
}

describe("ReferenceGraphPanel 状态渲染", () => {
  it("无工作区：说明先打开文件夹，且不出现重试按钮", async () => {
    const dom = await renderPanel("no-workspace");

    expect(dom.textContent).toContain(t("graph.noWorkspace"));
    expect(dom.textContent).toContain(t("graph.noWorkspaceHint"));
    expect(dom.querySelector("button")).toBeNull();
  });

  it("暂无引用与仍在扫描是两种可区分的状态", async () => {
    const empty = await renderPanel("empty");
    expect(empty.textContent).toContain(t("graph.empty"));
    expect(empty.textContent).toContain(t("graph.emptyHint"));
    expect(empty.textContent).not.toContain(t("graph.scanning"));

    const scanning = await renderPanel("scanning");
    expect(scanning.querySelector('[role="status"]')?.textContent).toContain(t("graph.scanning"));
    expect(scanning.textContent).not.toContain(t("graph.empty"));
  });

  it("读取失败：列出失败文件并可重试", async () => {
    const onRetry = vi.fn();
    const dom = await renderPanel("error", {
      errors: [{ path: "/ws/broken.md" }, { path: "/ws/notes/also-broken.md" }],
      onRetry,
    });

    expect(dom.querySelector('[role="alert"]')).not.toBeNull();
    expect(dom.textContent).toContain(t("graph.failedFiles"));
    expect(dom.textContent).toContain("broken.md");
    expect(dom.textContent).toContain("also-broken.md");

    const retry = dom.querySelector<HTMLButtonElement>("button");
    expect(retry?.textContent).toContain(t("graph.retry"));
    await act(async () => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("ready 但没有文档时降级为暂无引用，而不是空白面板", async () => {
    const dom = await renderPanel("ready", { documents: [] });

    expect(dom.textContent).toContain(t("graph.empty"));
  });
});

describe("ReferenceGraphPanel 交互", () => {
  it("单击展开关系、双击与打开按钮走打开正文，两条路径可区分", async () => {
    const onSelectDocument = vi.fn();
    const onOpenDocument = vi.fn();
    const dom = await renderPanel("ready", {
      documents: [DOC_A, DOC_B],
      onSelectDocument,
      onOpenDocument,
    });

    expect(dom.querySelector("ul")?.getAttribute("aria-label")).toBe(t("graph.listAria"));

    const rows = dom.querySelectorAll<HTMLButtonElement>("li > button:first-child");
    expect(rows).toHaveLength(2);

    await act(async () => rows[0]!.click());
    expect(onSelectDocument).toHaveBeenCalledWith(DOC_A.path);
    expect(onOpenDocument).not.toHaveBeenCalled();

    await act(async () => {
      rows[1]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onOpenDocument).toHaveBeenCalledWith(DOC_B.path);

    const openA = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("graph.openDocumentAria", { name: DOC_A.name })}"]`,
    );
    expect(openA?.title).toBe(t("graph.openDocument"));
    await act(async () => openA?.click());
    expect(onOpenDocument).toHaveBeenCalledWith(DOC_A.path);
    expect(onSelectDocument).toHaveBeenCalledTimes(1);
  });
});
