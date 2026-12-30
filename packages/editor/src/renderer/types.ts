/**
 * @file types.ts
 * @description `renderer/` 子模块共享的类型契约（渲染器公开接口、视图适配器协议、测试探针）。
 *
 * 本模块是 `renderer/` 依赖图的叶子：只重述契约、不 import 任何运行期值，
 * 供 `view-adapter` / `controller` / `index` 与包内调用方共享。
 */

import type { EditorState, StateEffect, Transaction, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Diagnostic } from "@codemirror/lint";
import type {
  DocumentSnapshot,
  DocumentStateEvent,
  EditorMode,
  ModePortResult,
  ModeReceipt,
  ModeRequest,
  RendererExternalEditReceipt,
  RendererSyncResult,
} from "@md-editor/core";
import type { Markdown } from "@md-editor/shared";
import type { WysiwygDiagnosticsSnapshot } from "../diagnostics.ts";
import type {
  EditorMessageTranslator,
  MarkdownSyntaxPlugin,
  GraphicalCodeBlockEditorRequest,
  SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";
import type { Disposable } from "@md-editor/plugin-sdk";
import type { MdxComponentsLookup } from "../wysiwyg/projections/mdx-projection.ts";
import type { WysiwygProjectionSnapshot } from "../wysiwyg/state/types.ts";
import type { ImagePreviewResolver } from "../wysiwyg/view/image-resolver.ts";
import type {
  SuggestionInput,
  SuggestionLabels,
  SuggestionAcceptedEvent,
} from "../wysiwyg/view/suggestion-model.ts";
import type { DocumentLinterOptions } from "../lint/types.ts";
import type { MarkdownLintRunResult, MarkdownLintFixAllResult } from "../lint/commands.ts";
import type { MarkdownLintEngine } from "../lint/engine.ts";
import type { DocumentMetrics } from "../markdown/document-metrics.ts";
import type {
  EditorSelectionSnapshot,
  InsertBlockResult,
  SelectionReplacementRequest,
  SelectionReplacementResult,
} from "./controller/selection-replacement.ts";
import type {
  CjkTypographyApplyResult,
  CjkTypographyPlan,
  CjkTypographyPlanResult,
} from "../typography/cjk-typography.ts";
export type { DocumentLinterOptions };

/** MDX 模式策略：显式布尔值，或 `"auto"`（存在大写组件候选时自动启用）。 */
export type MdxModePolicy = boolean | "auto";

export interface CodeMirrorRendererOptions {
  readonly parent: HTMLElement;
  /** Per-editor lint language; omitted values follow the host document. */
  readonly language?: string;
  readonly initialSnapshot: DocumentSnapshot;
  readonly getEditSignal?: () => AbortSignal | undefined;
  /** Host mutation-lock probe; used to refuse editor-owned local transactions while reserved. */
  readonly isDocumentBusy?: () => boolean;
  /** A document-backed host reserves the current revision, installs the edit, then finalizes it. */
  readonly commitLocalEdit?: (
    request: Pick<
      ExternalEditRequest,
      "operationId" | "expectedGeneration" | "expectedContentRevision"
    >,
    originalMarkdown: string,
    install: () => RendererExternalEditReceipt | null,
  ) => boolean;
  /**
   * 是否自动注入渲染器自带样式（默认 `true`）。
   *
   * 渲染器产出 DOM，因此它自带这些 DOM 的渲染规则（见 `styles/`）。默认注入后，
   * 任何宿主（React / Vue / 原生）开箱即得正确外观。
   *
   * 设为 `false` 的场景：宿主想完全接管样式（自行引入 `EDITOR_STYLE_CSS`
   * 或写自己的规则）。
   */
  readonly injectStyles?: boolean;
  /** CSP nonce，透传给自动注入的 `<style nonce="...">`。 */
  readonly styleNonce?: string;
  readonly resolveImagePreview?: ImagePreviewResolver;
  readonly writeClipboardText?: (text: string) => Promise<void>;
  /** MDX 模式策略:显式布尔值按组件解析(默认 false = 纯 Markdown);`"auto"` 按当前文档候选自动启用 */
  readonly mdxMode?: MdxModePolicy;
  /** MDX 组件白名单查找(最小接口,不执行组件代码);缺省 null = 一律占位 */
  readonly mdxComponents?: MdxComponentsLookup;
  /** 链接打开回调(宿主决策:内部 markdown 文件打开文档,外部链接走系统浏览器) */
  readonly openLinkTarget?: (url: string) => void;
  /** Set false if the host reserves Mod+Enter for its own action. */
  readonly footnoteNavigationShortcut?: boolean;
  /**
   * 语法插件宿主端口。缺省时使用渲染器自带的媒体查看器实现；
   * 传 `{}` 可让插件降级（例如不渲染“放大”入口）。
   */
  readonly syntaxPluginHostPorts?: SyntaxPluginHostPorts;
  readonly translateEditorMessage?: EditorMessageTranslator | undefined;
  /**
   * 内置的「切换源码 / 所见即所得」（`view.toggleSource`）实现。
   *
   * 桥接层（`createCodeMirrorEditorBridge`）总会提供它 —— 它同时持有 `DocumentState`
   * 与渲染器，能独立完成两阶段模式切换，因此宿主**不需要**再自己绑这个键。
   * 直接用 `createCodeMirrorRenderer` 自行组装的宿主若不提供，该键位不会被安装。
   *
   * 返回 `false` 表示本次不处理（例如渲染器尚未就绪），按键继续按默认路径流转。
   */
  readonly onToggleSourceMode?: () => boolean;
  readonly onEditorChange: (change: {
    readonly markdown: Markdown;
    readonly origin: {
      readonly kind: "renderer";
      readonly clientId: string;
      readonly sequence: number;
    };
  }) => void;
  readonly onQueuedExternalEditReady: (request: ExternalEditRequest) => void;
  readonly onQueuedExternalEditCancelled: (
    result: Extract<ExternalEditResult, { readonly status: "cancelled" }>,
  ) => void;
  /** 光标所在行号变更回调(1-based)，用于联动大纲等 UI 高亮 */
  readonly onCursorLineChange?: (line: number) => void;
  /** D-2 可配 dim 强度（轮1 architect WATCH concern-8）：宿主注入通道，缺省走 facet 默认 0.38；
   * 读取时按 spec 区间 [0.30, 0.50] 硬夹（resolveDimOpacity）。 */
  readonly focusDimOpacity?: number;
  /** 是否开启实时 Markdown 规范检查（默认 false，由宿主按需开启） */
  readonly enableMarkdownLint?: boolean;
  /** 宿主注入的 lint 引擎（编辑器不再静态依赖 markdownlint）。 */
  readonly markdownlint?: MarkdownLintEngine;
  /** 可选语法扩展插件列表（纯增量加载，未配置时保持标准 CommonMark/GFM） */
  readonly plugins?: readonly MarkdownSyntaxPlugin[];
  /** Host-localized suggestion chrome labels. */
  readonly suggestionLabels?: SuggestionLabels;
  /** Called once for each accepted suggestion transaction that changed text. */
  readonly onSuggestionAccepted?: (event: SuggestionAcceptedEvent) => void;
}

export interface ExternalEditRequest {
  readonly operationId: string;
  readonly markdown: Markdown;
  readonly expectedGeneration: number;
  readonly expectedContentRevision: number;
  /** Explicit offsets refer to the resulting LF-normalized Markdown. */
  readonly selection:
    | "preserve-offset-clamped"
    | "start"
    | "end"
    | { readonly anchor: number; readonly head?: number };
  /** Keep deferred IME edits cancellable after their owner has been disabled. */
  readonly signal?: AbortSignal;
}

export type ExternalEditResult =
  | {
      readonly status: "applied";
      readonly receipt: RendererExternalEditReceipt;
      readonly transactionCount: 1;
    }
  | { readonly status: "queued-composition"; readonly operationId: string }
  | { readonly status: "noop" }
  | {
      readonly status: "stale";
      readonly actualGeneration: number;
      readonly actualContentRevision: number;
    }
  | {
      readonly status: "cancelled";
      readonly operationId: string;
      readonly reason: "superseded" | "document-replaced" | "destroyed" | "aborted";
    }
  | { readonly status: "reconcile-required" };

/**
 * 外部编辑被取消的原因（`ExternalEditResult` 的 `cancelled` 分支载荷）。
 *
 * 归在 external edit 结果旁而不是各消费方：控制器、桥接层与测试都按同一份原因集合
 * 判定，重复声明会漂移。
 */
export type ExternalEditCancellationReason = Extract<
  ExternalEditResult,
  { readonly status: "cancelled" }
>["reason"];

export type CodeBlockLineNumberPortResult =
  { readonly status: "applied" } | { readonly status: "noop" } | { readonly status: "destroyed" };

/**
 * 行内标记源码显隐开关的端口结果。
 *
 * 独立于 `CodeBlockLineNumberPortResult`：两者语义无关，未来任一方的 state 集合变化
 * 都不应牵动另一方（禁止复用同一导出）。
 */
export type InlineStyleMarkerPortResult =
  { readonly status: "applied" } | { readonly status: "noop" } | { readonly status: "destroyed" };

/** lint 的目标配置：引擎与开关一起提交，不存在中间态。 */
export interface MarkdownLintTarget {
  readonly engine: MarkdownLintEngine | undefined;
  readonly enabled: boolean;
}

/** lint 配置的可观察快照（不暴露引擎本身，避免宿主误用）。 */
export interface MarkdownLintTargetState {
  readonly enabled: boolean;
  readonly hasEngine: boolean;
}

export type MarkdownLintPortResult =
  { readonly status: "applied" } | { readonly status: "noop" } | { readonly status: "destroyed" };

/** Client-space caret rectangle exposed by editor ports. */
export interface SelectionClientRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface CodeMirrorRenderer {
  readonly clientId: string;
  sync(event: DocumentStateEvent): RendererSyncResult;
  reconcile(snapshot: DocumentSnapshot): RendererSyncResult;
  applyReservedExternalEdit(request: ExternalEditRequest): ExternalEditResult;
  applyMode(request: ModeRequest): ModePortResult;
  rollbackMode(receipt: ModeReceipt): void;
  setCodeBlockLineNumbers(enabled: boolean): CodeBlockLineNumberPortResult;
  setInlineStyleMarkers(enabled: boolean): InlineStyleMarkerPortResult;
  setMarkdownLint(enabled: boolean): MarkdownLintPortResult;
  /** 运行期注入/替换 lint 引擎（引擎晚于视图到达时不重建视图）。 */
  setMarkdownLintEngine(engine: MarkdownLintEngine | undefined): MarkdownLintPortResult;
  /**
   * **原子**提交 `{ engine, enabled }`：先校验目标组合，再单事务应用。
   *
   * 宿主用两个独立 effect 分别改引擎和开关时，中间会出现「开关 true + 无引擎」
   * 的非法态（撤引擎那一步之后、关开关那一步之前）。一次提交目标组合即可消除。
   * 开启但无引擎时抛错；失败不产生任何副作用（保持调用前配置）。
   */
  configureMarkdownLint(target: MarkdownLintTarget): MarkdownLintPortResult;
  /** 当前 lint 配置快照（测试与宿主自检用）。 */
  getMarkdownLintState(): MarkdownLintTargetState;
  recomputeMarkdownLint(): MarkdownLintPortResult;
  setLanguage(language: string | undefined): MarkdownLintPortResult;
  setHostVisibility(hidden: boolean): void;
  showSuggestion(suggestion: SuggestionInput): void;
  setSuggestionLabels(labels: SuggestionLabels | undefined): void;
  acceptSuggestion(): boolean;
  dismissSuggestion(): boolean;
  getSuggestion(): SuggestionInput | null;
  /** Read cached counters only when the renderer represents this exact snapshot. */
  getDocumentMetrics?(
    snapshot: Pick<DocumentSnapshot, "documentGeneration" | "contentRevision">,
  ): DocumentMetrics | null;
  moveBlockUp(): boolean;
  moveBlockDown(): boolean;
  duplicateBlock(): boolean;
  deleteBlock(): boolean;
  /** 执行 Markdown 常用格式化命令 */
  executeFormatting(commandId: string): boolean;
  openGraphicalCodeBlockEditor(request: GraphicalCodeBlockEditorRequest): boolean;
  /** 打开文档内查找面板 */
  openFind(): boolean;
  /** 打开文档内替换面板 */
  openReplace(): boolean;
  /** Replace the authoritative editor shortcut map, including editor.find and editor.replace. */
  setKeymaps(customKeymaps: ReadonlyMap<string, string>): void;
  /** D-2：切换专注模式，返回切换后状态（供 host 镜像到菜单勾选态） */
  toggleFocusMode(): boolean;
  /** 回读视图轴（专注/打字机）真实开关态，供宿主核对菜单镜像一致性（S1(b)/MED-4） */
  getViewModeState(): { readonly focus: boolean; readonly typewriter: boolean };
  /** D-2：切换打字机模式，返回切换后状态 */
  toggleTypewriterMode(): boolean;
  getSelectionSnapshot(): EditorSelectionSnapshot;
  /** Insert Markdown at the captured selection, as one undoable edit. */
  insertBlock(markdown: string, snapshot: EditorSelectionSnapshot): InsertBlockResult;
  /** Optional read-only metadata for hosts that guard multi-cursor edits. */
  getSelectionRangeCount?(): number;
  /** Optional read-only caret rect for hosts that position non-blocking overlays. */
  getSelectionClientRect?(): SelectionClientRect | null;
  /**
   * 落地宿主已获用户授权的**选区替换**（AI 建议、外部桥接等）。
   *
   * 版本/范围/原文任一不符即 `stale` 且不改文档；组合输入中返回 `composing`；
   * 成功时是单事务 + 独立历史，用户一次撤销即可整体回退。
   */
  applySelectionReplacement(request: SelectionReplacementRequest): SelectionReplacementResult;
  /**
   * 中文排版规范化：按当前选区与**完整语法覆盖**产出可预览的计划。
   *
   * 语法与受保护范围（代码/链接目标/裸 URL/YAML/HTML/MDX 属性）由编辑器判定，
   * 宿主只负责展示 diff 与确认；确认后经 {@link applyCjkTypographyPlan} 单事务落地。
   */
  planCjkTypography(): CjkTypographyPlanResult;
  /** 应用已确认的排版计划；版本/选区/原文任一不符即返回 `stale` 且不改文档。 */
  applyCjkTypographyPlan(plan: CjkTypographyPlan): CjkTypographyApplyResult;
  undo(): boolean;
  redo(): boolean;
  focus(): void;
  setSelection(from: number, to: number, options?: { readonly scrollIntoView?: boolean }): void;
  scrollToLine(
    line: number,
    options?: { readonly select?: boolean; readonly focus?: boolean },
  ): boolean;
  requestMeasure(): void;
  /**
   * 组合输入（IME）是否进行中：宿主据此推迟视口重排与桥接上报，
   * 避免 iOS WebKit 在组合期把 pre-edit（拼音）当作普通文本提交。
   */
  readonly isComposing: boolean;
  /** 将当前未提交的投影控件/表单（例如 WYSIWYG 表格单元格）同步刷新到底层文档 */
  flushPendingEdits(): boolean;
  /**
   * 增量安装一个 Markdown 语法扩展插件，返回可卸载句柄。
   *
   * 与 `setPlugins`（声明式全量替换）分命名空间：全量替换不会清掉这里的注册，
   * 句柄带身份守卫（同名插件被后来的注册替换后，旧句柄失效）。
   */
  addSyntaxPlugin(plugin: MarkdownSyntaxPlugin): Disposable;
  /** 全量替换并热重载 Markdown 语法扩展插件列表（用于启用/禁用插件热更新） */
  setSyntaxPlugins(plugins: readonly MarkdownSyntaxPlugin[]): this;
  /** 执行文档 MarkdownLint 与链接检查，将诊断结果同步分发至视口 */
  runDocumentLint(options?: DocumentLinterOptions): Promise<readonly Diagnostic[]>;
  /** 运行或切换 Markdown 规范检查，分发诊断并打开问题面板（若已开启则 Toggle Off 关闭） */
  runMarkdownLintCommand(config?: Record<string, unknown>): MarkdownLintRunResult;
  /** 一键自动修复所有支持自动修复的 Markdown 规范问题 */
  fixAllMarkdownLint(config?: Record<string, unknown>): MarkdownLintFixAllResult;
  /** 清除 Markdown 规范检查状态（波浪线与底部面板） */
  clearMarkdownLint(): void;
  destroy(): void;
}

/**
 * 视图轴（专注/打字机）开关快照。
 *
 * 视图轴与文档轴**正交**：文档边界（换文档 / 同一文档重装载）重建 `EditorState` 时，
 * 视图轴开关必须由渲染层**继承**，不能随文档重置 —— 否则用户的视图偏好被静默关掉，
 * 且宿主原生菜单镜像会与渲染层真实状态发散（S1(b) / MED-4 根因）。
 */
export interface ViewAxisState {
  readonly focus: boolean;
  readonly typewriter: boolean;
}

export interface RendererViewAdapter {
  readonly state: EditorState;
  readonly isComposing: boolean;
  /** 底层真实 CodeMirror EditorView 引用（测试 mock 适配器可能缺省） */
  readonly editorView?: EditorView;
  dispatch(spec: TransactionSpec): void;
  dispatchTransaction(transaction: Transaction): void;
  setState(state: EditorState): void;
  scrollSnapshot(): StateEffect<unknown>;
  getScrollTop(): number;
  setScrollTop(value: number): void;
  getCursorCoordinates?(pos: number): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  } | null;
  getViewportRect?(): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  } | null;
  getLineBlockTop?(pos: number): number | null;
  hasFocus(): boolean;
  focus(): void;
  requestMeasure(afterMeasure?: () => void): void;
  clearDomSelection(): void;
  flushPendingEdits?(): boolean;
  /** True only if every pending widget edit could be committed safely. */
  settlePendingEdits?(): boolean;
  destroy(): void;
}

export interface RendererViewFactoryInput {
  readonly parent: HTMLElement;
  /** Per-editor lint language; omitted values follow the host document. */
  readonly language?: string;
  readonly state: EditorState;
  readonly onCompositionStart: () => void;
  readonly onCompositionEnd: () => void;
}

export type RendererViewFactory = (input: RendererViewFactoryInput) => RendererViewAdapter;

export interface CodeMirrorRendererControllerOptions {
  readonly useNativeCodeLanguages: boolean;
}

export interface RendererTestingProbeInternal {
  readonly clientId: string;
  readonly viewId: string;
  readonly stateEpochId: string;
  readonly rootExtensionId: string;
  readonly documentGeneration: number;
  readonly stateRevision: number;
  readonly contentRevision: number;
  readonly mode: EditorMode;
  readonly markdown: string;
  readonly selectionAnchor: number;
  readonly selectionHead: number;
  readonly selectionRangeCount: number;
  readonly selectionRanges: readonly {
    readonly anchor: number;
    readonly head: number;
  }[];
  readonly scrollTop: number;
  readonly focused: boolean;
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly codeBlockLineNumbers: boolean;
  readonly inlineStyleMarkers: boolean;
  readonly viewCreationCount: number;
  readonly viewDestructionCount: number;
  readonly explicitStateCreationCount: number;
  readonly stateReplacementCount: number;
  readonly documentTransactionCount: number;
  readonly modeTransactionCount: number;
  readonly externalEditTransactionCount: number;
  readonly reconciliationTransactionCount: number;
  readonly codeBlockLineNumberTransactionCount: number;
  readonly inlineStyleMarkerTransactionCount: number;
  /** 进入“无激活增量但需冻结新投影”的选区分支次数（显形点集失效见证）。 */
  readonly selectionFreezeWithoutDeltaCount: number;
  readonly measureRequestCount: number;
  readonly highestPublishedRendererSequence: number;
  readonly lastAcknowledgedRendererSequence: number;
  readonly queuedExternalEditOperationId: string | null;
  readonly pendingExternalEditOperationId: string | null;
  readonly pendingModeOperationId: string | null;
  readonly persistenceStatus: DocumentSnapshot["persistenceStatus"]["kind"];
  readonly lastSyncStatus: RendererSyncResult["status"] | null;
  readonly lastErrorCode: string | null;
  readonly destroyed: boolean;
  readonly wysiwyg: WysiwygDiagnosticsSnapshot;
  readonly wysiwygProjection: WysiwygProjectionSnapshot;
}
