/**
 * @file hard-break-clipboard.ts
 * @description 硬换行剪贴板：普通复制/剪切输出实际换行纯文本，并携带自有载荷
 * 让应用内粘贴按原文恢复硬换行写法；不信任与纯文本语义不一致或非自有来源的载荷。
 *
 * 边界：
 * - 源码模式不拦截（保留原文复制）；
 * - 表格组件内的复制/粘贴由表格自身处理；
 * - 只写入 text/plain 与自有 MIME，不写 text/html、不执行任何 HTML；
 * - 粘贴时只用自有载荷，且必须通过 `markdownHardBreakPlainText`（含选区片段兜底）与
 *   text/plain 的一致性校验；再按目标上下文挑选原文 / 可移植片段 / 受控 `<br>`。
 */

import { EditorSelection, Transaction, type EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  inlineBrMarkdownFragment,
  markdownFragmentHardBreaksSurvive,
  markdownHardBreakFragmentPlainText,
  markdownHardBreakPlainText,
  portableMarkdownFragment,
} from "../../markdown/line-break-plain.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { hardBreakPlainText } from "../projections/line-break-projection.ts";

export const HARD_BREAK_CLIPBOARD_MIME = "application/x-inkpoint-markdown-selection";
const PAYLOAD_VERSION = 1;

interface CopyRange {
  readonly from: number;
  readonly to: number;
}

interface CopyPlan {
  readonly plain: string;
  readonly markdown: string;
  readonly ranges: readonly CopyRange[];
  readonly linewise: boolean;
}

function isWysiwyg(state: EditorState): boolean {
  return (state.field(editorModeField, false) ?? "wysiwyg") === "wysiwyg";
}

function eventTargetsTable(event: Event): boolean {
  const target = event.target;
  return target instanceof Element && target.closest(".cm-md-table-widget") !== null;
}

function selectionTouchesTable(state: EditorState): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const tables = index.byKind("table");
  if (tables.length === 0) {
    return false;
  }
  return state.selection.ranges.some((range) =>
    tables.some((table) => range.from < table.fullRange.to && range.to > table.fullRange.from),
  );
}

/** 收集复制内容：普通选区逐段映射纯文本；空选区按 CodeMirror 行模式复制整行。 */
function buildCopyPlan(state: EditorState): CopyPlan | null {
  const doc = state.doc;
  const separator = state.lineBreak;
  const nonEmpty = state.selection.ranges.filter((range) => !range.empty);
  if (nonEmpty.length > 0) {
    const plainParts: string[] = [];
    const markdownParts: string[] = [];
    const ranges: CopyRange[] = [];
    for (const range of nonEmpty) {
      plainParts.push(hardBreakPlainText(state, range.from, range.to));
      markdownParts.push(state.sliceDoc(range.from, range.to));
      ranges.push({ from: range.from, to: range.to });
    }
    return {
      plain: plainParts.join(separator),
      markdown: markdownParts.join(separator),
      ranges,
      linewise: false,
    };
  }
  const plainParts: string[] = [];
  const markdownParts: string[] = [];
  const ranges: CopyRange[] = [];
  let lastLine = -1;
  for (const range of state.selection.ranges) {
    const line = doc.lineAt(range.from);
    if (line.number <= lastLine) {
      continue;
    }
    lastLine = line.number;
    plainParts.push(hardBreakPlainText(state, line.from, line.to));
    markdownParts.push(state.sliceDoc(line.from, line.to));
    ranges.push({ from: line.from, to: Math.min(doc.length, line.to + 1) });
  }
  return {
    plain: plainParts.join(separator),
    markdown: markdownParts.join(separator),
    ranges,
    linewise: true,
  };
}

function buildPayload(markdown: string): string {
  return JSON.stringify({ v: PAYLOAD_VERSION, markdown });
}

function parsePayload(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { v?: unknown }).v === PAYLOAD_VERSION &&
      typeof (parsed as { markdown?: unknown }).markdown === "string"
    ) {
      return (parsed as { markdown: string }).markdown;
    }
  } catch {
    return null;
  }
  return null;
}

export function handleCopyOrCut(event: ClipboardEvent, view: EditorView): boolean {
  const state = view.state;
  if (!isWysiwyg(state) || state.readOnly || eventTargetsTable(event)) {
    return false;
  }
  if (selectionTouchesTable(state)) {
    return false;
  }
  const data = event.clipboardData;
  if (!data) {
    return false;
  }
  const plan = buildCopyPlan(state);
  if (!plan || plan.ranges.length === 0) {
    return false;
  }
  // 纯文本与源码原文一致（无硬换行标记）：交回 CodeMirror 原生复制/剪切语义。
  if (plan.plain === plan.markdown) {
    return false;
  }
  // 行模式下若自有载荷无法通过语义校验（例如行尾孤立标记），交回原生路径。
  if (plan.linewise && markdownHardBreakPlainText(plan.markdown) !== plan.plain) {
    return false;
  }
  data.clearData();
  data.setData("text/plain", plan.plain);
  data.setData(HARD_BREAK_CLIPBOARD_MIME, buildPayload(plan.markdown));
  if (event.type === "cut") {
    view.dispatch({
      changes: plan.ranges,
      scrollIntoView: true,
      userEvent: "delete.cut",
      annotations: [authorizeWysiwygProtectedChange.of(true)],
    });
  }
  return true;
}

function isEditablePasteContext(state: EditorState): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return true;
  }
  return state.selection.ranges.every((range) =>
    index
      .overlapping(range.from, range.to)
      .every(
        (record) =>
          record.kind !== "table" &&
          record.kind !== "deferred-code" &&
          record.kind !== "inline-code" &&
          record.kind !== "frontmatter" &&
          record.kind !== "html" &&
          record.kind !== "mdx-jsx",
      ),
  );
}

/**
 * 在粘贴目标上下文中挑选可移植的 Markdown：
 * 1. 原文在目标结构里仍能保持真实换行且纯文本一致 → 保留原文（同结构原位贴回、整块复制）；
 * 2. 否则去掉片段携带的容器续行前缀（保留原标记写法）；
 * 3. 仍不安全/有歧义（如标题、容器边界、触发块语法）→ 受控 `<br>` 保障同一段。
 */
function choosePasteMarkdown(
  state: EditorState,
  range: { readonly from: number; readonly to: number },
  markdown: string,
  plain: string,
): string | null {
  const doc = state.doc;
  const prefixText = doc.sliceString(0, range.from);
  const suffixText = doc.sliceString(range.to);
  const expectedPlain =
    markdownHardBreakPlainText(prefixText) + plain + markdownHardBreakPlainText(suffixText);
  const matchesPlain = (fragment: string): boolean =>
    markdownHardBreakFragmentPlainText(fragment) === plain ||
    markdownHardBreakPlainText(fragment) === plain;
  const validInDestination = (fragment: string): boolean => {
    const candidate = prefixText + fragment + suffixText;
    return (
      markdownHardBreakPlainText(candidate) === expectedPlain &&
      markdownFragmentHardBreaksSurvive(candidate, range.from, fragment)
    );
  };
  const candidates = [
    markdown,
    portableMarkdownFragment(markdown),
    inlineBrMarkdownFragment(markdown),
  ];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    if (matchesPlain(candidate) && validInDestination(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function handleHardBreakPaste(event: ClipboardEvent, view: EditorView): boolean {
  const state = view.state;
  if (view.composing || !isWysiwyg(state) || state.readOnly || eventTargetsTable(event)) {
    return false;
  }
  const data = event.clipboardData;
  if (!data) {
    return false;
  }
  const rawPayload = data.getData(HARD_BREAK_CLIPBOARD_MIME);
  if (!rawPayload) {
    return false;
  }
  const markdown = parsePayload(rawPayload);
  if (markdown === null || markdown.length === 0) {
    return false;
  }
  // 自有载荷必须与随附的纯文本语义完全吻合（拒绝过期/拼凑/伪造的载荷）。
  // 选区片段可能缺少外层引用/列表前缀，用片段模式兜底再校验一次。
  const plain = data.getData("text/plain");
  if (
    markdownHardBreakPlainText(markdown) !== plain &&
    markdownHardBreakFragmentPlainText(markdown) !== plain
  ) {
    return false;
  }
  if (!isEditablePasteContext(state)) {
    return false;
  }
  let failed = false;
  const changes = state.changeByRange((range) => {
    const adapted = choosePasteMarkdown(state, range, markdown, plain);
    if (adapted === null) {
      failed = true;
      return { range };
    }
    return {
      changes: { from: range.from, to: range.to, insert: adapted },
      range: EditorSelection.cursor(range.from + adapted.length),
    };
  });
  if (failed) {
    return false;
  }
  view.dispatch(
    state.update({
      changes: changes.changes,
      selection: changes.selection,
      scrollIntoView: true,
      userEvent: "input.paste",
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    }),
  );
  return true;
}

export const hardBreakClipboardExtension: Extension = EditorView.domEventHandlers({
  copy(event, view) {
    return handleCopyOrCut(event, view);
  },
  cut(event, view) {
    return handleCopyOrCut(event, view);
  },
  paste(event, view) {
    return handleHardBreakPaste(event, view);
  },
});
