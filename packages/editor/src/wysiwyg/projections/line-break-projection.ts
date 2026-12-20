/**
 * @file line-break-projection.ts
 * @description 硬换行（行尾反斜杠 / 两个以上 ASCII 空格 / 合法 `<br>` 标签）的所见即所得显示投影。
 *
 * 职责边界：只把已识别的换行标记映射成视觉换行，并给出原子光标范围；
 * 不修改文档、不接管按键、不触碰表格与普通段落间距。
 *
 * - 物理换行硬换行（`\\\n`、`  \n`）：只隐藏换行前的标记文本，保留文档里的真实换行；
 * - 行内 `<br>`：替换为受控的 `<br>` 挂件（`lineBreaks = 1`），属性一律丢弃；
 * - 独占一行的 `<br>`：连同相邻的一次物理换行一起隐藏，避免普通软换行在视觉上多出空行。
 *
 * 源码模式不产生装饰；标记不随当前行/选区/输入显形。
 */

import { StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { continuationPrefixComponentsAt } from "../../markdown/line-break-container-prefix.ts";
import { guardStart } from "../../markdown/line-break-guard.ts";
import { continuationPrefixForText } from "../../markdown/line-break-prefix.ts";
import { matchLineBreakLedHtmlBlock } from "../../markdown/line-break-html-block.ts";
import { hardBreakContinuationLengths } from "../../markdown/line-break-continuation.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { isOnlyInlineSyntax } from "../../markdown/line-break-inline-coverage.ts";
import { INLINE_FORMAT_KINDS } from "../../markdown/line-break-inline-format.ts";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { refreshWysiwygProjectionEffect } from "../state/types.ts";
import { HardBreakWidget, HiddenBreakMarkerWidget } from "./line-break-widget.ts";

const HARD_BREAK_MARKER_ROLE = "hard-break-marker-hidden";
const HARD_BREAK_CONTINUATION_ROLE = "hard-break-continuation-hidden";
const HTML_BREAK_TAG_ROLE = "hard-break-tag-hidden";
const HTML_BREAK_WIDGET_ROLE = "hard-break-widget";
const ATOMIC_ROLE = "hard-break-atomic";

export const lineBreakProjectionTheme = EditorView.baseTheme({
  ".cm-md-hard-break": {
    display: "contents",
  },
  ".cm-md-hard-break-hidden": {
    display: "contents",
  },
});

interface LineBreakPlan {
  /** 需要隐藏/替换的源码范围 */
  readonly from: number;
  readonly to: number;
  /** 是否用受控 `<br>` 挂件替换（否则仅隐藏文本，由文档换行提供断行） */
  readonly widget: boolean;
  /** 挂件后面是否没有可见内容（文末 / 行末）：需要零宽锚点撑出下一行 */
  readonly trailing?: boolean;
  /** 仅隐藏标记时：标记之后的坐标落在下一行还是同一行 */
  readonly hiddenAfter?: "stay" | "next-row";
  /** 真实硬换行后下一行额外 ASCII 空白的隐藏范围（容器前缀之后） */
  readonly continuation?: { readonly from: number; readonly to: number };
  /** 纯文本复制替换范围（默认与装饰范围相同；硬换行含续行前缀时更宽） */
  readonly plain?: { readonly from: number; readonly to: number; readonly text: string };
  /** 光标必须整体跨过的范围（原子范围） */
  readonly atomicFrom: number;
  readonly atomicTo: number;
  readonly recordId: string;
  readonly role: string;
}

export interface PlainBreakReplacement {
  readonly from: number;
  readonly to: number;
  /** 纯文本复制时该源码范围应替换成的内容（隐藏标记为空串，同行 `<br>` 为一个换行） */
  readonly text: string;
}

export interface LineBreakProjectionState {
  readonly mode: "wysiwyg" | "source";
  readonly rangeIndexVersion: number;
  readonly decorations: DecorationSet;
  readonly atomicRanges: DecorationSet;
  readonly plainReplacements: readonly PlainBreakReplacement[];
}

/**
 * 换行投影状态字段：从范围索引派生装饰与原子范围。
 * 源码模式恒为空；组合输入期间只做位置映射，compositionend 的刷新 effect 再全量重建。
 */
export const lineBreakProjectionField = StateField.define<LineBreakProjectionState>({
  create(state) {
    return compileLineBreakProjection(state);
  },
  update(previous, transaction) {
    const state = transaction.state;
    const mode = state.field(editorModeField, false) ?? "wysiwyg";
    const index = state.field(markdownRangeIndexField, false);
    if (!transaction.docChanged) {
      const refreshed = transaction.effects.some((effect) =>
        effect.is(refreshWysiwygProjectionEffect),
      );
      if (mode === previous.mode && index?.version === previous.rangeIndexVersion && !refreshed) {
        return previous;
      }
      return compileLineBreakProjection(state);
    }
    if (mode === "wysiwyg" && transaction.isUserEvent("input.type.compose")) {
      return {
        mode,
        rangeIndexVersion: index?.version ?? previous.rangeIndexVersion,
        decorations: previous.decorations.map(transaction.changes),
        atomicRanges: previous.atomicRanges.map(transaction.changes),
        plainReplacements: previous.plainReplacements.map((replacement) => ({
          from: transaction.changes.mapPos(replacement.from, 1),
          to: transaction.changes.mapPos(replacement.to, -1),
          text: replacement.text,
        })),
      };
    }
    return compileLineBreakProjection(state);
  },
  provide(field) {
    return [
      EditorView.decorations.from(field, (projection) => projection.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(field).atomicRanges),
    ];
  },
});

export function createLineBreakProjectionExtensions(): Extension {
  return [lineBreakProjectionField, lineBreakProjectionTheme];
}

function compileLineBreakProjection(state: EditorState): LineBreakProjectionState {
  const mode = state.field(editorModeField, false) ?? "wysiwyg";
  const index = state.field(markdownRangeIndexField, false);
  if (mode === "source" || !index) {
    return emptyProjection(mode, index?.version ?? 0);
  }
  const decorations: Range<Decoration>[] = [];
  const atomicRanges: Range<Decoration>[] = [];
  const plainReplacements: PlainBreakReplacement[] = [];
  for (const record of index.records) {
    if (record.parserCoverage !== "complete") {
      continue;
    }
    const plan = planForRecord(record, state, index);
    if (!plan) {
      continue;
    }
    decorations.push(
      Decoration.replace({
        widget: plan.widget
          ? new HardBreakWidget(plan.trailing ?? false)
          : new HiddenBreakMarkerWidget(plan.hiddenAfter ?? "stay"),
        inclusive: false,
        wysiwygRecordId: plan.recordId,
        wysiwygRole: plan.role,
      }).range(plan.from, plan.to),
    );
    if (plan.continuation && plan.continuation.to > plan.continuation.from) {
      decorations.push(
        Decoration.replace({
          widget: new HiddenBreakMarkerWidget("stay"),
          inclusive: false,
          wysiwygRecordId: plan.recordId,
          wysiwygRole: HARD_BREAK_CONTINUATION_ROLE,
        }).range(plan.continuation.from, plan.continuation.to),
      );
    }
    atomicRanges.push(
      Decoration.mark({
        wysiwygRecordId: plan.recordId,
        wysiwygRole: ATOMIC_ROLE,
      }).range(plan.atomicFrom, plan.atomicTo),
    );
    plainReplacements.push(
      plan.plain ?? {
        from: plan.from,
        to: plan.to,
        text: plan.widget ? "\n" : "",
      },
    );
  }
  return Object.freeze({
    mode,
    rangeIndexVersion: index.version,
    decorations: decorations.length ? Decoration.set(decorations, true) : Decoration.none,
    atomicRanges: atomicRanges.length ? Decoration.set(atomicRanges, true) : Decoration.none,
    plainReplacements: Object.freeze(plainReplacements),
  });
}

/**
 * 把编辑器源码范围映射成普通复制的纯文本：硬换行标记换成真实换行，
 * 其它字符逐字保留；只替换完全落在范围内的投影片段（部分重叠保留原文）。
 */
export function hardBreakPlainText(state: EditorState, from: number, to: number): string {
  const replacements = state.field(lineBreakProjectionField, false)?.plainReplacements ?? [];
  let out = "";
  let position = from;
  for (const replacement of replacements) {
    if (replacement.to <= from) {
      continue;
    }
    if (replacement.from >= to) {
      break;
    }
    if (replacement.from < from || replacement.to > to) {
      continue;
    }
    out += state.sliceDoc(position, replacement.from);
    out += replacement.text;
    position = replacement.to;
  }
  out += state.sliceDoc(position, to);
  return out;
}

function emptyProjection(mode: "wysiwyg" | "source", version: number): LineBreakProjectionState {
  return Object.freeze({
    mode,
    rangeIndexVersion: version,
    decorations: Decoration.none,
    atomicRanges: Decoration.none,
    plainReplacements: Object.freeze([]),
  });
}

function planForRecord(
  record: MarkdownRangeRecord,
  state: EditorState,
  index: MarkdownRangeIndex,
): LineBreakPlan | null {
  if (record.nodeName === "HardBreak") {
    return planHardBreak(record, state);
  }
  if (record.nodeName === "HTMLTag") {
    return buildHtmlBreakPlan(record, state, index, record.fullRange.from, record.fullRange.to);
  }
  if (record.nodeName === "HTMLBlock") {
    return planStandaloneHtmlBreakBlock(record, state, index);
  }
  return null;
}

/** 反斜杠 / 两个以上空格硬换行：隐藏换行前的标记，保留真实换行。 */
function planHardBreak(record: MarkdownRangeRecord, state: EditorState): LineBreakPlan | null {
  if (!isEffectiveHardBreakRecord(state, record)) {
    return null;
  }
  const from = record.fullRange.from;
  const to = record.fullRange.to;
  const raw = state.sliceDoc(from, to);
  const newlineLength = raw.endsWith("\r\n") ? 2 : raw.endsWith("\n") ? 1 : 0;
  if (newlineLength === 0) {
    return null;
  }
  const markerTo = to - newlineLength;
  if (markerTo <= from) {
    return null;
  }
  const line = state.doc.lineAt(from);
  const continuation = hardBreakContinuation(state, line.text, to);
  const markerFrom = guardStart(state.doc, from, from);
  return {
    from: markerFrom,
    to: markerTo,
    widget: false,
    hiddenAfter: "stay",
    atomicFrom: markerFrom,
    atomicTo: continuation.contentStart,
    plain: { from: markerFrom, to: continuation.contentStart, text: "\n" },
    ...(continuation.hiddenTo > continuation.hiddenFrom
      ? { continuation: { from: continuation.hiddenFrom, to: continuation.hiddenTo } }
      : {}),
    recordId: record.id,
    role: HARD_BREAK_MARKER_ROLE,
  };
}

/** 真实硬换行后下一行的容器前缀命中范围与额外 ASCII 空白（仅此范围可被隐藏）。 */
function hardBreakContinuation(
  state: EditorState,
  breakLineText: string,
  nextLineFrom: number,
): { readonly hiddenFrom: number; readonly hiddenTo: number; readonly contentStart: number } {
  const doc = state.doc;
  const clampedFrom = Math.max(0, Math.min(nextLineFrom, doc.length));
  const nextLine = doc.lineAt(clampedFrom);
  if (nextLine.from !== clampedFrom) {
    return { hiddenFrom: clampedFrom, hiddenTo: clampedFrom, contentStart: clampedFrom };
  }
  const lengths = hardBreakContinuationLengths(breakLineText, nextLine.text);
  const hiddenFrom = nextLine.from + lengths.structuralLength;
  const contentStart = nextLine.from + lengths.continuationLength;
  return { hiddenFrom, hiddenTo: contentStart, contentStart };
}

/** 独立成块的合法换行标签（如单独一行的 `<br>`）：隐藏标签，不进 HTML 挂件/源码态。 */
function planStandaloneHtmlBreakBlock(
  record: MarkdownRangeRecord,
  state: EditorState,
  index: MarkdownRangeIndex,
): LineBreakPlan | null {
  const from = record.fullRange.from;
  const to = record.fullRange.to;
  const raw = state.sliceDoc(from, to);
  const block = matchLineBreakLedHtmlBlock(raw);
  // 含其它 HTML 标签的混合 HTML 块保持原有 HTML 投影语义。
  if (!block) {
    return null;
  }
  const tagFrom = from + block.tagFrom;
  const tagTo = from + block.tagTo;
  if (!block.hasFollowingContent) {
    return buildHtmlBreakPlan(record, state, index, tagFrom, tagTo);
  }
  // 标签后的物理换行已经提供断行：只隐藏前导标签，后续普通正文保持可编辑。
  return {
    from: tagFrom,
    to: tagTo,
    widget: false,
    hiddenAfter: "stay",
    atomicFrom: tagFrom,
    atomicTo: tagTo,
    recordId: record.id,
    role: HTML_BREAK_TAG_ROLE,
  };
}

/** 是否有完整 HardBreak 记录的物理换行正好结束在 `lineFrom` 之前。 */
function hasHardBreakEndingAt(
  index: MarkdownRangeIndex,
  state: EditorState,
  lineFrom: number,
): boolean {
  return index
    .touching(lineFrom, lineFrom)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.to === lineFrom &&
        isEffectiveHardBreakRecord(state, record),
    );
}

/**
 * 上一行是否已经用自己的断行语义占用「上一行末尾的物理换行」：
 * - 真 HardBreak（反斜杠 / 行尾空格）依赖该换行断行；
 * - 上一行行尾/独占一行的合法 `<br>` 隐藏自身、依赖该换行断行。
 *
 * 此时相邻的新 `<br>` / 真 HardBreak 不能再吞掉这个换行，否则两次断行会被压成一次。
 */
function previousLineClaimsNewline(
  index: MarkdownRangeIndex,
  state: EditorState,
  lineFrom: number,
): boolean {
  if (lineFrom <= 0) {
    return false;
  }
  if (hasHardBreakEndingAt(index, state, lineFrom)) {
    return true;
  }
  const doc = state.doc;
  const previousLine = doc.lineAt(lineFrom - 1);
  const previousText = doc.sliceString(previousLine.from, previousLine.to);
  const trimmedEnd = previousLine.from + previousText.trimEnd().length;
  return index.touching(previousLine.from, previousLine.to).some((record) => {
    if (record.parserCoverage !== "complete") {
      return false;
    }
    if (record.nodeName === "HTMLTag") {
      const raw = doc.sliceString(record.fullRange.from, record.fullRange.to);
      return record.fullRange.to === trimmedEnd && isLineBreakHtmlTag(raw);
    }
    if (record.nodeName === "HTMLBlock") {
      const raw = doc.sliceString(record.fullRange.from, record.fullRange.to);
      const block = matchLineBreakLedHtmlBlock(raw);
      return (
        block !== null &&
        !block.hasFollowingContent &&
        record.fullRange.from + block.tagTo === trimmedEnd
      );
    }
    return false;
  });
}

/** 同一行内，`tagTo` 之后是否有完整 HardBreak 接着断行（如 `<br>  \n`）。 */
function hasHardBreakAfterTagOnLine(
  index: MarkdownRangeIndex,
  state: EditorState,
  tagTo: number,
  lineTo: number,
): boolean {
  return index
    .touching(tagTo, lineTo)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.from >= tagTo &&
        record.fullRange.to === lineTo + 1 &&
        state.sliceDoc(tagTo, record.fullRange.from).trim().length === 0 &&
        isEffectiveHardBreakRecord(state, record),
    );
}

/**
 * 跨行合法换行标签（标签自身跨物理行）的投影计划。
 *
 * 与行内 `<br>` 语义一致：整个标签原文（含被解析为结构的容器续行前缀）被一个受控挂件替换，
 * 形成一个可跨物理行的原子范围与一个纯文本 LF。标签内容与属性永不进入 DOM，
 * 原始 Markdown 全部保留（只做装饰，不改文档）。
 */
function planMultilineBreakTag(
  record: MarkdownRangeRecord,
  state: EditorState,
  from: number,
  to: number,
): LineBreakPlan | null {
  const doc = state.doc;
  const lastLine = doc.lineAt(Math.max(from, to - 1));
  // 跨行标签自带一次物理换行，但仍需自己产出第二次断行（行尾无后文时靠零宽锚点）。
  const atLineEnd = doc.sliceString(to, lastLine.to).trim().length === 0;
  const trailing = atLineEnd && lastLine.to >= doc.length;
  const planFrom = guardStart(doc, from, from); // 保护空格属于标记，与单行标签同一规则
  return {
    from: planFrom,
    to,
    widget: true,
    ...(trailing ? { trailing: true } : {}),
    atomicFrom: planFrom,
    atomicTo: to,
    plain: { from: planFrom, to, text: "\n" },
    recordId: record.id,
    role: HTML_BREAK_WIDGET_ROLE,
  };
}

/**
 * 把跨行合法换行标签的原文归一成单行标签文本：按真实容器续行前缀逐行剥离。
 *
 * 引用/列表内的跨行标签在语法树里是单个 HTMLTag，但原文含真实容器标记
 * （如 `>   `、列表缩进）。只剥离**结构上真实存在**的续行前缀，属性内容（含引号内的
 * `>`、空格与换行）逐字保留，不跨全文正则、不猜测。
 * 返回 `null` 表示无法确定（此时保留原样，宁可不处理也不吞后文）。
 */
function normalizeMultilineBreakTag(
  state: EditorState,
  index: MarkdownRangeIndex,
  from: number,
  to: number,
): string | null {
  const doc = state.doc;
  const firstLine = doc.lineAt(from);
  const lastLine = doc.lineAt(Math.max(from, to - 1));
  if (lastLine.number === firstLine.number) {
    return state.sliceDoc(from, to);
  }
  // 续行前缀来自**外层容器链**（标签自身位置），不是行首正文。
  const components = continuationPrefixComponentsAt(state, from);
  const prefix = components.join("");
  let out = doc.sliceString(from, firstLine.to);
  for (let number = firstLine.number + 1; number <= lastLine.number; number += 1) {
    const line = doc.line(number);
    const lineEnd = number === lastLine.number ? to : line.to;
    const text = doc.sliceString(line.from, lineEnd);
    const stripped =
      prefix.length > 0 && text.startsWith(prefix) ? text.slice(prefix.length) : text;
    out += `\n${stripped}`;
  }
  return out;
}

/** 行内 / 独占一行的 `<br>` 标签：只接受 `@md-editor/shared` 的整串精确判定。 */
function buildHtmlBreakPlan(
  record: MarkdownRangeRecord,
  state: EditorState,
  index: MarkdownRangeIndex,
  from: number,
  to: number,
): LineBreakPlan | null {
  const doc = state.doc;
  const raw = state.sliceDoc(from, to);
  const spansLines = doc.lineAt(Math.max(from, to - 1)).number !== doc.lineAt(from).number;
  if (spansLines) {
    // 合法换行标签自身跨行：按真实结构剥离容器续行前缀后再做整串判定。
    const normalized = normalizeMultilineBreakTag(state, index, from, to);
    if (normalized === null || !isLineBreakHtmlTag(normalized)) {
      return null;
    }
    return planMultilineBreakTag(record, state, from, to);
  }
  if (!isLineBreakHtmlTag(raw)) {
    return null;
  }
  const planFrom = guardStart(state.doc, from, from);
  const line = doc.lineAt(from);
  const atLineStart = isOnlyHiddenPrefix(index, doc, line.from, from);
  const atLineEnd = doc.sliceString(to, line.to).trim().length === 0;
  // 标签后只剩外层行内记录的闭合部分（`**甲<br>**`、`[甲<br>](./x)`）：
  // 物理换行仍承担本行断行，标签按行尾语义只隐藏自身，不再叠一次断行。
  // 仅用于原本会产出挂件的行内标签，不改变行首/行尾/独占行的既有分支。
  const closingTail =
    !atLineStart && !atLineEnd && isOnlyInlineClosingMarkers(index, doc, to, line.to);
  const hasPreviousLine = line.from > 0;
  const hasNextLine = line.to < doc.length;
  if (atLineStart && atLineEnd) {
    if (!hasPreviousLine) {
      if (!hasNextLine) {
        // 文档只有独占的 `<br>`：用挂件 + 零宽锚点，光标在标签后落到下一行。
        return {
          from: planFrom,
          to,
          widget: true,
          trailing: true,
          atomicFrom: planFrom,
          atomicTo: to,
          recordId: record.id,
          role: HTML_BREAK_WIDGET_ROLE,
        };
      }
      // 文档开头的独占 `<br>`（Lezer 归为 HTMLBlock）：隐藏标签，后续物理换行仍是下一行。
      return {
        from: planFrom,
        to,
        widget: false,
        hiddenAfter: "next-row",
        atomicFrom: planFrom,
        atomicTo: line.to + 1,
        recordId: record.id,
        role: HTML_BREAK_TAG_ROLE,
      };
    }
    if (previousLineClaimsNewline(index, state, line.from)) {
      // 前一个物理换行已经承担上一行的断行（HardBreak 或行尾 `<br>`），
      // 这里不能再吞掉它；保留当前标签自己的物理换行来提供第二次断行。
      if (!hasNextLine) {
        return {
          from: planFrom,
          to,
          widget: true,
          trailing: true,
          atomicFrom: planFrom,
          atomicTo: to,
          recordId: record.id,
          role: HTML_BREAK_WIDGET_ROLE,
        };
      }
      return {
        from: planFrom,
        to,
        widget: false,
        hiddenAfter: "stay",
        atomicFrom: planFrom,
        atomicTo: to,
        recordId: record.id,
        role: HTML_BREAK_TAG_ROLE,
      };
    }
    // 独占一行：吞掉前一个物理换行，避免普通软换行 + `<br>` 在视觉上多出一行。
    return {
      from: line.from - 1,
      to,
      widget: false,
      hiddenAfter: "next-row",
      atomicFrom: line.from - 1,
      atomicTo: hasNextLine ? line.to + 1 : line.to,
      recordId: record.id,
      role: HTML_BREAK_TAG_ROLE,
    };
  }
  if (atLineStart && hasPreviousLine) {
    if (previousLineClaimsNewline(index, state, line.from)) {
      // 上一行已经占用物理换行断行，行首 `<br>` 必须自己产出第二次断行。
      return {
        from: planFrom,
        to,
        widget: true,
        atomicFrom: planFrom,
        atomicTo: to,
        recordId: record.id,
        role: HTML_BREAK_WIDGET_ROLE,
      };
    }
    // 行首 `<br>`：上一行的物理换行已经提供断行，只隐藏标签本身。
    return {
      from: planFrom,
      to,
      widget: false,
      hiddenAfter: "stay",
      atomicFrom: line.from - 1,
      atomicTo: to,
      recordId: record.id,
      role: HTML_BREAK_TAG_ROLE,
    };
  }
  if (atLineEnd) {
    if (!hasNextLine) {
      // 文末行尾 `<br>`：没有物理换行可用，用挂件 + 零宽锚点撑出下一行。
      return {
        from: planFrom,
        to,
        widget: true,
        trailing: true,
        atomicFrom: planFrom,
        atomicTo: to,
        recordId: record.id,
        role: HTML_BREAK_WIDGET_ROLE,
      };
    }
    if (hasHardBreakAfterTagOnLine(index, state, to, line.to)) {
      // `<br>  \n`：`<br>` 与后随硬换行各是一次真实断行，标签必须继续产出断行。
      return {
        from: planFrom,
        to,
        widget: true,
        atomicFrom: planFrom,
        atomicTo: to,
        recordId: record.id,
        role: HTML_BREAK_WIDGET_ROLE,
      };
    }
    // 行尾 `<br>`：物理换行负责断行，只隐藏标签；标签后的光标落在下一行。
    const continuationEnd = structuralContinuationEnd(state, line.text, line.to + 1);
    return {
      from: planFrom,
      to,
      widget: false,
      hiddenAfter: "next-row",
      atomicFrom: planFrom,
      atomicTo: continuationEnd,
      plain: { from: planFrom, to: continuationEnd, text: "\n" },
      recordId: record.id,
      role: HTML_BREAK_TAG_ROLE,
    };
  }
  if (closingTail) {
    // 标签后只剩外层行内记录的闭合部分（`**甲<br>**`、`[甲<br>](./x)`）：
    // 紧随的物理换行负责断行，标签自身不产断行。装饰与纯文本都只覆盖标签本身
    // （闭合标记与物理换行都在范围之外，照常可编辑、照常计入纯文本）。
    return {
      from: planFrom,
      to,
      widget: false,
      hiddenAfter: "stay",
      atomicFrom: planFrom,
      atomicTo: to,
      plain: { from: planFrom, to, text: "" },
      recordId: record.id,
      role: HTML_BREAK_TAG_ROLE,
    };
  }
  // 行内 `<br>`：用受控 `<br>` 挂件提供视觉断行。
  return {
    from: planFrom,
    to,
    widget: true,
    atomicFrom: planFrom,
    atomicTo: to,
    recordId: record.id,
    role: HTML_BREAK_WIDGET_ROLE,
  };
}

/**
 * 行首隐藏前缀长度（空白 + 其它投影隐藏的块标记，如 `>` / `-`）。
 * 供硬换行按键与删空保护判断「下一行可见内容起点」。
 */
function hiddenLinePrefixLength(state: EditorState, lineFrom: number, lineTo: number): number {
  const index = state.field(markdownRangeIndexField, false);
  if (!index || lineTo <= lineFrom) {
    return 0;
  }
  let length = 0;
  while (
    lineFrom + length < lineTo &&
    isOnlyHiddenPrefix(index, state.doc, lineFrom, lineFrom + length + 1)
  ) {
    length += 1;
  }
  return length;
}

/**
 * 硬换行物理换行后的必要续行前缀（与所在行容器一致的部分）结束位置。
 * 只吞掉结构上同一项必需的引用标记/缩进前缀，不吞刻意多余空格或普通正文。
 */
function structuralContinuationEnd(
  state: EditorState,
  breakLineText: string,
  nextLineFrom: number,
): number {
  const doc = state.doc;
  if (nextLineFrom > doc.length) {
    return Math.min(nextLineFrom, doc.length);
  }
  const required = continuationPrefixForText(breakLineText);
  if (required.length === 0) {
    return nextLineFrom;
  }
  const nextLine = doc.lineAt(nextLineFrom);
  if (nextLine.from !== nextLineFrom || nextLine.to <= nextLine.from) {
    return nextLineFrom;
  }
  const hiddenLength = hiddenLinePrefixLength(state, nextLine.from, nextLine.to);
  const max = Math.min(required.length, hiddenLength);
  const text = doc.sliceString(nextLine.from, nextLine.to);
  let matched = 0;
  while (matched < max && text[matched] === required[matched]) {
    matched += 1;
  }
  return nextLineFrom + matched;
}

/**
 * 判断 `[lineFrom, tagFrom)` 内是否只有空白或被其它投影隐藏的块标记
 * （如 `>` / `-` / `#`），用于识别“行首 `<br>`”。
 */
function isOnlyHiddenPrefix(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  lineFrom: number,
  tagFrom: number,
): boolean {
  const text = doc.sliceString(lineFrom, tagFrom);
  if (text.trim().length === 0) {
    return true;
  }
  const covered = Array.from({ length: text.length }, () => false);
  for (const record of index.overlapping(lineFrom, tagFrom)) {
    for (const marker of record.markerRanges) {
      const start = Math.max(marker.from, lineFrom) - lineFrom;
      const end = Math.min(marker.to, tagFrom) - lineFrom;
      for (let i = start; i < end; i += 1) {
        covered[i] = true;
      }
    }
  }
  for (let i = 0; i < text.length; i += 1) {
    if (!covered[i] && !/\s/u.test(text[i] ?? "")) {
      return false;
    }
  }
  return true;
}

/**
 * 标签后是否只剩外层行内记录的闭合部分（`**`、`*`、`~~`、`](./x)` 等）。
 *
 * `**甲<br>**`、`[甲<br>](./x)` 这类形状里物理换行仍承担本行断行，标签不能再叠一次。
 * 只承认真实记录的外层范围与内容区，不靠字符白名单猜文本：
 * `甲<br>**`（无外层记录）与 `**甲<br>**  `（后有两个空格构成第二个硬换行）都不在此列。
 */
function isOnlyInlineClosingMarkers(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  from: number,
  lineTo: number,
): boolean {
  if (doc.sliceString(from, lineTo).trim().length === 0) {
    return false;
  }
  if (hasHardBreakWithin(index, from, lineTo)) {
    return false;
  }
  return index.overlapping(from, from).some((record) => {
    // 只看**包裹**这个标签的外层行内格式/链接记录；标签自身、容器与块级记录都不算。
    if (!INLINE_FORMAT_KINDS.has(record.kind) || record.contentRange === null) {
      return false;
    }
    if (record.fullRange.from >= from || record.fullRange.to < from) {
      return false;
    }
    // 标签必须结束在该记录内容区的末尾：之后只剩闭合标记与目的地。
    // `[甲<br>乙](./xy)` 里 `乙` 仍在内容区内，不属此列（那里需要真实断行）。
    if (record.contentRange.to !== from) {
      return false;
    }
    // 且标签之后到行尾只能剩语法（闭合标记 / 链接目的地 / 空白）。
    return isOnlyInlineSyntax(index, doc, from, lineTo);
  });
}

/**
 * 区间内是否有**额外的**真实 HardBreak（如标签后紧跟两个空格形成的第二个硬换行）。
 * 只认从 `from` 之后开始的记录，标签自身的记录不计入。
 */
function hasHardBreakWithin(index: MarkdownRangeIndex, from: number, to: number): boolean {
  return index
    .overlapping(from, to)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.from > from &&
        record.fullRange.to <= to + 1,
    );
}
