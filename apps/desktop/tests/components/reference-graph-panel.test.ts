// @vitest-environment jsdom
/**
 * @file reference-graph-panel.test.ts
 * @description 关系面板的渲染与交互契约：五种状态、模式切换、节点/边交互、键盘流程与设计令牌。
 *
 * 面板只消费宿主算好的 `{ status, documents, errors, view }`：状态必须靠文字区分，
 * 「展开关系」与「打开正文」必须是两条可区分路径，节点走 roving tabindex，
 * 边必须能列出每一处引用位置。夹具固定为 A→B、C→B、B→D、E 仅引用图片。
 */
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { extractMarkdownReferences } from "@md-editor/editor";
import {
  ReferenceGraphPanel,
  type ReferenceGraphDocument,
  type ReferenceGraphError,
  type ReferenceGraphStatus,
} from "../../src/components/ReferenceGraphPanel";
import { buildReferenceIndex } from "../../src/app/references/reference-index";
import {
  buildReferenceGraphView,
  type ReferenceGraphMode,
  type ReferenceGraphView,
} from "../../src/lib/reference-graph-view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORKSPACE_ROOT = "/ws";
const A = `${WORKSPACE_ROOT}/a.md`;
const B = `${WORKSPACE_ROOT}/b.md`;
const C = `${WORKSPACE_ROOT}/c.md`;
const D = `${WORKSPACE_ROOT}/d.md`;
const E = `${WORKSPACE_ROOT}/e.md`;

const WORKSPACE_FILES: Readonly<Record<string, string>> = {
  [A]: "[b](./b.md)",
  [B]: "[d](./d.md)",
  [C]: "[b](./b.md)",
  [D]: "# d\n\n没有引用。",
  [E]: "![pic](./pic.png)",
};

const index = buildReferenceIndex(
  Object.entries(WORKSPACE_FILES).map(([path, markdown]) => ({
    path,
    markdown,
    references: extractMarkdownReferences(markdown),
    source: "disk" as const,
  })),
  { workspaceRoot: WORKSPACE_ROOT },
);

const DOCUMENTS: readonly ReferenceGraphDocument[] = index.documents.map((document) => ({
  path: document.path,
  name: document.path.split("/").pop() ?? document.path,
}));

function createView(mode: ReferenceGraphMode, centerPath: string | null = A): ReferenceGraphView {
  return buildReferenceGraphView({ index, mode, centerPath, expandedPaths: [] });
}

const OVERVIEW_VIEW = createView("overview", null);
const LOCAL_VIEW = createView("local", A);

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

interface RenderOptions {
  readonly status?: ReferenceGraphStatus;
  readonly view?: ReferenceGraphView;
  readonly documents?: readonly ReferenceGraphDocument[];
  readonly errors?: readonly ReferenceGraphError[];
  readonly onRetry?: () => void;
  readonly onSelectDocument?: (path: string) => void;
  readonly onOpenDocument?: (path: string) => void;
  readonly onToggleMode?: (mode: ReferenceGraphMode) => void;
  readonly onSelectEdge?: (edge: ReferenceGraphView["edges"][number]) => void;
  readonly onOpenSourceLine?: ComponentProps<typeof ReferenceGraphPanel>["onOpenSourceLine"];
}

async function renderPanel(options: RenderOptions = {}): Promise<HTMLDivElement> {
  await act(async () =>
    root.render(
      createElement(ReferenceGraphPanel, {
        status: options.status ?? "ready",
        view: options.view ?? LOCAL_VIEW,
        documents: options.documents ?? DOCUMENTS,
        errors: options.errors ?? [],
        onRetry: options.onRetry ?? vi.fn(),
        onSelectDocument: options.onSelectDocument ?? vi.fn(),
        onOpenDocument: options.onOpenDocument ?? vi.fn(),
        onToggleMode: options.onToggleMode ?? vi.fn(),
        onSelectEdge: options.onSelectEdge,
        onOpenSourceLine: options.onOpenSourceLine,
      }),
    ),
  );
  return container;
}

function nodeElement(path: string): SVGGElement {
  const element = container.querySelector<SVGGElement>(`[data-graph-node="${path}"]`);
  if (!element) throw new Error(`missing graph node: ${path}`);
  return element;
}

function edgeButtons(): SVGPathElement[] {
  return [...container.querySelectorAll<SVGPathElement>("svg [role='button']")];
}

async function pressKey(target: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

describe("ReferenceGraphPanel 状态渲染", () => {
  it("无工作区：说明先打开文件夹，且不出现重试按钮", async () => {
    const dom = await renderPanel({ status: "no-workspace", documents: [], view: LOCAL_VIEW });

    expect(dom.textContent).toContain(t("graph.noWorkspace"));
    expect(dom.textContent).toContain(t("graph.noWorkspaceHint"));
    expect(dom.querySelector("button")).toBeNull();
  });

  it("暂无引用与仍在扫描是两种可区分的状态", async () => {
    const empty = await renderPanel({ status: "empty", documents: [] });
    expect(empty.textContent).toContain(t("graph.empty"));
    expect(empty.textContent).toContain(t("graph.emptyHint"));
    expect(empty.textContent).not.toContain(t("graph.scanning"));

    const scanning = await renderPanel({ status: "scanning" });
    expect(scanning.querySelector('[role="status"]')?.textContent).toContain(t("graph.scanning"));
    expect(scanning.textContent).not.toContain(t("graph.empty"));
  });

  it("读取失败：列出失败文件并可重试", async () => {
    const onRetry = vi.fn();
    const dom = await renderPanel({
      status: "error",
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

  it("ready 但没有文档或视图为空时降级为暂无引用，而不是空白面板", async () => {
    const noDocuments = await renderPanel({ documents: [], view: LOCAL_VIEW });
    expect(noDocuments.textContent).toContain(t("graph.empty"));

    const emptyView = await renderPanel({
      documents: DOCUMENTS,
      view: { mode: "local", centerPath: null, nodes: [], edges: [] },
    });
    expect(emptyView.textContent).toContain(t("graph.empty"));
  });

  it("总览渲染文件夹圆圈与文件夹名", async () => {
    const dom = await renderPanel({ view: OVERVIEW_VIEW });

    const circles = dom.querySelectorAll("svg circle");
    expect(circles.length).toBeGreaterThanOrEqual(1);
    expect(dom.textContent).toContain("ws");
  });

  it("ready：渲染关系列表画布，节点数与视图模型一致", async () => {
    const dom = await renderPanel({ view: OVERVIEW_VIEW });

    expect(dom.querySelector('[role="list"]')?.getAttribute("aria-label")).toBe(
      t("graph.listAria"),
    );
    expect(dom.querySelectorAll("[data-graph-node]")).toHaveLength(5);
    expect(edgeButtons()).toHaveLength(3);
  });
});

describe("ReferenceGraphPanel 视图模式", () => {
  it("两个模式按钮用 aria-pressed 表示当前视图，点击另一个回调 onToggleMode", async () => {
    const onToggleMode = vi.fn();
    const dom = await renderPanel({ view: LOCAL_VIEW, onToggleMode });

    const modeGroup = dom.querySelector<HTMLElement>(
      `[role='group'][aria-label='${t("graph.viewModeAria")}']`,
    );
    const buttons = [...(modeGroup?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    expect(buttons.map((button) => button.textContent)).toEqual([
      t("graph.overview"),
      t("graph.localGraph"),
    ]);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => buttons[0]?.click());
    expect(onToggleMode).toHaveBeenCalledWith("overview");
  });
});

describe("ReferenceGraphPanel 节点交互", () => {
  it("单击展开关系、双击与「打开文档」按钮走打开正文", async () => {
    const onSelectDocument = vi.fn();
    const onOpenDocument = vi.fn();
    await renderPanel({ view: LOCAL_VIEW, onSelectDocument, onOpenDocument });

    await act(async () => {
      nodeElement(B).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onSelectDocument).toHaveBeenCalledWith(B);
    expect(onOpenDocument).not.toHaveBeenCalled();

    await act(async () => {
      nodeElement(B).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onOpenDocument).toHaveBeenCalledWith(B);
  });

  it("悬停或右键都唤出独立的「打开文档」按钮", async () => {
    const onOpenDocument = vi.fn();
    const dom = await renderPanel({ view: LOCAL_VIEW, onOpenDocument });

    expect(dom.querySelector(`button[title="${t("graph.openDocument")}"]`)).toBeNull();

    await act(async () => {
      nodeElement(B).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const hoverButton = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("graph.openDocumentAria", { name: "b.md" })}"]`,
    );
    expect(hoverButton).not.toBeNull();

    await act(async () => hoverButton?.click());
    expect(onOpenDocument).toHaveBeenCalledWith(B);

    // 光标从节点移到按钮上时按钮不能消失（relatedTarget 仍在画布内）：离开整张画布才收起。
    await act(async () => {
      nodeElement(B).dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: hoverButton }),
      );
    });
    expect(
      dom.querySelector(`button[aria-label="${t("graph.openDocumentAria", { name: "b.md" })}"]`),
    ).not.toBeNull();

    await act(async () => {
      dom
        .querySelector('[role="list"]')!
        .dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(dom.querySelector(`button[title="${t("graph.openDocument")}"]`)).toBeNull();

    onOpenDocument.mockClear();
    await act(async () => {
      nodeElement(B).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    const contextButton = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("graph.openDocumentAria", { name: "b.md" })}"]`,
    );
    expect(contextButton).not.toBeNull();
    await act(async () => contextButton?.click());
    expect(onOpenDocument).toHaveBeenCalledWith(B);
  });

  it("roving tabindex：同一时刻只有一个节点在 Tab 序列里，方向键在相邻节点间移动", async () => {
    await renderPanel({ view: LOCAL_VIEW });

    expect(container.querySelectorAll('[data-graph-node][tabindex="0"]')).toHaveLength(1);
    expect(nodeElement(A).getAttribute("tabindex")).toBe("0");

    // A 是中心，A→B 是出链：分层布局把 B 放在右边，ArrowRight 应当移到 B。
    await pressKey(nodeElement(A), "ArrowRight");

    expect(nodeElement(B).getAttribute("tabindex")).toBe("0");
    expect(nodeElement(A).getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(nodeElement(B));
  });

  it("Cmd/Ctrl+滚轮与触控板捏合缩放，普通滚轮保持滚动", async () => {
    await renderPanel({ view: OVERVIEW_VIEW });
    const list = container.querySelector<HTMLElement>('[role="list"]')!;
    expect(list.dataset.graphZoom).toBe("1.000");

    // 普通滚轮不拦截：仍交给容器滚动。
    await act(async () => {
      list.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }));
    });
    expect(list.dataset.graphZoom).toBe("1.000");

    // 触控板捏合在浏览器里等价于 ctrl+wheel。
    await act(async () => {
      list.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    const zoomedIn = Number(list.dataset.graphZoom);
    expect(zoomedIn).toBeGreaterThan(1);

    // Cmd+滚轮（macOS 鼠标手势）走同一条路径。
    await act(async () => {
      list.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 240, metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(Number(list.dataset.graphZoom)).toBeLessThan(zoomedIn);
  });

  it("隐藏滚动条，并可拖拽空白处平移视口", async () => {
    await renderPanel({ view: OVERVIEW_VIEW });
    const list = container.querySelector<HTMLElement>('[role="list"]')!;
    // 滚动条只是隐藏，滚轮与键盘滚动仍然可用：内容层尺寸不变。
    expect(list.className).toContain("[scrollbar-width:none]");
    expect(list.className).toContain("[&::-webkit-scrollbar]:hidden");
    expect(list.className).toContain("cursor-grab");

    list.scrollLeft = 30;
    list.scrollTop = 20;
    await act(async () => {
      list.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 200 }),
      );
    });
    expect(list.className).toContain("cursor-grabbing");

    await act(async () => {
      list.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 150, clientY: 170 }),
      );
    });
    expect(list.scrollLeft).toBe(80);
    expect(list.scrollTop).toBe(50);

    await act(async () => list.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })));
    expect(list.className).toContain("cursor-grab");
  });

  it("从节点上起手不会平移，单击仍然是展开关系", async () => {
    const onSelectDocument = vi.fn();
    await renderPanel({ view: OVERVIEW_VIEW, onSelectDocument });
    const list = container.querySelector<HTMLElement>('[role="list"]')!;
    list.scrollLeft = 30;

    await act(async () => {
      nodeElement(A).dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 200 }),
      );
    });
    await act(async () => {
      nodeElement(A).dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 120, clientY: 160 }),
      );
    });
    expect(list.scrollLeft).toBe(30);
    await act(async () => {
      nodeElement(A).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onSelectDocument).toHaveBeenCalledWith(A);
  });

  it("Enter 展开、Mod+Enter 打开正文、Escape 回到中心，并播报展开结果", async () => {
    const onSelectDocument = vi.fn();
    const onOpenDocument = vi.fn();
    await renderPanel({ view: LOCAL_VIEW, onSelectDocument, onOpenDocument });

    await pressKey(nodeElement(B), "Enter");
    expect(onSelectDocument).toHaveBeenCalledWith(B);
    expect(onOpenDocument).not.toHaveBeenCalled();

    const live = container.querySelector('[role="status"][aria-live="polite"]');
    expect(live?.textContent).toBe(t("graph.expandedAnnounce", { name: "b.md" }));

    await pressKey(nodeElement(B), "Enter", { metaKey: true });
    expect(onOpenDocument).toHaveBeenCalledWith(B);

    await pressKey(nodeElement(B), "Escape");
    expect(document.activeElement).toBe(nodeElement(A));
  });

  it("总览里 Enter 播报切换到局部图，而不是「已展开」", async () => {
    await renderPanel({ view: OVERVIEW_VIEW });

    await pressKey(nodeElement(C), "Enter");

    const live = container.querySelector('[role="status"][aria-live="polite"]');
    expect(live?.textContent).toBe(t("graph.localGraphAnnounce", { name: "c.md" }));
  });
});

describe("ReferenceGraphPanel 边交互", () => {
  it("点击边弹出引用位置列表，可跳到源文档并关闭", async () => {
    const onSelectEdge = vi.fn();
    const onOpenDocument = vi.fn();
    const dom = await renderPanel({ view: LOCAL_VIEW, onSelectEdge, onOpenDocument });

    const [edgeButton] = edgeButtons();
    expect(edgeButton).toBeDefined();
    await act(async () => edgeButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onSelectEdge).toHaveBeenCalledTimes(1);

    const dialog = dom.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe(t("graph.referenceLocations"));
    expect(dialog?.textContent).toContain("a.md");
    expect(dialog?.textContent).toContain("./b.md");

    const row = dialog?.querySelector<HTMLButtonElement>("ul button");
    await act(async () => row?.click());
    expect(onOpenDocument).toHaveBeenCalledWith(A);

    const close = dialog?.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("graph.closeLocationsAria")}"]`,
    );
    await act(async () => close?.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("位置列表按 locations 逐条渲染，Esc 可关闭", async () => {
    const duplicateIndex = buildReferenceIndex(
      [
        {
          path: A,
          markdown: "[b](./b.md) 与 [b 再来](./b.md)",
          references: extractMarkdownReferences("[b](./b.md) 与 [b 再来](./b.md)"),
          source: "disk" as const,
        },
        { path: B, markdown: "# b", references: [], source: "disk" as const },
      ],
      { workspaceRoot: WORKSPACE_ROOT },
    );
    const view = buildReferenceGraphView({ index: duplicateIndex, mode: "overview" });
    const dom = await renderPanel({ view });

    const edgeButton = edgeButtons()[0];
    await act(async () => edgeButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    const rows = dom.querySelectorAll('[role="dialog"] ul li');
    expect(rows).toHaveLength(2);

    await pressKey(dom.querySelector('[role="dialog"]')!, "Escape");
    expect(dom.querySelector('[role="dialog"]')).toBeNull();
  });

  it("键盘可以打开边的引用位置列表", async () => {
    const dom = await renderPanel({ view: LOCAL_VIEW });

    await pressKey(edgeButtons()[0]!, "Enter");

    expect(dom.querySelector('[role="dialog"]')).not.toBeNull();
    expect(dom.querySelector('[role="dialog"]')?.textContent).toContain(
      t("graph.referenceLocations"),
    );
  });
});

describe("ReferenceGraphPanel 设计令牌", () => {
  const ALLOWED_PAINT = /^(none|transparent|currentColor|var\(--theme-[a-z-]+\))$/;

  it("只用 --theme-* 令牌：没有模糊、渐变与硬编码颜色", async () => {
    const dom = await renderPanel({ view: OVERVIEW_VIEW });
    await act(async () => {
      nodeElement(A).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await act(async () =>
      edgeButtons()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );

    for (const element of dom.querySelectorAll("*")) {
      const className = element.getAttribute("class") ?? "";
      expect(className).not.toContain("backdrop-blur");
      expect(className).not.toContain("gradient");
      expect(className).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(className).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/);

      for (const attribute of ["fill", "stroke"]) {
        const value = element.getAttribute(attribute);
        if (value === null) continue;
        expect(value).toMatch(ALLOWED_PAINT);
      }

      const style = element.getAttribute("style") ?? "";
      expect(style).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(style).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/);
    }
  });

  it("列出同一文档的两处引用时按行号区分，并跳到指定行", async () => {
    const markdown = "[b](./b.md)\n\n再次 [b](./b.md)\n";
    const references = extractMarkdownReferences(markdown);
    const lineNumbers: number[] = [];
    let line = 1;
    let scannedTo = 0;
    for (const reference of references) {
      const limit = Math.min(reference.sourceRange.from, markdown.length);
      for (let cursor = scannedTo; cursor < limit; cursor += 1) {
        if (markdown.charCodeAt(cursor) === 10) line += 1;
      }
      scannedTo = Math.max(scannedTo, limit);
      lineNumbers.push(line);
    }
    const twiceIndex = buildReferenceIndex(
      [
        { path: A, markdown, references, referenceLines: lineNumbers, source: "disk" },
        { path: B, markdown: "# b\n", references: [], source: "disk" },
      ],
      { workspaceRoot: WORKSPACE_ROOT },
    );
    const onOpenSourceLine = vi.fn();
    await renderPanel({
      view: buildReferenceGraphView({
        index: twiceIndex,
        mode: "local",
        centerPath: A,
        expandedPaths: [],
      }),
      onOpenSourceLine,
    });

    const edge = edgeButtons()[0];
    if (!edge) throw new Error("missing edge button");
    await act(async () => edge.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    const rows = [...container.querySelectorAll<HTMLButtonElement>("ul li button")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("1");
    expect(rows[1]?.textContent).toContain("3");

    await act(async () => rows[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onOpenSourceLine).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePath: A, line: 3 }),
    );
  });

  it("总览里方向键能离开孤立节点，走到其他分量", async () => {
    // E 只引用图片，是孤立节点；从 E 上按方向键必须能到达别处，否则键盘用户被卡住。
    await renderPanel({ view: OVERVIEW_VIEW, documents: DOCUMENTS });
    const isolated = nodeElement(E);
    await act(async () => isolated.focus());

    // 方向由聚类布局决定，逐个方向试到焦点真的离开 E 为止。
    const nodePaths = [A, B, C, D, E];
    let active = document.activeElement as SVGGElement | null;
    for (const key of ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"]) {
      await act(async () => {
        isolated.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
      active = document.activeElement as SVGGElement | null;
      if (active?.dataset.graphNode && active.dataset.graphNode !== E) break;
    }
    // 焦点必须落在视图里的另一个真实节点上，而不是停在 E 或丢失成 body。
    expect(active?.dataset.graphNode).toBeDefined();
    expect(active?.dataset.graphNode).not.toBe(E);
    expect(nodePaths).toContain(active?.dataset.graphNode);
    expect(active?.getAttribute("tabindex")).toBe("0");
  });

  it("引用位置浮层跟随视图刷新，不会停在旧行号", async () => {
    const firstMarkdown = "[b](./b.md)\n";
    const secondMarkdown = "\n\n[b](./b.md)\n";
    const build = (markdown: string) => {
      const references = extractMarkdownReferences(markdown);
      const lines = references.map(
        (reference) => markdown.slice(0, reference.sourceRange.from).split(/\r\n|\r|\n/u).length,
      );
      const localIndex = buildReferenceIndex(
        [
          { path: A, markdown, references, referenceLines: lines, source: "disk" },
          { path: B, markdown: "# b\n", references: [], source: "disk" },
        ],
        { workspaceRoot: WORKSPACE_ROOT },
      );
      return buildReferenceGraphView({
        index: localIndex,
        mode: "local",
        centerPath: A,
        expandedPaths: [],
      });
    };

    await renderPanel({ view: build(firstMarkdown) });
    const edge = edgeButtons()[0]!;
    await act(async () => edge.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(container.querySelector("ul li button")?.textContent).toContain("第 1 行");

    // 正文插入了两个空行：浮层仍打开，但必须显示新的行号。
    await act(async () =>
      root.render(
        createElement(ReferenceGraphPanel, {
          status: "ready",
          view: build(secondMarkdown),
          documents: DOCUMENTS,
          errors: [],
          onRetry: vi.fn(),
          onSelectDocument: vi.fn(),
          onOpenDocument: vi.fn(),
          onToggleMode: vi.fn(),
        }),
      ),
    );
    expect(container.querySelector("ul li button")?.textContent).toContain("第 3 行");
  });
});
