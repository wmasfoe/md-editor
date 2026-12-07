// @vitest-environment jsdom
/**
 * @file reference-graph-surface.test.ts
 * @description 主编辑区图谱的接线：惰性索引、总览/局部交互、状态保留与退出路径。
 *
 * 这里用真实的视图 store 和真实的 `buildReferenceGraphView`，只替身索引与文件树：
 * 面板与画布的行为由 `reference-graph-panel.test.ts` 覆盖，本文件锁定「宿主把两者拼起来」的部分。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { t } from "@md-editor/i18n";
import {
  ReferenceGraphSurface,
  type ReferenceGraphSurfaceProps,
} from "../../src/components/ReferenceGraphPanel/ReferenceGraphSurface";
import { buildReferenceIndex } from "../../src/app/references/reference-index";
import { extractMarkdownReferences } from "@md-editor/editor";
import { runtime } from "../../src/app/runtime/editor-runtime";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import { useReferenceGraphStore } from "../../src/app/stores/reference-graph-store";
import type {
  ReferenceIndexStore,
  ReferenceIndexStoreState,
} from "../../src/app/stores/reference-index-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORKSPACE_ROOT = "/ws";
const A = `${WORKSPACE_ROOT}/a.md`;
const B = `${WORKSPACE_ROOT}/b.md`;
const C = `${WORKSPACE_ROOT}/c.md`;
const D = `${WORKSPACE_ROOT}/d.md`;

const FILES: Readonly<Record<string, string>> = {
  [A]: "[b](./b.md)",
  [B]: "[d](./d.md)",
  [C]: "[b](./b.md)",
  [D]: "# d",
};

const INDEX = buildReferenceIndex(
  Object.entries(FILES).map(([path, markdown]) => ({
    path,
    markdown,
    references: extractMarkdownReferences(markdown),
    source: "disk" as const,
  })),
  { workspaceRoot: WORKSPACE_ROOT },
);

function createIndexStore(): ReferenceIndexStore {
  return create<ReferenceIndexStoreState>()(() => ({
    status: "ready",
    workspaceRoot: WORKSPACE_ROOT,
    documents: INDEX.documents,
    forward: INDEX.forward,
    reverse: INDEX.reverse,
    attachments: INDEX.attachments,
    unresolved: INDEX.unresolved,
    errors: [],
    start: vi.fn(async () => {}),
    retry: vi.fn(async () => {}),
    handleDocumentChanged: vi.fn(async () => {}),
    dispose: vi.fn(),
  }));
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useFileTreeStore.setState({
    folder: {
      rootPath: WORKSPACE_ROOT,
      rootName: "ws",
      tree: { kind: "directory", name: "ws", path: WORKSPACE_ROOT, children: [] },
    },
  });
  useReferenceGraphStore.setState({
    isOpen: true,
    mode: "overview",
    centerPath: null,
    expandedPaths: [],
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  useFileTreeStore.setState({ folder: null });
  useReferenceGraphStore.setState({
    isOpen: false,
    mode: "overview",
    centerPath: null,
    expandedPaths: [],
  });
  runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "reference-graph-surface.test.reset" },
  );
});

function node(path: string): SVGGElement {
  const element = container.querySelector<SVGGElement>(`[data-graph-node="${path}"]`);
  if (!element) throw new Error(`missing graph node: ${path}`);
  return element;
}

function nodePaths(): string[] {
  return [...container.querySelectorAll<SVGGElement>("[data-graph-node]")].map(
    (element) => element.dataset.graphNode ?? "",
  );
}

async function renderSurface(
  indexStore: ReferenceIndexStore,
  overrides: Partial<ReferenceGraphSurfaceProps> = {},
): Promise<ReferenceGraphSurfaceProps> {
  const props: ReferenceGraphSurfaceProps = {
    indexStore,
    onOpenDocument: vi.fn(),
    onOpenSourceLine: vi.fn(),
    onReturn: vi.fn(),
    ...overrides,
  };
  await act(async () =>
    root.render(
      createElement(ReferenceGraphSurface, {
        ...props,
        onOpenDocument: props.onOpenDocument,
      }),
    ),
  );
  return props;
}

describe("ReferenceGraphSurface", () => {
  it("starts the workspace index on first mount and renders the overview", async () => {
    const indexStore = createIndexStore();
    await renderSurface(indexStore);

    expect(indexStore.getState().start).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="region"]')?.getAttribute("aria-label")).toBe(
      t("graph.surfaceAria"),
    );
    expect(nodePaths()).toHaveLength(4);
  });

  it("opens centered on the active document by default", async () => {
    runtime.document.replaceDocument(
      { markdown: "", savedMarkdown: "", filePath: A },
      { kind: "command", commandId: "reference-graph-surface.test.active" },
    );
    const indexStore = createIndexStore();
    await renderSurface(indexStore);

    expect(useReferenceGraphStore.getState()).toMatchObject({
      mode: "local",
      centerPath: A,
    });
    expect(nodePaths()).toEqual([A, B]);
  });

  it("centers the graph on overview click and expands a node in the local view", async () => {
    const indexStore = createIndexStore();
    await renderSurface(indexStore);

    await act(async () => {
      node(A).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(useReferenceGraphStore.getState()).toMatchObject({
      mode: "local",
      centerPath: A,
      expandedPaths: [],
    });
    expect(nodePaths()).toEqual([A, B]);

    await act(async () => {
      node(B).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(useReferenceGraphStore.getState().expandedPaths).toEqual([B]);
    expect(nodePaths()).toEqual([A, B, C, D]);
  });

  it("switching back to overview clears the center but keeps the mode controls working", async () => {
    const indexStore = createIndexStore();
    useReferenceGraphStore.setState({ mode: "local", centerPath: A });
    await renderSurface(indexStore);

    const overview = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === t("graph.overview"),
    );
    await act(async () => overview?.click());

    expect(useReferenceGraphStore.getState()).toMatchObject({
      mode: "overview",
      centerPath: null,
    });
    expect(nodePaths()).toHaveLength(4);
  });

  it("preserves the local view when the surface is unmounted and opened again", async () => {
    const indexStore = createIndexStore();
    useReferenceGraphStore.setState({ mode: "local", centerPath: A, expandedPaths: [B] });
    await renderSurface(indexStore);
    expect(nodePaths()).toEqual([A, B, C, D]);

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderSurface(indexStore);

    expect(nodePaths()).toEqual([A, B, C, D]);
  });

  it("opens the centered document from the bottom action", async () => {
    const indexStore = createIndexStore();
    useReferenceGraphStore.setState({ mode: "local", centerPath: B });
    const onOpenDocument = vi.fn();
    await renderSurface(indexStore, { onOpenDocument });

    const openCentered = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === t("graph.openCentered", { name: "b.md" }),
    );
    expect(openCentered).toBeDefined();
    await act(async () => openCentered?.click());
    expect(onOpenDocument).toHaveBeenCalledWith(B);
  });

  it("returns to the document on Escape from outside the canvas", async () => {
    const indexStore = createIndexStore();
    const onReturn = vi.fn();
    await renderSurface(indexStore, { onReturn });

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it("provides its own exit bar when the platform has no in-app title bar", async () => {
    const indexStore = createIndexStore();
    const onReturn = vi.fn();
    await renderSurface(indexStore, { onReturn, showHeader: true });

    const back = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === t("graph.backToDocument"),
    );
    expect(back).toBeDefined();
    await act(async () => back?.click());
    expect(onReturn).toHaveBeenCalledTimes(1);
  });
});
