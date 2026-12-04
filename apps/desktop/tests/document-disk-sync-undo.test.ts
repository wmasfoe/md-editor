/**
 * @file document-disk-sync-undo.test.ts
 * @description
 * 「跟随磁盘变更」落在真实编辑器状态上的验收：外部刷新/安全合并**不能**动撤销栈。
 *
 * 覆盖 review 的 blocker：旧实现走 `replaceDocument(replaceIntent: "same")`，渲染层据此
 * 安装文档边界、重建 CodeMirror 的 `EditorState` —— 内容对了，但用户的历史没了
 * （Cmd+Z 既回不到自己刚打的字，也救不回被外部合并覆盖的草稿）。
 *
 * 本测走**生产入口** `reconcileExternalDiskChange`，并接真的 `DocumentState` + 真的渲染器
 * 状态（`createRendererTestHarness` 用 state-backed 视图，不需要 DOM），因此断言的是
 * 「核心契约 → 渲染层事务 → CodeMirror 历史」整条链路，而不是某个中间层的形状。
 *
 * 边界说明：这里不是 Tauri 端到端运行，磁盘是假端口；真实落盘/监听由 Rust 侧测试与
 * 手动验收覆盖。
 */

import { beforeEach, describe, expect, it } from "vitest";
import { createDocumentState, type DocumentState } from "@md-editor/core";
import type { CodeMirrorRenderer } from "@md-editor/editor";
import { createRendererTestHarness, type RendererTestHarness } from "@md-editor/editor/testing";
import {
  adoptOpenedDocument,
  reconcileExternalDiskChange,
  resetDocumentDiskSyncState,
  type DocumentDiskSyncPorts,
  type ExternalConflictReview,
} from "../src/app/controller/document-disk-sync";
import type { DocumentDiskSnapshot } from "../src/types";

const FILE = "/notes/post.md";
const BASE = "# Post\n\nalpha\n\nbeta\n";
const DISK = "# Post\n\nalpha\n\nbeta (disk)\n";
const MERGED = "# Post\n\nalpha (draft)\n\nbeta (disk)\n";

interface EditorHarness {
  readonly document: DocumentState;
  readonly editor: RendererTestHarness;
  readonly ports: DocumentDiskSyncPorts;
  readonly reviews: ExternalConflictReview[];
}

function diskSnapshot(markdown: string, version = "sha256:disk"): DocumentDiskSnapshot {
  return { filePath: FILE, markdown, version };
}

/**
 * 真实文档状态机 + 真实渲染器状态，按 bridge 的接法连起来：
 * 核心跃迁 → `renderer.sync`，编辑器本地变更 → `applyEditorChange`。
 */
function harness(
  disk: DocumentDiskSnapshot | null,
  base = BASE,
  readDisk?: (filePath: string) => Promise<DocumentDiskSnapshot | null>,
): EditorHarness {
  const document = createDocumentState({
    markdown: base,
    savedMarkdown: base,
    filePath: FILE,
  });
  const reviews: ExternalConflictReview[] = [];
  let openReview: ExternalConflictReview | null = null;
  let renderer: CodeMirrorRenderer | null = null;
  document.subscribeTransitions((event) => {
    if (renderer === null) {
      throw new Error("The renderer must exist before transitions are delivered.");
    }
    renderer.sync(event);
  });
  const editor = createRendererTestHarness({
    initialSnapshot: document.getSnapshot(),
    onEditorChange(change) {
      const result = document.applyEditorChange(change.markdown, change.origin);
      if (result.status !== "applied" && result.status !== "noop") {
        throw new Error(`Local editor change did not commit: ${result.status}`);
      }
    },
  });
  renderer = editor.renderer;
  return {
    document,
    editor,
    reviews,
    ports: {
      document,
      readDisk: readDisk ?? (async () => disk),
      isSaveInFlight: () => false,
      openConflictReview: (review) => {
        reviews.push(review);
        openReview = review;
      },
      // 这里只关心撤销栈；审阅窗口的关闭/重开语义由
      // tests/app/controller/external-conflict-review-lifecycle.test.ts 覆盖。
      closeConflictReview: () => {
        openReview = null;
      },
      currentConflictReview: () => openReview,
    },
  };
}

/** 在 `base` 里把第一处 `needle` 替换成 `replacement`（模拟用户打字）。 */
function typeOver(
  editor: RendererTestHarness,
  markdown: string,
  needle: string,
  replacement: string,
) {
  const at = markdown.indexOf(needle);
  if (at < 0) throw new Error(`Fixture is missing ${needle}`);
  editor.typeAsUser(at, at + needle.length, replacement);
}

beforeEach(() => {
  resetDocumentDiskSyncState();
});

describe("external disk merges keep the editor's undo stack", () => {
  it("merges a disjoint disk edit and lets undo revert only the local edit", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASE, version: "sha256:open" });
    const test = harness(diskSnapshot(DISK));
    typeOver(test.editor, BASE, "alpha", "alpha (draft)");
    test.editor.setScrollTop(160);
    const before = test.editor.probe();
    expect(before.undoDepth).toBe(1);

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "merged", filePath: FILE });
    const snapshot = test.document.getSnapshot();
    expect(snapshot.markdown).toBe(MERGED);
    // 磁盘基线在**同一次**提交里前进：剩下未落盘的部分仍是草稿。
    expect(snapshot.savedMarkdown).toBe(DISK);
    expect(snapshot.isDirty).toBe(true);
    // 同一篇文档：代际不变 ⇒ 未完成的保存/AI/MCP 依据不被无谓作废。
    expect(snapshot.documentGeneration).toBe(before.documentGeneration);

    const after = test.editor.probe();
    expect(after.markdown).toBe(MERGED);
    // 关键：没有重建 EditorState（旧实现会 stateReplacementCount + 1、undoDepth 归零）。
    expect(after.stateEpochId).toBe(before.stateEpochId);
    expect(after.stateReplacementCount).toBe(0);
    expect(after.explicitStateCreationCount).toBe(before.explicitStateCreationCount);
    expect(after.undoDepth).toBe(1);
    expect(after.scrollTop).toBe(160);

    // 撤销只回退用户自己打的字；磁盘改动原样留在文档里。
    expect(test.editor.undo()).toBe(true);
    expect(test.editor.probe().markdown).toBe(DISK);
    expect(test.document.getSnapshot()).toMatchObject({ markdown: DISK, isDirty: false });
    expect(test.editor.redo()).toBe(true);
    expect(test.editor.probe().markdown).toBe(MERGED);
  });

  it("keeps undo correct when several disk hunks shift the local edit", async () => {
    const base = "# Title\n\nintro\n\nalpha\n\nbeta\n";
    const disk = "# Title (disk)\n\ndisk intro line\n\nintro\n\nalpha\n\nbeta (disk)\n";
    const merged = "# Title (disk)\n\ndisk intro line\n\nintro\n\nalpha (draft)\n\nbeta (disk)\n";
    adoptOpenedDocument({ filePath: FILE, markdown: base, version: "sha256:open" });
    const test = harness(diskSnapshot(disk), base);
    typeOver(test.editor, base, "alpha", "alpha (draft)");

    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "merged",
      filePath: FILE,
    });
    expect(test.document.getSnapshot()).toMatchObject({ markdown: merged, savedMarkdown: disk });

    // 磁盘改动在用户编辑**之前**插入了内容：局部编辑的位置整体后移，撤销仍要命中它。
    expect(test.editor.undo()).toBe(true);
    expect(test.editor.probe().markdown).toBe(disk);
    expect(test.editor.redo()).toBe(true);
    expect(test.editor.probe().markdown).toBe(merged);
  });

  it("loses nothing when the user types during the disk read", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASE, version: "sha256:open" });
    let typed = false;
    const test = harness(diskSnapshot(DISK), BASE, async () => {
      if (!typed) {
        typed = true;
        // 读取在途时用户继续打字：这一轮核对必须基于**最新**草稿。
        typeOver(test.editor, BASE, "alpha", "alpha (draft)");
      }
      return diskSnapshot(DISK);
    });

    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "merged",
      filePath: FILE,
    });

    const snapshot = test.document.getSnapshot();
    expect(snapshot.markdown).toBe(MERGED);
    expect(snapshot.savedMarkdown).toBe(DISK);
    expect(snapshot.isDirty).toBe(true);
    expect(test.editor.probe().undoDepth).toBe(1);
    expect(test.editor.undo()).toBe(true);
    expect(test.editor.probe().markdown).toBe(DISK);
  });

  it("refreshes a clean buffer without creating a new editor state", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASE, version: "sha256:open" });
    const test = harness(diskSnapshot(DISK));
    const before = test.editor.probe();

    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "refreshed",
      filePath: FILE,
    });

    const snapshot = test.document.getSnapshot();
    expect(snapshot).toMatchObject({ markdown: DISK, savedMarkdown: DISK, isDirty: false });
    expect(snapshot.documentGeneration).toBe(before.documentGeneration);
    const after = test.editor.probe();
    expect(after.markdown).toBe(DISK);
    expect(after.stateEpochId).toBe(before.stateEpochId);
    expect(after.stateReplacementCount).toBe(0);
  });
});
