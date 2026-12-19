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
import { isLineBreakHtmlTag } from "@md-editor/shared";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { refreshWysiwygProjectionEffect } from "../state/types.ts";

const HARD_BREAK_MARKER_ROLE = "hard-break-marker-hidden";
const HTML_BREAK_TAG_ROLE = "hard-break-tag-hidden";
const HTML_BREAK_WIDGET_ROLE = "hard-break-widget";
const ATOMIC_ROLE = "hard-break-atomic";

/** 受控的换行挂件：DOM 里只有一个 `<br>`，不携带任何用户属性。 */
export class HardBreakWidget extends WidgetType {
  override eq(_other: HardBreakWidget): boolean {
    return true;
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
    return wrapper;
  }
}

interface LineBreakPlan {
  /** 需要隐藏/替换的源码范围 */
  readonly from: number;
  readonly to: number;
  /** 是否用受控 `<br>` 挂件替换（否则仅隐藏文本，由文档换行提供断行） */
  readonly widget: boolean;
  /** 光标必须整体跨过的范围（原子范围） */
  readonly atomicFrom: number;
  readonly atomicTo: number;
  readonly recordId: string;
  readonly role: string;
}

export interface LineBreakProjectionState {
  readonly mode: "wysiwyg" | "source";
  readonly rangeIndexVersion: number;
  readonly decorations: DecorationSet;
  readonly atomicRanges: DecorationSet;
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
  return [lineBreakProjectionField];
}

function compileLineBreakProjection(state: EditorState): LineBreakProjectionState {
  const mode = state.field(editorModeField, false) ?? "wysiwyg";
  const index = state.field(markdownRangeIndexField, false);
  if (mode === "source" || !index) {
    return emptyProjection(mode, index?.version ?? 0);
  }
  const decorations: Range<Decoration>[] = [];
  const atomicRanges: Range<Decoration>[] = [];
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
        ...(plan.widget ? { widget: new HardBreakWidget() } : {}),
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
  }
  return Object.freeze({
    mode,
    rangeIndexVersion: index.version,
    decorations: decorations.length ? Decoration.set(decorations, true) : Decoration.none,
    atomicRanges: atomicRanges.length ? Decoration.set(atomicRanges, true) : Decoration.none,
  });
}

function emptyProjection(mode: "wysiwyg" | "source", version: number): LineBreakProjectionState {
  return Object.freeze({
    mode,
    rangeIndexVersion: version,
    decorations: Decoration.none,
    atomicRanges: Decoration.none,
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
    return planHtmlBreakTag(record, state, index);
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
  return {
    from,
    to: markerTo,
    widget: false,
    atomicFrom: from,
    atomicTo: to,
    recordId: record.id,
    role: HARD_BREAK_MARKER_ROLE,
  };
}

/** 行内 / 独占一行的 `<br>` 标签：只接受 `@md-editor/shared` 的整串精确判定。 */
function planHtmlBreakTag(
  record: MarkdownRangeRecord,
  state: EditorState,
  index: MarkdownRangeIndex,
): LineBreakPlan | null {
  const from = record.fullRange.from;
  const to = record.fullRange.to;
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
      // 文档开头的独占 `<br>`（Lezer 会直接归为 HTMLBlock），此处不接管。
      return null;
    }
    // 独占一行：吞掉前一个物理换行，避免普通软换行 + `<br>` 在视觉上多出一行。
    return {
      from: line.from - 1,
      to,
      widget: false,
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
      atomicFrom: line.from - 1,
      atomicTo: to,
      recordId: record.id,
      role: HTML_BREAK_TAG_ROLE,
    };
  }
  if (atLineEnd) {
    // 行尾 `<br>`：物理换行负责断行；没有后文时（文末）只隐藏标签。
    return {
      from,
      to,
      widget: false,
      atomicFrom: from,
      atomicTo: hasNextLine ? line.to + 1 : to,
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
