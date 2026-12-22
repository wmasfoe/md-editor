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
 * 配对反斜杠：标记左侧紧邻**偶数个（≥2）**连续反斜杠时，末尾那 1 个是为标记配对转义的
 * （`C:\\<br>`、`C:\\` + LF），它属于换行源码跨度，必须与标记一起隐藏，否则用户会看到
 * `C:\\` + 换行这种比键入时多一个反斜杠的视觉跳变。判据统一由
 * `markdown/line-break-paired-backslash.ts` 提供，与纯文本复制、表格单元格同一口径。
 *
 * 源码模式不产生装饰；标记不随当前行/选区/输入显形。
 */

import { StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { continuationPrefixComponentsAt } from "../../markdown/line-break-container-prefix.ts";
import { isSameParagraphSoftContinuation } from "../../markdown/line-break-plain.ts";
import { matchLineBreakLedHtmlBlock } from "../../markdown/line-break-html-block.ts";
import { hardBreakContinuationLengths } from "../../markdown/line-break-continuation.ts";
import { pairedBackslashStart } from "../../markdown/line-break-paired-backslash.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { refreshWysiwygProjectionEffect } from "../state/types.ts";
import { HardBreakWidget, HiddenBreakMarkerWidget } from "./line-break-widget.ts";
import {
  hasHardBreakAfterTagOnLine,
  isOnlyHiddenPrefix,
  isOnlyInlineClosingMarkers,
  previousLineClaimsNewline,
  structuralContinuationEnd,
} from "./line-break-projection-helpers.ts";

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

/**
 * 标记左侧配对反斜杠的文档坐标（没有时原样返回 `markerFrom`）。
 *
 * 只看**同一行内**紧邻的反斜杠，绝不跨物理换行把上一行的反斜杠算进来。
 */
function pairedBackslashFrom(state: EditorState, markerFrom: number): number {
  const line = state.doc.lineAt(markerFrom);
  const start = pairedBackslashStart(line.text, markerFrom - line.from);
  return start === null ? markerFrom : line.from + start;
}

/** 反斜杠 / 两个以上空格硬换行：隐藏换行前的标记，保留真实换行。 */
function planHardBreak(record: MarkdownRangeRecord, state: EditorState): LineBreakPlan | null {
  if (!isEffectiveHardBreakRecord(state, record)) {
    return null;
  }
  // 配对反斜杠（`C:\\` + LF 里末尾那个 `\`）属于换行源码跨度，与标记一起隐藏。
  const from = pairedBackslashFrom(state, record.fullRange.from);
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
  return {
    from,
    to: markerTo,
    widget: false,
    hiddenAfter: "stay",
    atomicFrom: from,
    atomicTo: continuation.contentStart,
    plain: { from, to: continuation.contentStart, text: "\n" },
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
  // 配对反斜杠属于标签源码跨度，与标签一起隐藏（`C:\\<br>` 显示 `C:\` + 换行）。
  const planFrom = pairedBackslashFrom(state, tagFrom);
  return {
    from: planFrom,
    to: tagTo,
    widget: false,
    hiddenAfter: "stay",
    atomicFrom: planFrom,
    atomicTo: tagTo,
    recordId: record.id,
    role: HTML_BREAK_TAG_ROLE,
  };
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
  return {
    from,
    to,
    widget: true,
    ...(trailing ? { trailing: true } : {}),
    atomicFrom: from,
    atomicTo: to,
    plain: { from, to, text: "\n" },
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
    // 配对反斜杠同样属于跨行标签的源码跨度。
    return planMultilineBreakTag(record, state, pairedBackslashFrom(state, from), to);
  }
  if (!isLineBreakHtmlTag(raw)) {
    return null;
  }
  // 配对反斜杠（`C:\\<br>` 里末尾那个 `\`）属于换行源码跨度：装饰、原子范围与
  // 纯文本复制都从它开始，因此 WYSIWYG 显示 `C:\` + 换行，与键入内容一致。
  // 行首/行尾判定仍用标签自身起点，配对反斜杠不改变「标签在行内还是独占一行」的语义。
  const planFrom = pairedBackslashFrom(state, from);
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
    // 上一行不是同段非空行（空行/块起始等）：不能吞掉分隔换行，否则视觉少一行。
    const previousLine = doc.lineAt(line.from - 1);
    if (!isSameParagraphSoftContinuation(previousLine.text, line.text)) {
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
      // 后有下一行：仅隐藏标签，复用后方物理换行。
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
    const nextLine = doc.lineAt(line.to + 1);
    const followingLine = nextLine.to < doc.length ? doc.lineAt(nextLine.to + 1) : null;
    if (!isSameParagraphSoftContinuation(line.text, nextLine.text, followingLine?.text ?? "")) {
      // 下一行是空行或新块起始：标签必须自己产出换行，不能把后续物理换行当自己的断行。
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
    // 行尾 `<br>`：同段软换行续行，物理换行负责断行，只隐藏标签；标签后的光标落在下一行。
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
