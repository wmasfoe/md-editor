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
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { continuationPrefixForText } from "../../markdown/line-break-prefix.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { refreshWysiwygProjectionEffect } from "../state/types.ts";

const HARD_BREAK_MARKER_ROLE = "hard-break-marker-hidden";
const HTML_BREAK_TAG_ROLE = "hard-break-tag-hidden";
const HTML_BREAK_WIDGET_ROLE = "hard-break-widget";
const ATOMIC_ROLE = "hard-break-atomic";

interface SimpleRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface TextRowMetrics {
  /** 文本盒顶部相对所在 `.cm-line` 顶部的偏移 */
  readonly offset: number;
  /** 文本盒高度 */
  readonly height: number;
}

/**
 * 受控的换行挂件：DOM 里只有一个 `<br>`，不携带任何用户属性。
 *
 * 外层用 `display: contents` 去掉自身的盒子：这样
 * - `getClientRects()` 为空，`posAtCoords` 不会把行尾空白区的点击吸附到挂件右侧（行尾）；
 * - 光标坐标由 `coordsAt` 按“断行前/后”给出，避免 `.cm-cursor` 停在上一行。
 */
export class HardBreakWidget extends WidgetType {
  constructor(readonly trailing = false) {
    super();
  }

  override eq(other: HardBreakWidget): boolean {
    return other.trailing === this.trailing;
  }

  override get lineBreaks(): number {
    return 1;
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-hard-break";
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.appendChild(document.createElement("br"));
    if (this.trailing) {
      // 文末没有后文时，`<br>` 自己不撑出第二行（浏览器行尾 br 不占高）；
      // 补一个零宽空格让第二行的行盒存在，光标才能落在真实的新行上。
      const anchor = document.createElement("span");
      anchor.setAttribute("aria-hidden", "true");
      anchor.textContent = "\u200b";
      wrapper.appendChild(anchor);
    }
    return wrapper;
  }

  override coordsAt(dom: HTMLElement, pos: number, _side: number) {
    const marker = dom.firstElementChild;
    const rect = (marker ?? dom).getBoundingClientRect();
    if (pos <= 0) {
      return { left: rect.right, right: rect.right, top: rect.top, bottom: rect.bottom };
    }
    const lineElement = dom.closest(".cm-line");
    const lineHeight = lineHeightOf(dom);
    const top = rect.top + lineHeight;
    const next = nextVisibleRectInLine(dom);
    const left = next?.left ?? lineElement?.getBoundingClientRect().left ?? rect.left;
    return { left, right: left, top, bottom: top + rect.height };
  }
}

/**
 * 仅隐藏标记时使用的挂件（硬换行标记 / 行首行尾 `<br>`）。
 * 同样 `display: contents` 避免参与 `posAtCoords` 命中；坐标按标记是否存在视觉断行给出。
 */
export class HiddenBreakMarkerWidget extends WidgetType {
  constructor(readonly after: "stay" | "next-row" = "stay") {
    super();
  }

  override eq(other: HiddenBreakMarkerWidget): boolean {
    return other.after === this.after;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = view.dom.ownerDocument.createElement("span");
    wrapper.className = "cm-md-hard-break-hidden";
    wrapper.setAttribute("aria-hidden", "true");
    return wrapper;
  }

  override coordsAt(dom: HTMLElement, pos: number, _side: number): SimpleRect | null {
    const line = dom.closest(".cm-line");
    if (!line) {
      return null;
    }
    if (pos <= 0) {
      return beforeMarkerRect(dom, line);
    }
    if (this.after === "next-row") {
      return nextRowRect(dom, line);
    }
    const next = nextVisibleRectInLine(dom);
    if (next) {
      return { left: next.left, right: next.left, top: next.top, bottom: next.bottom };
    }
    const prev = previousVisibleRect(dom);
    if (prev) {
      return { left: prev.right, right: prev.right, top: prev.top, bottom: prev.bottom };
    }
    return lineRowRect(dom, line);
  }
}

export const lineBreakProjectionTheme = EditorView.baseTheme({
  ".cm-md-hard-break": {
    display: "contents",
  },
  ".cm-md-hard-break-hidden": {
    display: "contents",
  },
});

function lineHeightOf(dom: HTMLElement): number {
  const line = dom.closest(".cm-line");
  if (line) {
    const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight);
    if (Number.isFinite(lineHeight) && lineHeight > 0) {
      return lineHeight;
    }
  }
  return dom.firstElementChild?.getBoundingClientRect().height || 0;
}

/** 收集节点在布局中的可见矩形（跳过零宽挂件缓冲 img，递归 display:contents 子节点）。 */
function visibleRectsOf(node: Node): readonly DOMRect[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    if (text.data.length === 0) {
      return [];
    }
    const range = text.ownerDocument.createRange();
    range.selectNodeContents(text);
    return Array.from(range.getClientRects()).filter((rect) => rect.height > 0);
  }
  if (!(node instanceof HTMLElement)) {
    return [];
  }
  if (node.classList.contains("cm-widgetBuffer")) {
    return [];
  }
  const own = Array.from(node.getClientRects()).filter((rect) => rect.height > 0);
  if (own.length > 0) {
    return own;
  }
  const out: DOMRect[] = [];
  for (const child of node.childNodes) {
    out.push(...visibleRectsOf(child));
  }
  return out;
}

function lineContentRects(line: Element): readonly DOMRect[] {
  const out: DOMRect[] = [];
  for (const child of line.childNodes) {
    out.push(...visibleRectsOf(child));
  }
  return out;
}

function previousVisibleRect(dom: HTMLElement): DOMRect | null {
  for (let sibling = dom.previousSibling; sibling; sibling = sibling.previousSibling) {
    const rects = visibleRectsOf(sibling);
    const last = rects[rects.length - 1];
    if (last) {
      return last;
    }
  }
  return null;
}

function nextVisibleRectInLine(dom: HTMLElement): DOMRect | null {
  for (let sibling = dom.nextSibling; sibling; sibling = sibling.nextSibling) {
    const rect = visibleRectsOf(sibling)[0];
    if (rect) {
      return rect;
    }
  }
  return null;
}

function nextLineElement(line: Element): Element | null {
  for (let sibling = line.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
    if (sibling.classList.contains("cm-line")) {
      return sibling;
    }
  }
  return null;
}

/** 取某个 `.cm-line` 第一段可见内容矩形（空行里是 CM 自带的 `<br>`）。 */
function firstContentRect(line: Element): DOMRect | null {
  return lineContentRects(line)[0] ?? null;
}

/** 采样编辑器里正常文本行的高度与顶部偏移，供没有可见内容的行推算行盒。 */
function sampleTextMetrics(dom: HTMLElement, line: Element): TextRowMetrics {
  const lineHeight = lineHeightOf(dom);
  const content = line.closest(".cm-content");
  if (content) {
    for (const candidate of content.querySelectorAll(".cm-line")) {
      const rect = firstContentRect(candidate);
      if (!rect) {
        continue;
      }
      const lineRect = candidate.getBoundingClientRect();
      return { offset: rect.top - lineRect.top, height: rect.height };
    }
  }
  return { offset: 0, height: lineHeight };
}

function lineRowRect(dom: HTMLElement, line: Element): SimpleRect {
  const lineRect = line.getBoundingClientRect();
  const metrics = sampleTextMetrics(dom, line);
  const top = lineRect.top + metrics.offset;
  return { left: lineRect.left, right: lineRect.left, top, bottom: top + metrics.height };
}

function beforeMarkerRect(dom: HTMLElement, line: Element): SimpleRect {
  const prev = previousVisibleRect(dom);
  if (prev) {
    return { left: prev.right, right: prev.right, top: prev.top, bottom: prev.bottom };
  }
  const next = nextVisibleRectInLine(dom);
  if (next) {
    return { left: next.left, right: next.left, top: next.top, bottom: next.bottom };
  }
  return lineRowRect(dom, line);
}

function nextRowRect(dom: HTMLElement, line: Element): SimpleRect {
  const metrics = sampleTextMetrics(dom, line);
  const nextLine = nextLineElement(line);
  if (nextLine) {
    // 用下一物理行的行盒顶部 + 正常文本偏移，而不是下一行内部（段落分隔行被压成 0.8 高）
    // 的内容矩形，避免硬换行后的光标取到被压缩分隔行的位置。
    const nextRect = nextLine.getBoundingClientRect();
    const top = nextRect.top + metrics.offset;
    return { left: nextRect.left, right: nextRect.left, top, bottom: top + metrics.height };
  }
  const lineRect = line.getBoundingClientRect();
  const lineHeight = lineHeightOf(dom);
  const top = lineRect.top + lineHeight + metrics.offset;
  return { left: lineRect.left, right: lineRect.left, top, bottom: top + metrics.height };
}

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
  const continuationEnd = structuralContinuationEnd(state, line.text, to);
  return {
    from,
    to: markerTo,
    widget: false,
    hiddenAfter: "stay",
    atomicFrom: from,
    atomicTo: continuationEnd,
    plain: { from, to: continuationEnd, text: "\n" },
    recordId: record.id,
    role: HARD_BREAK_MARKER_ROLE,
  };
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
  const trimmed = raw.trim();
  // 含其它内容或多行的混合 HTML 块保持原有 HTML 投影语义。
  if (trimmed.length === 0 || /[\r\n]/u.test(trimmed) || !isLineBreakHtmlTag(trimmed)) {
    return null;
  }
  const tagFrom = from + (raw.length - raw.trimStart().length);
  return buildHtmlBreakPlan(record, state, index, tagFrom, tagFrom + trimmed.length);
}

/** 行内 / 独占一行的 `<br>` 标签：只接受 `@md-editor/shared` 的整串精确判定。 */
function buildHtmlBreakPlan(
  record: MarkdownRangeRecord,
  state: EditorState,
  index: MarkdownRangeIndex,
  from: number,
  to: number,
): LineBreakPlan | null {
  if (!isLineBreakHtmlTag(state.sliceDoc(from, to))) {
    return null;
  }
  const doc = state.doc;
  const line = doc.lineAt(from);
  if (doc.lineAt(Math.max(from, to - 1)).number !== line.number) {
    // 跨行的畸形标签不处理，保留原样（不猜测）。
    return null;
  }
  const atLineStart = isOnlyHiddenPrefix(index, doc, line.from, from);
  const atLineEnd = doc.sliceString(to, line.to).trim().length === 0;
  const hasPreviousLine = line.from > 0;
  const hasNextLine = line.to < doc.length;
  if (atLineStart && atLineEnd) {
    if (!hasPreviousLine) {
      if (!hasNextLine) {
        // 文档只有独占的 `<br>`：用挂件 + 零宽锚点，光标在标签后落到下一行。
        return {
          from,
          to,
          widget: true,
          trailing: true,
          atomicFrom: from,
          atomicTo: to,
          recordId: record.id,
          role: HTML_BREAK_WIDGET_ROLE,
        };
      }
      // 文档开头的独占 `<br>`（Lezer 归为 HTMLBlock）：隐藏标签，后续物理换行仍是下一行。
      return {
        from,
        to,
        widget: false,
        hiddenAfter: "next-row",
        atomicFrom: from,
        atomicTo: line.to + 1,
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
    // 行首 `<br>`：上一行的物理换行已经提供断行，只隐藏标签本身。
    return {
      from,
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
        from,
        to,
        widget: true,
        trailing: true,
        atomicFrom: from,
        atomicTo: to,
        recordId: record.id,
        role: HTML_BREAK_WIDGET_ROLE,
      };
    }
    // 行尾 `<br>`：物理换行负责断行，只隐藏标签；标签后的光标落在下一行。
    const continuationEnd = structuralContinuationEnd(state, line.text, line.to + 1);
    return {
      from,
      to,
      widget: false,
      hiddenAfter: "next-row",
      atomicFrom: from,
      atomicTo: continuationEnd,
      plain: { from, to: continuationEnd, text: "\n" },
      recordId: record.id,
      role: HTML_BREAK_TAG_ROLE,
    };
  }
  // 行内 `<br>`：用受控 `<br>` 挂件提供视觉断行。
  return {
    from,
    to,
    widget: true,
    atomicFrom: from,
    atomicTo: to,
    recordId: record.id,
    role: HTML_BREAK_WIDGET_ROLE,
  };
}

/**
 * 行首隐藏前缀长度（空白 + 其它投影隐藏的块标记，如 `>` / `-`）。
 * 供硬换行按键与删空保护判断「下一行可见内容起点」。
 */
export function hiddenLinePrefixLength(
  state: EditorState,
  lineFrom: number,
  lineTo: number,
): number {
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
