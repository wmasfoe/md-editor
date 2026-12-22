import type { EditorState, Line, Range } from "@codemirror/state";
import { Decoration, WidgetType, type EditorView } from "@codemirror/view";
import { getWysiwygDiagnostics, type WysiwygDiagnostics } from "../../diagnostics.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { containerPrefixContribution } from "../../markdown/line-break-container-prefix.ts";
import { isPendingQuoteLine } from "../editing/quote-prefix-input.ts";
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

    // 1. 为 Alert 内部可投影的行挂载 Line Decoration（设置强调边框、浅色背景与圆角）。
    // 首行始终保留警示框标题投影；后续行按普通引用 marker 的尾部空白门控处理，
    // 没有显式 marker 的懒续行仍属于警示框正文。
    const projectedLineNumbers: number[] = [];
    for (let lineNo = startLine.number; lineNo <= endLine.number; lineNo++) {
      const lineMarkers = record.markerRanges.filter(
        (marker) => doc.lineAt(marker.from).number === lineNo,
      );
      const projectable =
        lineNo === startLine.number ||
        lineMarkers.length === 0 ||
        lineMarkers.some((marker) => isProjectedBlockMarker(record, marker, state));
      if (projectable) {
        projectedLineNumbers.push(lineNo);
      }
    }
    const lastProjectedLineNumber = projectedLineNumbers.at(-1);
    for (const lineNo of projectedLineNumbers) {
      const curLine = doc.line(lineNo);
      const isFirst = lineNo === startLine.number;
      const isLast = lineNo === lastProjectedLineNumber;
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
      } else if (isProjectedBlockMarker(record, marker, state)) {
        // 后续行：仅当 `>` 后有空格/Tab（或属于多行引用的空分隔行）时隐藏标记。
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
    if (!isProjectedBlockMarker(record, marker, state)) {
      continue;
    }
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
    } else if (
      record.kind === "list-item-unordered" &&
      hasProjectedTaskMarkerOnLine(state, marker)
    ) {
      // 任务项只显示复选框：隐藏无序列表圆点，但保留既有 marker 替换范围
      // （不吞掉行首/嵌套缩进空白），并继续参与原子范围以免光标落进隐藏标记。
      decorations.push(
        Decoration.replace({
          inclusive: false,
          wysiwygRecordId: record.id,
          wysiwygRole: "list-item-unordered-marker-hidden",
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
          : new BlockMarkerWidget(record.kind, visibleMarker(state, record, marker));
      decorations.push(
        Decoration.replace({
          widget,
          inclusive: false,
          wysiwygRecordId: record.id,
          wysiwygRole: `${record.kind}-marker-hidden`,
        }).range(replacement.from, replacement.to),
      );
    }
    decorations.push(blockLineDecoration(record, doc.lineAt(marker.from).from));
  }
  // 合法省略 marker 的引用 lazy continuation：按已解析 quote 容器归属挂同一行边线，
  // 只补行级装饰、不改写任何原始字节。只由最内层 quote owner 补一次，避免嵌套重复。
  if (
    record.kind === "quote" &&
    record.markerRanges.some((marker) => isProjectedBlockMarker(record, marker, state))
  ) {
    const startLine = doc.lineAt(record.fullRange.from);
    const safeTo =
      record.fullRange.to > record.fullRange.from &&
      doc.sliceString(record.fullRange.to - 1, record.fullRange.to) === "\n"
        ? record.fullRange.to - 1
        : record.fullRange.to;
    const endLine = doc.lineAt(safeTo);
    const markerLineNumbers = new Set(
      record.markerRanges.map((marker) => doc.lineAt(marker.from).number),
    );
    for (let lineNumber = startLine.number; lineNumber <= endLine.number; lineNumber += 1) {
      if (markerLineNumbers.has(lineNumber)) {
        continue;
      }
      const line = doc.line(lineNumber);
      if (line.text.trim().length === 0) {
        continue;
      }
      const resolved = resolveQuoteLine(state, line);
      if (!resolved || resolved.records.at(-1) !== record) {
        continue;
      }
      decorations.push(blockLineDecoration(record, line.from));
    }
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
      if (
        doc.lineAt(marker.from).number !== startLine.number &&
        isProjectedBlockMarker(record, marker, state)
      ) {
        ranges.push(markerReplacementRange(state, record.kind, marker));
      }
    }
    return ranges;
  }

  return record.markerRanges
    .filter((marker) => isProjectedBlockMarker(record, marker, state))
    .map((marker) => markerReplacementRange(state, record.kind, marker));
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

/**
 * 当前行是否已有可投影的任务复选框（用于去除任务项重复的无序列表圆点）。
 * 只认同一物理行上完整覆盖的 task record，避免解析未完成或其它行记录误吞普通列表 marker。
 */
function hasProjectedTaskMarkerOnLine(state: EditorState, marker: SourceRange): boolean {
  const line = state.doc.lineAt(marker.from);
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  return index.overlapping(line.from, line.to).some((record) => {
    if (
      record.kind !== "task" ||
      record.parserCoverage !== "complete" ||
      record.renderPolicy !== "marker-hidden"
    ) {
      return false;
    }
    return record.markerRanges.some(
      (taskMarker) =>
        state.doc.lineAt(taskMarker.from).from === line.from &&
        isProjectedBlockMarker(record, taskMarker, state),
    );
  });
}

function isBlockRecord(record: MarkdownRangeRecord): record is BlockRecord {
  return ["quote", "list-item-unordered", "list-item-ordered", "task"].includes(record.kind);
}

export interface QuoteLinePrefix {
  readonly prefix: string;
  readonly segments: readonly string[];
  readonly depth: number;
  readonly content: string;
}

/** 行文本解析与已解析 quote 容器链合成的统一引用行模型。 */
export interface ResolvedQuoteLine extends QuoteLinePrefix {
  readonly records: readonly MarkdownRangeRecord[];
  readonly parsed: QuoteLinePrefix | null;
  readonly hasMarkerOnLine: boolean;
  readonly hasProjectedMarkerOnLine: boolean;
  /** 去掉尾随空白的当前层前缀，用于插入空引用分隔行。 */
  readonly separator: string;
}

/** 解析行首连续引用标记（`> `、`> > ` 等），得到完整前缀、嵌套层数与正文内容。 */
export function parseQuoteLinePrefix(text: string): QuoteLinePrefix | null {
  const match = /^((?:[ \t]*> ?)+)/u.exec(text);
  if (!match) {
    return null;
  }
  const prefix = match[1];
  const segments = prefix.match(/[ \t]*> ?/gu) ?? [];
  if (segments.length === 0) {
    return null;
  }
  return { prefix, segments, depth: segments.length, content: text.slice(prefix.length) };
}

/**
 * 以 range-index 中真实 quote 容器链为准解析当前物理行：
 * - 前缀/层级沿用各层 quote 首行真实 marker 写法（支持 `> `、`> `、`>123` 等旧文档形态）；
 * - 合法省略全部或部分 `>` marker 的 lazy continuation 仍归属已解析 quote 容器，
 *   `depth`/`prefix` 取自容器链而不是行文本；`content` 仅在行文本确有显式 marker 时裁掉它。
 */
export function resolveQuoteLine(state: EditorState, line: Line): ResolvedQuoteLine | null {
  if (line.from === line.to) {
    return null;
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  const records = index
    .overlapping(line.from, line.to)
    .filter(
      (record) =>
        record.kind === "quote" &&
        record.parserCoverage === "complete" &&
        record.renderPolicy === "marker-hidden",
    )
    .toSorted(
      (left, right) =>
        left.fullRange.from - right.fullRange.from || right.fullRange.to - left.fullRange.to,
    );
  if (records.length === 0) {
    return null;
  }
  const segments = records
    .map((record) => {
      let contribution = containerPrefixContribution(state.doc, record);
      const firstLine = state.doc.lineAt(record.fullRange.from);
      if (record.fullRange.from > firstLine.from) {
        const leadingIndent = state.doc.sliceString(firstLine.from, record.fullRange.from);
        const hasOuterContainer = index
          .overlapping(firstLine.from, firstLine.to)
          .some(
            (other) =>
              other.id !== record.id &&
              other.parserCoverage === "complete" &&
              (other.kind === "quote" ||
                other.kind === "list-item-unordered" ||
                other.kind === "list-item-ordered") &&
              other.fullRange.from < record.fullRange.from,
          );
        if (/^[ \t]*$/u.test(leadingIndent) && !hasOuterContainer) {
          contribution = leadingIndent + contribution;
        }
      }
      return contribution;
    })
    .filter((component) => component.length > 0);
  if (segments.length === 0) {
    return null;
  }
  const prefix = segments.join("");
  const parsed = parseQuoteLinePrefix(line.text);
  const markersOnLine = records.flatMap((record) =>
    record.markerRanges.filter((marker) => state.doc.lineAt(marker.from).from === line.from),
  );
  const hasMarkerOnLine = markersOnLine.length > 0;
  const hasProjectedMarkerOnLine = records.some((record) =>
    record.markerRanges.some(
      (marker) =>
        state.doc.lineAt(marker.from).from === line.from &&
        isProjectedBlockMarker(record, marker, state),
    ),
  );
  const lastMarker = markersOnLine.toSorted((left, right) => left.to - right.to).at(-1);
  let content = parsed ? parsed.content : line.text;
  if (lastMarker) {
    let contentStart = lastMarker.to;
    const nextCharacter = state.doc.sliceString(contentStart, contentStart + 1);
    if (nextCharacter === " " || nextCharacter === "\t") {
      contentStart += 1;
    }
    content = line.text.slice(Math.max(0, Math.min(line.text.length, contentStart - line.from)));
  }
  return {
    records,
    segments,
    prefix,
    separator: prefix.replace(/[ \t]+$/u, ""),
    depth: records.length,
    content,
    parsed,
    hasMarkerOnLine,
    hasProjectedMarkerOnLine,
  };
}

/**
 * 块级 marker 是否允许投影。
 *
 * 列表与标题仍严格要求 marker 后紧跟空格/Tab（裸 `-` / `1.` / `#` 保持普通可编辑文本）。
 *
 * 引用按 CommonMark 0.31.2 例 229 / GFM 例 207：
 * - 已解析且真实有效的引用 marker（`>123`、`>中文`、`>>nested`、列表内引用）在已有文档、
 *   导入或粘贴的原始 Markdown 中按其结构投影；只有本次在普通正文直接键入、尚未提交的
 *   无空格前缀保持待输入手感（pendingQuotePrefixField），避免逐字输入时视觉跳变；
 * - 多行引用中 `>` 后只剩空白的纯空分隔行仍照常隐藏；
 * - 单行裸 `>`（record 无可见正文）保持占位裸标记门控不投影。
 */
export function isProjectedBlockMarker(
  record: MarkdownRangeRecord,
  marker: SourceRange,
  state: EditorState,
): boolean {
  // 任务列表保持既有逻辑：外层列表项已通过空白门控，checkbox 自身始终投影。
  if (record.kind === "task") {
    return true;
  }
  if (record.kind !== "quote") {
    return markerFollowedBySpace(state, marker);
  }
  if (markerFollowedBySpace(state, marker)) {
    return true;
  }
  if (isPendingQuoteLine(state, state.doc.lineAt(marker.from).from)) {
    return false;
  }
  if (isQuoteEmptySeparatorMarker(record, marker, state)) {
    return true;
  }
  return quoteRecordHasVisibleContent(record, state);
}

/** 引用 record 是否包含 marker 之外的真实可见正文（区分 `>123` 与占位裸 `>`）。 */
function quoteRecordHasVisibleContent(record: MarkdownRangeRecord, state: EditorState): boolean {
  const doc = state.doc;
  const startLine = doc.lineAt(record.fullRange.from);
  const safeTo =
    record.fullRange.to > record.fullRange.from &&
    doc.sliceString(record.fullRange.to - 1, record.fullRange.to) === "\n"
      ? record.fullRange.to - 1
      : record.fullRange.to;
  const endLine = doc.lineAt(safeTo);
  for (let lineNumber = startLine.number; lineNumber <= endLine.number; lineNumber += 1) {
    const line = doc.line(lineNumber);
    const lineText =
      lineNumber === startLine.number
        ? line.text.slice(Math.max(0, record.fullRange.from - line.from))
        : line.text;
    const parsed = parseQuoteLinePrefix(lineText);
    if (parsed ? parsed.content.trim().length > 0 : lineText.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function markerFollowedBySpace(state: EditorState, marker: SourceRange): boolean {
  const lineEnd = state.doc.lineAt(marker.to).to;
  return marker.to < lineEnd && /[\t ]/u.test(state.sliceDoc(marker.to, marker.to + 1));
}

function isQuoteEmptySeparatorMarker(
  record: MarkdownRangeRecord,
  marker: SourceRange,
  state: EditorState,
): boolean {
  if (record.kind !== "quote") {
    return false;
  }
  const doc = state.doc;
  const startLine = doc.lineAt(record.fullRange.from);
  const safeTo =
    record.fullRange.to > record.fullRange.from &&
    doc.sliceString(record.fullRange.to - 1, record.fullRange.to) === "\n"
      ? record.fullRange.to - 1
      : record.fullRange.to;
  const endLine = doc.lineAt(safeTo);
  if (startLine.number >= endLine.number) {
    return false;
  }
  if (!record.markerRanges.some((candidate) => markerFollowedBySpace(state, candidate))) {
    return false;
  }
  const remainder = state.sliceDoc(marker.to, doc.lineAt(marker.to).to);
  return /^[\t ]*$/u.test(remainder);
}

/**
 * 该行若属于通过投影的引用行，返回解析后的引用前缀信息；否则返回 null。
 */
function projectedQuoteLineOn(state: EditorState, line: Line): QuoteLinePrefix | null {
  const resolved = resolveQuoteLine(state, line);
  if (!resolved) {
    return null;
  }
  const nonAlertRecords = resolved.records.filter((record) => !record.alert);
  if (nonAlertRecords.length === 0) {
    return null;
  }
  if (resolved.hasMarkerOnLine) {
    const projected = nonAlertRecords.some((record) =>
      record.markerRanges.some(
        (marker) =>
          state.doc.lineAt(marker.from).from === line.from &&
          isProjectedBlockMarker(record, marker, state),
      ),
    );
    if (!projected) {
      return null;
    }
  } else {
    if (line.text.trim().length === 0) {
      return null;
    }
    const projectedOwner = nonAlertRecords.some((record) =>
      record.markerRanges.some((marker) => isProjectedBlockMarker(record, marker, state)),
    );
    if (!projectedOwner) {
      return null;
    }
  }
  return {
    prefix: resolved.prefix,
    segments: resolved.segments,
    depth: resolved.depth,
    content: resolved.content,
  };
}

/**
 * 多行引用块内夹在引用正文（或刚生成的新段空 `> ` 行）之间的纯空引用分隔行行号。
 *
 * 例如 `> 第一段\n>\n> 第二段` 的第 2 行 `>`：上方是引用正文、下方是同块引用行；
 * 段落分隔投影会对其压 0.5 倍行高并加入 atomic ranges，使引用内段落间距达到 1.5x
 * 且垂直方向键自动跨过（不会停靠在被隐藏的 `>` 分隔行上）。
 */
export function findQuoteParagraphSeparatorLines(state: EditorState): readonly number[] {
  const doc = state.doc;
  if (doc.lines < 3) {
    return [];
  }
  const separators: number[] = [];
  for (let lineNumber = 2; lineNumber < doc.lines; lineNumber += 1) {
    const line = doc.line(lineNumber);
    const current = projectedQuoteLineOn(state, line);
    if (!current || current.content.trim().length > 0) {
      continue;
    }
    const previous = projectedQuoteLineOn(state, doc.line(lineNumber - 1));
    if (!previous || previous.content.trim().length === 0) {
      continue;
    }
    if (!projectedQuoteLineOn(state, doc.line(lineNumber + 1))) {
      continue;
    }
    separators.push(lineNumber);
  }
  return separators;
}

function isCheckedTaskMarker(marker: string): boolean {
  return marker === "[x]" || marker === "[X]";
}

function visibleMarker(
  state: { sliceDoc(from: number, to: number): string },
  record: Exclude<BlockRecord, { kind: "quote" | "task" }>,
  marker: SourceRange,
): string {
  if (record.kind === "list-item-unordered") {
    return "•";
  }
  return state.sliceDoc(marker.from, marker.to);
}

function blockLineClass(kind: BlockRecord["kind"]): string {
  return `cm-md-block-line cm-md-block-line--${kind}`;
}

function blockLineDecoration(record: MarkdownRangeRecord, lineFrom: number): Range<Decoration> {
  return Decoration.line({
    class: blockLineClass(record.kind as BlockRecord["kind"]),
    attributes: { "data-markdown-kind": record.kind },
    wysiwygRecordId: record.id,
    wysiwygRole: `${record.kind}-line`,
  }).range(lineFrom);
}
