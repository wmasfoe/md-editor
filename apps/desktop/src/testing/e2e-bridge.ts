import {
  switchEditorModeSafely,
  type DocumentReplaceIntent,
  type EditorMode,
} from "@md-editor/core";
import type {
  CodeMirrorEditorExternalEditResult,
  CodeMirrorEditorPorts,
  SuggestionInput,
} from "@md-editor/editor";
import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import { prepareDesktopImageInsertion } from "@md-editor/editor/internals";
import type { RuntimeFileService } from "@md-editor/file-system";
import type { UpdateStatus } from "../app/settings/app-settings";
import { setE2eUpdateStatusOverride } from "../app/updates/e2e-update-status";
import { installDictationTestBridge } from "../dictation/platform";
import { createDictationE2eHarness, type DictationE2eApi } from "./dictation-e2e";
import type { DesktopEditorActions } from "../app/context/DesktopEditorActionsContext";
import { selectAllInWebview } from "../desktop/menu-events";
import { runtime } from "../app/runtime/editor-runtime";
import { documentDiskBaseline } from "../app/controller/document-disk-sync";
import { historyStore } from "../app/controller/session-controller";
import { getWorkspaceSession } from "../app/runtime/workspace-operations";
import { pasteImageInput, type PasteImageRuntime } from "../lib/paste-image";
import { useAiActivityStore } from "../app/ai/ai-activity-store";
import { getModeMenuChecks } from "../app/stores/mode-menu-store";
import { useDocumentUiStore } from "../app/stores/document-ui-store";
import { useFileTreeStore } from "../app/stores/file-tree-store";
import { useToastStore } from "../app/stores/toast-store";
import { getS1CapabilityInventory } from "../app/s1-capability-inventory";
import {
  enqueueE2eSaveBehavior,
  getE2ePlatformDiagnostics,
  holdE2eTreeCreateReceipt,
  holdE2eTreeRenameReceipt,
  readE2eMarkdown,
  releaseE2eTreeCreateReceipt,
  releaseE2eTreeRenameReceipt,
  setE2eFolderEmpty,
  setE2eWorkspaceEmptyDirectories,
  setE2eWorkspaceFiles,
  setE2eWorkspaceRoot,
  type E2eSaveBehavior,
} from "./e2e-platform";

export interface EditorE2eDiagnostics {
  readonly cmEditorCount: number;
  readonly proseMirrorCount: number;
  readonly renderer: ReturnType<typeof inspectCodeMirrorEditorForTesting> | null;
  readonly snapshot: ReturnType<typeof runtime.document.getSnapshot>;
  readonly diskBaseline: ReturnType<typeof documentDiskBaseline>;
  readonly transitionCounts: Readonly<Record<string, number>>;
  readonly platform: ReturnType<typeof getE2ePlatformDiagnostics>;
  readonly workspaceSession: ReturnType<typeof getWorkspaceSession>;
}

export interface EditorE2eBridge {
  readonly version: 2;
  readonly capabilities: ReturnType<typeof getS1CapabilityInventory>;
  getDiagnostics(): EditorE2eDiagnostics;
  openFixture(path: string): Promise<void>;
  openFolder(): Promise<void>;
  setFolderEmpty(empty: boolean): void;
  /** 模拟 AI 后台工作开始/结束（仅 e2e）：驱动标题栏活动指示灯。 */
  setAiActivity(active: boolean): void;
  setWorkspaceFiles(documents: Readonly<Record<string, string>>): void;
  setWorkspaceRoot(rootPath: string): void;
  setWorkspaceEmptyDirectories(paths: readonly string[]): void;
  /** 仅 e2e：手动触发一次当前工作区刷新（等价于目录监听/保存后的重新扫描）。 */
  refreshFolder(): Promise<void>;
  holdTreeCreateReceipt(): void;
  releaseTreeCreateReceipt(): void;
  holdTreeRenameReceipt(): void;
  releaseTreeRenameReceipt(): void;
  replaceDocument(
    markdown: string,
    filePath?: string | null,
    mode?: EditorMode,
    replaceIntent?: DocumentReplaceIntent,
  ): void;
  createNewDocument(): Promise<void>;
  dispatchCommand(id: string): Promise<void>;
  selectAllFromMenu(): void;
  setMode(mode: EditorMode): Promise<void>;
  applyExternalEdit(
    markdown: string,
  ): CodeMirrorEditorExternalEditResult | { readonly status: "unavailable" };
  pasteImage(
    file: File,
    storageProvider: NonNullable<PasteImageRuntime["storageProvider"]>,
  ): Promise<void>;
  setCompositionActive(active: boolean): void;
  /** S1(b)：读取最近一次菜单勾选态请求（镜像可验证性 seam） */
  getModeMenuChecks(): { focus: boolean; typewriter: boolean };
  triggerParentRerender(): void;
  setAssetPreviewVisible(visible: boolean): void;
  /** 程序化设置编辑器选区(renderer 标准端口,自带焦点;E2E 定位不依赖点击时序) */
  setSelection(from: number, to: number): void;
  /** 经 renderer.undo() → controller → executeViewHistory 路径执行一次撤销（E2E 集成断言用） */
  undo(): boolean;
  /** 注入建议队列（宿主自管展示文案与来源映射）。 */
  showSuggestion(suggestion: SuggestionInput): void;
  /** 当前建议项的宿主展示徽标列表。 */
  getSuggestionBadges(): readonly (string | undefined)[];
  /**
   * 程序化切换「行内格式标记源码」开关（renderer 标准端口）。
   *
   * 只驱动渲染器端口，不改宿主设置：属性→端口这段接线由 desktop 单测
   * `editor-adapter-wiring.test.ts` 覆盖，这里只验证渲染器侧的显隐行为。
   */
  setInlineStyleMarkers(enabled: boolean): void;
  /** 程序化滚动至指定行(renderer 标准端口,支持自动选中与聚焦) */
  scrollToLine(
    line: number,
    options?: { readonly select?: boolean; readonly focus?: boolean },
  ): boolean;
  save(forceDialog?: boolean): Promise<void>;
  enqueueSaveBehavior(behavior: E2eSaveBehavior): void;
  readPersistedMarkdown(path: string): string | null;
  readManualSaveHistory(path: string): Promise<readonly (string | null)[]>;
  /** 注入/清除「有可用更新」等状态（仅 e2e 构建），用于验证标题栏更新入口 */
  setUpdateStatusOverride(status: UpdateStatus | null): void;
  /** 仅 e2e：模拟 macOS 听写原生通道与权限状态（不触碰真实麦克风）。 */
  readonly dictation: DictationE2eApi;
}

export interface EditorE2eCallbacks {
  readonly onDesktopActionsChange: (actions: DesktopEditorActions | null) => void;
  readonly onRendererPortsChange: (ports: CodeMirrorEditorPorts | null) => void;
}

declare global {
  interface Window {
    __MD_EDITOR_E2E__?: EditorE2eBridge;
  }
}

export function installEditorE2eBridge(_fileService: RuntimeFileService): EditorE2eCallbacks {
  let actions: DesktopEditorActions | null = null;
  let ports: CodeMirrorEditorPorts | null = null;
  let externalSequence = 0;
  let endAiActivity: (() => void) | null = null;
  const transitionCounts: Record<string, number> = {};
  const dictationHarness = createDictationE2eHarness();
  installDictationTestBridge(dictationHarness.bridge);

  runtime.document.subscribeTransitions((event) => {
    transitionCounts[event.transition.kind] = (transitionCounts[event.transition.kind] ?? 0) + 1;
  });

  const requireActions = (): DesktopEditorActions => {
    if (!actions) {
      throw new Error("Desktop editor actions are not mounted.");
    }
    return actions;
  };

  const bridge: EditorE2eBridge = Object.freeze({
    version: 2,
    capabilities: getS1CapabilityInventory(),
    getDiagnostics() {
      return Object.freeze({
        cmEditorCount: document.querySelectorAll(".cm-editor").length,
        proseMirrorCount: document.querySelectorAll(".ProseMirror").length,
        renderer: ports ? inspectCodeMirrorEditorForTesting(ports) : null,
        snapshot: runtime.document.getSnapshot(),
        diskBaseline: documentDiskBaseline(),
        transitionCounts: Object.freeze({ ...transitionCounts }),
        platform: getE2ePlatformDiagnostics(),
        workspaceSession: getWorkspaceSession(),
      });
    },
    async openFixture(path: string) {
      await requireActions().openDocumentFromTree(path);
    },
    async openFolder() {
      await requireActions().dispatchCommand("file.openFolder");
    },
    setFolderEmpty(empty: boolean) {
      setE2eFolderEmpty(empty);
    },
    setWorkspaceFiles: setE2eWorkspaceFiles,
    setWorkspaceRoot: setE2eWorkspaceRoot,
    setWorkspaceEmptyDirectories: setE2eWorkspaceEmptyDirectories,
    async refreshFolder() {
      await useFileTreeStore.getState().refreshOpenedFolder(_fileService);
    },
    holdTreeCreateReceipt: holdE2eTreeCreateReceipt,
    releaseTreeCreateReceipt: releaseE2eTreeCreateReceipt,
    holdTreeRenameReceipt: holdE2eTreeRenameReceipt,
    releaseTreeRenameReceipt: releaseE2eTreeRenameReceipt,
    setAiActivity(active: boolean) {
      if (active && !endAiActivity) {
        endAiActivity = useAiActivityStore.getState().begin();
      } else if (!active && endAiActivity) {
        endAiActivity();
        endAiActivity = null;
      }
    },
    replaceDocument(
      markdown: string,
      filePath: string | null = null,
      mode?: EditorMode,
      replaceIntent?: DocumentReplaceIntent,
    ) {
      runtime.document.replaceDocument(
        { markdown, savedMarkdown: markdown, filePath, mode, replaceIntent },
        { kind: "command", commandId: "e2e.replaceDocument" },
      );
      useDocumentUiStore.getState().setHasActiveDocument(true);
      useDocumentUiStore.getState().setOpenedAsset(null);
    },
    async createNewDocument() {
      await requireActions().dispatchCommand("file.new");
    },
    async dispatchCommand(id: string) {
      await requireActions().dispatchCommand(id);
    },
    selectAllFromMenu: selectAllInWebview,
    async setMode(mode: EditorMode) {
      if (runtime.document.getSnapshot().mode === mode) {
        return;
      }
      if (!ports) {
        throw new Error("Renderer ports are not mounted.");
      }
      const result = switchEditorModeSafely(runtime.document, mode, {
        renderer: ports.mode,
        operationId: `e2e:mode:${runtime.document.getSnapshot().stateRevision + 1}`,
      });
      if (!result.ok) {
        throw new Error(result.message);
      }
    },
    applyExternalEdit(markdown: string) {
      if (!ports) {
        return { status: "unavailable" as const };
      }
      const snapshot = runtime.document.getSnapshot();
      externalSequence += 1;
      return ports.applyExternalEdit({
        operationId: `e2e:external:${externalSequence}`,
        markdown,
        expectedGeneration: snapshot.documentGeneration,
        expectedContentRevision: snapshot.contentRevision,
        selection: "preserve-offset-clamped",
      });
    },
    async pasteImage(
      file: File,
      storageProvider: NonNullable<PasteImageRuntime["storageProvider"]>,
    ) {
      const editor = ports;
      if (!editor) throw new Error("Renderer ports are not mounted.");
      const imageActions = requireActions();
      await pasteImageInput(
        { file, mimeType: file.type, preferredName: file.name },
        {
          editor,
          isEditorCurrent: () => ports === editor,
          ensureDocumentSaved: imageActions.saveForImageInsertion,
          prepareWorkspaceRefresh: imageActions.prepareWorkspaceImageRefresh,
          checkDirectoryExists: async () => true,
          prepareImageInsertion: (input) => prepareDesktopImageInsertion(editor, input),
          runFileAction: async (_label, action) => {
            try {
              await action();
            } catch (error) {
              useToastStore
                .getState()
                .showToast(error instanceof Error ? error.message : String(error));
              throw error;
            }
          },
          storageProvider,
        },
      );
    },
    getModeMenuChecks() {
      return getModeMenuChecks();
    },
    setCompositionActive(active: boolean) {
      const content = document.querySelector<HTMLElement>(".cm-content");
      if (!content) {
        throw new Error("CodeMirror content is not mounted.");
      }
      content.dispatchEvent(
        new CompositionEvent(active ? "compositionstart" : "compositionend", { bubbles: true }),
      );
    },
    triggerParentRerender() {
      useToastStore.getState().showToast(`E2E rerender ${Date.now()}`);
    },
    setAssetPreviewVisible(visible: boolean) {
      const store = useDocumentUiStore.getState();
      if (visible) {
        store.openAssetPath("/fixtures/preview.png", "preview.png");
      } else {
        store.closeAssetPreview();
      }
    },
    setInlineStyleMarkers(enabled: boolean) {
      if (!ports) {
        throw new Error("Renderer ports are not mounted.");
      }
      ports.setInlineStyleMarkers(enabled);
    },
    showSuggestion(suggestion: SuggestionInput) {
      if (!ports) throw new Error("Renderer ports are not mounted.");
      ports.showSuggestion(suggestion);
    },
    getSuggestionBadges() {
      return (ports?.getSuggestion()?.items ?? []).map((item) => item.badge);
    },
    setSelection(from: number, to: number) {
      if (!ports) {
        throw new Error("Desktop editor ports are not mounted.");
      }
      // 与 renderer 的键盘输入语义一致:先聚焦,选区才接收后续按键
      ports.focus();
      ports.setSelection(from, to);
    },
    undo() {
      if (!ports) {
        throw new Error("Desktop editor ports are not mounted.");
      }
      return ports.undo();
    },
    scrollToLine(line: number, options?: { readonly select?: boolean; readonly focus?: boolean }) {
      if (!ports) {
        throw new Error("Desktop editor ports are not mounted.");
      }
      return ports.scrollToLine(line, options);
    },
    async save(forceDialog = false) {
      await requireActions().dispatchCommand(forceDialog ? "file.saveAs" : "file.save");
    },
    enqueueSaveBehavior(behavior: E2eSaveBehavior) {
      enqueueE2eSaveBehavior(behavior);
    },
    readPersistedMarkdown(path: string) {
      return readE2eMarkdown(path);
    },
    async readManualSaveHistory(path: string) {
      const entries = (await historyStore.listSnapshots(path)).filter(
        ({ trigger }) => trigger === "manual-save",
      );
      return Promise.all(entries.map(({ id }) => historyStore.loadSnapshotContent(path, id)));
    },
    /**
     * 注入标题栏可见的更新状态（不联网、不碰真实 updater）。
     *
     * 传 null 恢复默认的 idle 状态；真实 `UpdateStatus` 形状不变，组件照常从 `useAppUpdates` 读。
     */
    setUpdateStatusOverride(status: UpdateStatus | null) {
      setE2eUpdateStatusOverride(status);
    },
    dictation: dictationHarness.api,
  });

  Object.defineProperty(window, "__MD_EDITOR_E2E__", {
    configurable: false,
    enumerable: false,
    value: bridge,
    writable: false,
  });

  return Object.freeze({
    onDesktopActionsChange(nextActions: DesktopEditorActions | null) {
      actions = nextActions;
    },
    onRendererPortsChange(nextPorts: CodeMirrorEditorPorts | null) {
      ports = nextPorts;
    },
  });
}
