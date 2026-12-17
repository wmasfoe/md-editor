import type { Compartment, Extension } from "@codemirror/state";
import {
  codeBlockEmptyBodyInputHandler,
  codeBlockEmptyBodyPointerHandler,
  codeBlockKeymap,
  provideCodeBlockClipboard,
  type WriteClipboardText,
} from "./editing/code-block-commands.ts";
import {
  codeBlockLineNumbersField,
  codeBlockProjectionTheme,
} from "./projections/code-block-projection.ts";
import { inlineStyleMarkersField } from "./projections/inline-heading.ts";
import { codeBlockLineNumberTheme } from "./editing/code-block-line-numbers.ts";
import { wysiwygChangeProtection } from "./state/change-protection.ts";
import { createMarkdownStructuredCommandExtensions } from "./editing/markdown-commands.ts";
import { createMarkdownFormattingKeymap } from "./editing/markdown-formatting.ts";
import { smartPasteExtension } from "./input/smart-paste.ts";
import { smartPairsExtension } from "./input/smart-pairs.ts";
import { blockAtomTypingInputHandler } from "./blocks/atom-selection.ts";
import { createRobustMouseSelectionExtension } from "./input/mouse-selection.ts";
import { tabArbiterKeymap } from "./input/tab-arbiter-command.ts";
import { focusModeExtension } from "./view/focus-mode.ts";
import { typewriterModeExtension } from "./input/typewriter-mode.ts";
import { markdownParseProgressPlugin } from "./view/parse-progress.ts";
import {
  clearWysiwygTypedBoundaryOnBlur,
  configureWysiwygProjectionFeatures,
  visibleRangesProbePlugin,
  wysiwygProjectionField,
} from "./state/projection-field.ts";
import { type WysiwygProjectionFeature } from "./state/types.ts";
import { htmlProjectionTheme, htmlSourceKeymap } from "./projections/html-projection.ts";
import { mdxProjectionTheme } from "./projections/mdx-projection.ts";
import { tableProjectionTheme } from "./projections/table-projection.ts";
import { blockReplacementTheme } from "./blocks/block-replacement.ts";
import { visibleMarkdownMarksPlugin } from "./state/visible-marks.ts";
import { virtualTrailingLineExtension } from "./editing/virtual-trailing-line.ts";
import {
  pendingProseHardBreakField,
  proseHardBreakCompositionCommitPlugin,
  proseHardBreakInvertedEffects,
  proseHardBreakKeymap,
  proseHardBreakModeExtender,
  proseHardBreakTransactionFilter,
  trackedProseHardBreakField,
} from "./editing/prose-hard-break.ts";
import { proseHardBreakPresentationExtension } from "./projections/hard-break-projection.ts";
import { inlineHtmlProjectionPlugin } from "./projections/inline-html-projection.ts";
import { proseEnterExtension } from "./editing/prose-enter.ts";
import { proseSeparatorExtension } from "./editing/prose-separator.ts";

export function createWysiwygProjectionExtensions(
  features: readonly WysiwygProjectionFeature[],
  options: {
    readonly writeClipboardText?: WriteClipboardText;
    readonly formattingKeymapCompartment?: Compartment;
    readonly customFormattingKeymaps?: ReadonlyMap<string, string>;
  } = {},
): Extension {
  return [
    configureWysiwygProjectionFeatures(features),
    provideCodeBlockClipboard(options.writeClipboardText),
    codeBlockLineNumbersField,
    inlineStyleMarkersField,
    codeBlockLineNumberTheme,
    codeBlockProjectionTheme,
    blockReplacementTheme,
    tableProjectionTheme,
    htmlProjectionTheme,
    htmlSourceKeymap,
    mdxProjectionTheme,
    wysiwygProjectionField,
    clearWysiwygTypedBoundaryOnBlur,
    visibleRangesProbePlugin,
    visibleMarkdownMarksPlugin,
    wysiwygChangeProtection,
    // 正文 Shift+Enter 硬换行（CommonMark `\` + 换行）。
    // 过滤器必须挂在 `wysiwygChangeProtection` **之后**：`transactionFilter` 从后往前执行，
    // 这样保护层校验的是补完反斜杠的最终 changes，而不是只看用户那一笔。
    // 撤销/重做事务带 `filter: false` 不进过滤器，反斜杠才能被原样恢复。
    pendingProseHardBreakField,
    trackedProseHardBreakField,
    proseHardBreakInvertedEffects,
    proseHardBreakModeExtender,
    proseHardBreakTransactionFilter,
    proseHardBreakKeymap,
    proseHardBreakPresentationExtension,
    proseHardBreakCompositionCommitPlugin,
    // 正文安全行内 HTML（`<br>`/`<kbd>`/`<u>` …）的呈现投影：独立 ViewPlugin，
    // 不进 layoutDecorations（配对需要看同一内联容器里的兄弟标签）。只投影无属性白名单子集，
    // 光标进入（选区触及）即恢复源码。
    inlineHtmlProjectionPlugin,
    markdownParseProgressPlugin,
    codeBlockEmptyBodyInputHandler,
    codeBlockEmptyBodyPointerHandler,
    // 代码块非 Tab 键位（Enter/Shift-Tab/Backspace/Delete/Mod-a）仍归本 keymap；
    // 其 **Tab 绑定已移除**，收敛到下方统一 arbiter（D-MB）。
    codeBlockKeymap,
    // D-MB：统一 Tab arbiter —— 全编辑器**唯一** Prec.highest Tab 绑定。
    // AI 接受 / 代码块缩进 / 括号跳出 / 结构尾动作的次序由纯决策函数
    // （tab-arbiter.ts 的 decideTabActions）单一定义；各执行器保留自门控。
    // H3（数组位置≠派发顺序）由构造消失：本数组里不再存在第二个 Tab 绑定。
    tabArbiterKeymap,
    createRobustMouseSelectionExtension(),
    createMarkdownStructuredCommandExtensions(),
    options.formattingKeymapCompartment
      ? options.formattingKeymapCompartment.of(
          createMarkdownFormattingKeymap(options.customFormattingKeymaps),
        )
      : createMarkdownFormattingKeymap(options.customFormattingKeymaps),
    smartPasteExtension,
    smartPairsExtension,
    // 按键 order 与 smart-pairs 无关：整块原子选中态下先接管（光标收敛），其余场景返回 false 交回原生路径。
    blockAtomTypingInputHandler,
    // D-2：专注模式 + 打字机模式（纯视图状态，零文档变更）。
    // 两者都是独立 ViewPlugin，不进 layoutDecorations → 不参与 G004 map-vs-rebuild 判定。
    focusModeExtension,
    typewriterModeExtension,
    // 顶层正文的 Enter 分段手感（事项 69）：段落分隔折叠成段距、折叠行不可停靠、
    // 紧跟新分段的一次 Backspace 完整回到 Enter 之前。只覆盖顶层普通正文段 ——
    // 引用 / 列表 / 标题 / 表格 / 代码 / MDX / 源码模式各自保持既有行为。
    // 装配位置有意义：排在 `createMarkdownStructuredCommandExtensions()`（列表 / 引用 /
    // 表格 / 原子）之后，结构命令先命中；排在 `virtualTrailingLineExtension`（文末虚拟行）
    // 之前，本项不接管时文末虚拟行仍能兜底。
    proseEnterExtension,
    proseSeparatorExtension,
    virtualTrailingLineExtension,
  ];
}

export {
  codeBlockSelectionExtension,
  codeBlockSelectionLayer,
} from "./editing/code-block-selection.ts";
export {
  createMarkdownFormattingKeymap,
  normalizeCodeMirrorKey,
} from "./editing/markdown-formatting.ts";
export {
  needsVirtualTrailingLine,
  virtualTrailingLineExtension,
} from "./editing/virtual-trailing-line.ts";
