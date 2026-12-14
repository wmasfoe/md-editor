import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Range, Text } from "@codemirror/state";
import { Decoration, WidgetType, type EditorView } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { getWysiwygDiagnostics, type WysiwygDiagnostics } from "../../diagnostics.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { toggleTaskMarkerAt } from "../editing/task-toggle.ts";
import { CalloutHeaderWidget } from "../widgets/callout-widget.ts";

const taskWidgetListeners = new WeakMap<HTMLElement, readonly EventListener[]>();

function preventTaskWidgetSelection(event: Event): void {
  event.preventDefault();
}

type BlockKind = "quote" | "list-item-unordered" | "list-item-ordered" | "task";
type BlockRecord = MarkdownRangeRecord & { readonly kind: BlockKind };

export function buildBlockLayoutDecorations(
  record: MarkdownRangeRecord,
  state: EditorState,
  active = false,
): readonly Range<Decoration>[] {
  if (
    record.parserCoverage !== "complete" ||
    record.renderPolicy !== "marker-hidden" ||
    !isBlockRecord(record)
  ) {
    return [];
  }

  const decorations: Range<Decoration>[] = [];
  const doc = state.doc;

  // GFM Alert / Callout 警示框处理（> [!NOTE] 等）
  if (record.alert) {
    const alert = record.alert;
    const headerActive =
      state.selection.main.from <= alert.headerLineRange.to &&
      state.selection.main.to >= alert.headerLineRange.from;
    const startLine = doc.lineAt(record.fullRange.from);
    const safeTo =
      record.fullRange.to > record.fullRange.from &&
      doc.sliceString(record.fullRange.to - 1, record.fullRange.to) === "\n"
        ? record.fullRange.to - 1
        : record.fullRange.to;
    const endLine = doc.lineAt(safeTo);

    // 1. 为 Alert 内部各行挂载 Line Decoration（设置强调边框、浅色背景与圆角）
    for (let lineNo = startLine.number; lineNo <= endLine.number; lineNo++) {
      const curLine = doc.line(lineNo);
      const isFirst = lineNo === startLine.number;
      const isLast = lineNo === endLine.number;
      const isEmptyQuoteLine = /^\s*>\s*$/.test(curLine.text);

      const classNames = [
        "cm-md-block-line",
        "cm-md-block-line--quote",
        "cm-md-alert",
        `cm-md-alert--${alert.alertType}`,
        isFirst ? "cm-md-alert--first" : "",
        isLast ? "cm-md-alert--last" : "",
        isEmptyQuoteLine ? "cm-md-alert--empty" : "",
      ]
        .filter(Boolean)
        .join(" ");

      decorations.push(
        Decoration.line({
          class: classNames,
          attributes: {
            "data-markdown-kind": "quote",
            "data-alert-type": alert.alertType,
          },
          wysiwygRecordId: record.id,
          wysiwygRole: "alert-line",
        }).range(curLine.from),
      );
    }

    // 2. 挂载 Marker 与 Widget Replace 装饰
    for (const marker of record.markerRanges) {
      const markerLine = doc.lineAt(marker.from);
      if (markerLine.number === startLine.number) {
        // Reveal the real header source when selected; keep it editable in this state.
        if (headerActive) continue;
        decorations.push(
          Decoration.replace({
            widget: new CalloutHeaderWidget(alert.alertType, alert.title, record.id),
            inclusive: false,
            wysiwygRecordId: record.id,
            wysiwygRole: "alert-header-widget",
          }).range(markerLine.from, markerLine.to),
        );
      } else {
        // 后续行：标准隐藏 `>` 标记（所见即所得模式下不可见）
        const replacement = markerReplacementRange(state, record.kind, marker);
        decorations.push(
          Decoration.replace({
            inclusive: false,
            wysiwygRecordId: record.id,
            wysiwygRole: "quote-marker-hidden",
          }).range(replacement.from, replacement.to),
        );
      }
    }

    return decorations;
  }

  // 普通 Blockquote 或 List / Task
  for (const marker of record.markerRanges) {
    const replacement = markerReplacementRange(state, record.kind, marker);
    if (record.kind === "quote") {
      // 引用块在所见即所得模式下完全隐藏 `>` 标记（由行级左边框与背景提供视觉层次）
      decorations.push(
        Decoration.replace({
          inclusive: false,
          wysiwygRecordId: record.id,
          wysiwygRole: "quote-marker-hidden",
        }).range(replacement.from, replacement.to),
      );
    } else {
      const widget =
        record.kind === "task"
          ? new TaskCheckboxWidget({
              recordId: record.id,
              from: marker.from,
              to: marker.to,
              checked: isCheckedTaskMarker(state.sliceDoc(marker.from, marker.to)),
              diagnostics: getWysiwygDiagnostics(state),
            })
          : new BlockMarkerWidget(record.kind, visibleMarker(state, record, marker, active));
      decorations.push(
        Decoration.replace({
          widget,
          inclusive: false,
          wysiwygRecordId: record.id,
          wysiwygRole: `${record.kind}-marker-hidden`,
        }).range(replacement.from, replacement.to),
      );
    }
    decorations.push(
      Decoration.line({
        class: blockLineClass(record.kind),
        attributes: { "data-markdown-kind": record.kind },
        wysiwygRecordId: record.id,
        wysiwygRole: `${record.kind}-line`,
      }).range(state.doc.lineAt(marker.from).from),
    );
  }
  return decorations;
}

export function buildBlockAtomicRanges(
  record: MarkdownRangeRecord,
  state: EditorState,
): readonly Range<Decoration>[] {
  return getBlockProtectedRanges(record, state).map((range) =>
    Decoration.mark({
      wysiwygRecordId: record.id,
      wysiwygRole: `${record.kind}-marker-atomic`,
    }).range(range.from, range.to),
  );
}

export function getBlockProtectedRanges(
  record: MarkdownRangeRecord,
  state: EditorState,
): readonly SourceRange[] {
  if (
    record.parserCoverage !== "complete" ||
    record.renderPolicy !== "marker-hidden" ||
    !isBlockRecord(record)
  ) {
    return [];
  }

  // Only the projected header is protected. A disclosed header is ordinary source.
  if (record.alert) {
    const doc = state.doc;
    const startLine = doc.lineAt(record.fullRange.from);
    const headerActive =
      state.selection.main.from <= startLine.to && state.selection.main.to >= startLine.from;
    const ranges: SourceRange[] = headerActive ? [] : [{ from: startLine.from, to: startLine.to }];

    for (const marker of record.markerRanges) {
      if (doc.lineAt(marker.from).number !== startLine.number) {
        ranges.push(markerReplacementRange(state, record.kind, marker));
      }
    }
    return ranges;
  }

  return record.markerRanges.map((marker) => markerReplacementRange(state, record.kind, marker));
}

export class BlockMarkerWidget extends WidgetType {
  constructor(
    readonly kind: Exclude<BlockRecord["kind"], "quote" | "task">,
    readonly label: string,
  ) {
    super();
  }

  eq(other: BlockMarkerWidget): boolean {
    return this.kind === other.kind && this.label === other.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const marker = view.dom.ownerDocument.createElement("span");
    marker.className = `cm-md-block-marker cm-md-block-marker--${this.kind}`;
    marker.dataset.markdownKind = this.kind;
    marker.setAttribute("aria-hidden", "true");
    marker.textContent = this.label;
    return marker;
  }
}

export interface TaskCheckboxWidgetValue {
  readonly recordId: string;
  readonly from: number;
  readonly to: number;
  readonly checked: boolean;
  readonly diagnostics: WysiwygDiagnostics | null;
}

export class TaskCheckboxWidget extends WidgetType {
  constructor(readonly value: TaskCheckboxWidgetValue) {
    super();
  }

  eq(other: TaskCheckboxWidget): boolean {
    return (
      this.value.recordId === other.value.recordId &&
      this.value.from === other.value.from &&
      this.value.to === other.value.to &&
      this.value.checked === other.value.checked
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const checkbox = view.dom.ownerDocument.createElement("span");
    checkbox.className = "cm-md-task-checkbox";
    checkbox.setAttribute("role", "checkbox");
    checkbox.setAttribute("tabindex", "-1");
    checkbox.setAttribute("aria-label", "Toggle task");
    updateTaskCheckboxDom(checkbox, this.value);

    const toggle: EventListener = (event) => {
      event.preventDefault();
      const from = Number.parseInt(checkbox.dataset.taskFrom ?? "", 10);
      const to = Number.parseInt(checkbox.dataset.taskTo ?? "", 10);
      const recordId = checkbox.dataset.taskRecordId;
      if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && recordId) {
        toggleTaskMarkerAt(view, { recordId, from, to });
      }
    };
    checkbox.addEventListener("pointerdown", preventTaskWidgetSelection);
    checkbox.addEventListener("click", toggle);
    taskWidgetListeners.set(checkbox, [preventTaskWidgetSelection, toggle]);
    this.value.diagnostics?.recordWidgetLifecycle("task", "create");
    return checkbox;
  }

  updateDOM(dom: HTMLElement, _view: EditorView, _previous: this): boolean {
    updateTaskCheckboxDom(dom, this.value);
    this.value.diagnostics?.recordWidgetLifecycle("task", "update");
    return true;
  }

  destroy(dom: HTMLElement): void {
    const listeners = taskWidgetListeners.get(dom);
    if (listeners) {
      dom.removeEventListener("pointerdown", listeners[0]);
      dom.removeEventListener("click", listeners[1]);
      taskWidgetListeners.delete(dom);
    }
    this.value.diagnostics?.recordWidgetLifecycle("task", "destroy");
  }
}

function updateTaskCheckboxDom(dom: HTMLElement, value: TaskCheckboxWidgetValue): void {
  dom.dataset.taskRecordId = value.recordId;
  dom.dataset.taskFrom = String(value.from);
  dom.dataset.taskTo = String(value.to);
  dom.setAttribute("aria-checked", String(value.checked));
  dom.classList.toggle("cm-md-task-checkbox--checked", value.checked);
}

export function markerReplacementRange(
  state: EditorState,
  kind: BlockRecord["kind"],
  marker: SourceRange,
): SourceRange {
  if (kind === "task") {
    return marker;
  }
  const lineEnd = state.doc.lineAt(marker.to).to;
  let to = marker.to;
  const maximumPadding = kind === "quote" ? 1 : Number.POSITIVE_INFINITY;
  while (
    to < lineEnd &&
    to - marker.to < maximumPadding &&
    /[\t ]/u.test(state.sliceDoc(to, to + 1))
  ) {
    to += 1;
  }
  return { from: marker.from, to };
}

function isBlockRecord(record: MarkdownRangeRecord): record is BlockRecord {
  return ["quote", "list-item-unordered", "list-item-ordered", "task"].includes(record.kind);
}

function isCheckedTaskMarker(marker: string): boolean {
  return marker === "[x]" || marker === "[X]";
}

function visibleMarker(
  state: EditorState,
  record: Exclude<BlockRecord, { kind: "quote" | "task" }>,
  marker: SourceRange,
  active: boolean,
): string {
  if (record.kind === "list-item-unordered") {
    return "•";
  }
  const source = state.sliceDoc(marker.from, marker.to);
  // 激活（光标/选区落入该项）显示源码真实字节；非激活显示父列表起点 + 项索引的编号。
  if (active) {
    return source;
  }
  return orderedListMarkerLabels(state).get(marker.from) ?? source;
}

function blockLineClass(kind: BlockRecord["kind"]): string {
  return `cm-md-block-line cm-md-block-line--${kind}`;
}

/**
 * 非激活态有序列表编号：父列表**首个列表项实际起点** + 项内索引（CommonMark §5.2/§5.3）。
 *
 * - 有序列表的 start number 取自第一项标记（`003.` → 3，`0.` → 0），后续项输入号被忽略；
 * - 嵌套列表各有自己的起点；不同分隔符（`.` / `)`）或跨容器（列表被其它块隔开）各自从头计。
 *
 * 禁止按显示行号或为每一项重复扫描全列表：此处按语法树**单次遍历**建立
 * `markerFrom -> 显示标签` 映射，并以语法树对象为键缓存（同一份文档/树只算一次），
 * 投影层每个列表项只是 O(1) 查表。源码字节零改动：标签只用于 `BlockMarkerWidget` 显示。
 */
interface OrderedListContext {
  readonly start: number;
  count: number;
}

interface NumberingCacheEntry {
  readonly doc: Text;
  readonly labels: ReadonlyMap<number, string>;
}

const numberingCache = new WeakMap<Tree, NumberingCacheEntry>();

/**
 * 当前文档里「有序列表项标记起点 → 非激活显示标签」映射。
 * 未收录的标记（解析未覆盖/非有序列表）由调用方回退到源码原文（fail-closed）。
 */
export function orderedListMarkerLabels(state: EditorState): ReadonlyMap<number, string> {
  const tree = ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
  const cached = numberingCache.get(tree);
  if (cached && cached.doc === state.doc) {
    return cached.labels;
  }
  const labels = buildOrderedListMarkerLabels(tree, state.doc);
  numberingCache.set(tree, { doc: state.doc, labels });
  return labels;
}

function buildOrderedListMarkerLabels(tree: Tree, doc: Text): ReadonlyMap<number, string> {
  const labels = new Map<number, string>();
  const contexts: Array<OrderedListContext | null> = [];
  tree.iterate({
    enter(node) {
      if (node.name === "BulletList") {
        contexts.push(null);
        return;
      }
      if (node.name === "OrderedList") {
        contexts.push(createOrderedListContext(node.node, doc));
        return;
      }
      if (node.name !== "ListItem") {
        return;
      }
      const context = contexts[contexts.length - 1];
      if (!context) {
        return;
      }
      const mark = directListChild(node.node, "ListMark");
      if (!mark) {
        return;
      }
      const delimiter = doc.sliceString(mark.from, mark.to).at(-1);
      if (delimiter !== "." && delimiter !== ")") {
        return;
      }
      labels.set(mark.from, `${context.start + context.count}${delimiter}`);
      context.count += 1;
    },
    leave(node) {
      if (node.name === "OrderedList" || node.name === "BulletList") {
        contexts.pop();
      }
    },
  });
  return labels;
}

function createOrderedListContext(node: SyntaxNode, source: Text): OrderedListContext | null {
  const firstItem = directListChild(node, "ListItem");
  const mark = firstItem ? directListChild(firstItem, "ListMark") : null;
  if (!mark) {
    return null;
  }
  const match = /^(\d{1,9})([.)])$/u.exec(source.sliceString(mark.from, mark.to));
  if (!match) {
    return null;
  }
  return { start: Number.parseInt(match[1]!, 10), count: 0 };
}

function directListChild(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) {
      return child;
    }
  }
  return null;
}
