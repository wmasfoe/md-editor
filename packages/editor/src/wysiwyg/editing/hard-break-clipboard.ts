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

import {
  EditorSelection,
  Transaction,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import {
  adaptHardBreakFragmentContext,
  validateHardBreakFragmentPrefixes,
} from "../../markdown/line-break-fragment-context.ts";
import {
  hardBreakFragmentSites,
  inlineBrMarkdownFragment,
  markdownFragmentHardBreaksSurvive,
  markdownHardBreakFragmentPlainText,
  markdownHardBreakPlainText,
  markdownLinewiseHardBreakPlainText,
  portableMarkdownFragment,
} from "../../markdown/line-break-plain.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { isWysiwygPasteAllowed } from "../state/change-protection.ts";
import { isCodeContext, isValidUrl } from "../input/smart-paste.ts";
import {
  hardBreakPlainText,
  lineBreakProjectionField,
} from "../projections/line-break-projection.ts";
import { isEditableHardBreakContext } from "./hard-break-context.ts";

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
  readonly sourcePrefixes: readonly string[] | undefined;
}

interface ParsedPayload {
  readonly markdown: string;
  readonly sourcePrefixes: readonly string[] | null;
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

/** 从源文档真实容器推导每个片段硬换行对应的结构续行前缀；不自洽时省略该可选数据。 */
function collectCopySourcePrefixes(
  state: EditorState,
  markdown: string,
  markdownParts: readonly string[],
  ranges: readonly CopyRange[],
): readonly string[] | undefined {
  const pieces: { readonly mdFrom: number; readonly srcFrom: number; readonly length: number }[] =
    [];
  let mdFrom = 0;
  for (let index = 0; index < markdownParts.length; index += 1) {
    const part = markdownParts[index] ?? "";
    const range = ranges[index];
    if (!range) {
      return undefined;
    }
    pieces.push({ mdFrom, srcFrom: range.from, length: part.length });
    mdFrom += part.length + state.lineBreak.length;
  }
  const prefixes: string[] = [];
  for (const site of hardBreakFragmentSites(markdown)) {
    const piece = pieces.find(
      (candidate) =>
        site.from >= candidate.mdFrom && site.from < candidate.mdFrom + candidate.length,
    );
    if (!piece) {
      return undefined;
    }
    prefixes.push(continuationPrefixAt(state, piece.srcFrom + (site.from - piece.mdFrom)));
  }
  return validateHardBreakFragmentPrefixes(markdown, prefixes) ? prefixes : undefined;
}

/** 空选区整行纯文本：覆盖行尾硬换行/标签跨到下一行续行前缀的 plain 替换，再去掉行终止符。 */
function linewisePlainText(
  state: EditorState,
  line: { readonly from: number; readonly to: number },
): string {
  const doc = state.doc;
  const lineEnd = line.to < doc.length ? line.to + 1 : line.to;
  let end = lineEnd;
  const replacements = state.field(lineBreakProjectionField, false)?.plainReplacements ?? [];
  for (const replacement of replacements) {
    if (replacement.from >= line.from && replacement.from < lineEnd && replacement.to > end) {
      end = replacement.to;
    }
  }
  const plain = hardBreakPlainText(state, line.from, Math.min(end, doc.length));
  return plain.endsWith(state.lineBreak) ? plain.slice(0, -state.lineBreak.length) : plain;
}

function buildCopyPlan(
  state: EditorState,
  plainParts: readonly string[],
  markdownParts: readonly string[],
  ranges: readonly CopyRange[],
  linewise: boolean,
): CopyPlan {
  const markdown = markdownParts.join(state.lineBreak);
  return {
    plain: plainParts.join(state.lineBreak),
    markdown,
    ranges,
    linewise,
    sourcePrefixes: collectCopySourcePrefixes(state, markdown, markdownParts, ranges),
  };
}

/**
 * 行模式单行的自有载荷：同行已有硬换行时去掉断尾标记，其余保持原文。
 *
 * 无选区复制的是单条物理行，末行标记不会携带下行内容：保留它只会把新行降级为软换行
 * 或露出源码，所以只在同行已有真实硬换行时剥离。纯文本与载荷都由已验证的
 * `markdownLinewiseHardBreakPlainText` 推导，两者按构造一致。
 */
function linewiseLinePayload(
  state: EditorState,
  line: { readonly from: number; readonly to: number },
): { readonly markdown: string; readonly plain: string } {
  const markdownSlice = state.sliceDoc(line.from, line.to);
  const plain = linewisePlainText(state, line);
  if (!plain.includes("\n")) {
    return { markdown: markdownSlice, plain };
  }
  const markdown = trimLinewiseDanglingMarkers(markdownSlice);
  return { markdown, plain: markdownLinewiseHardBreakPlainText(markdown) };
}

/** 收集复制内容：普通选区逐段映射纯文本；空选区按 CodeMirror 行模式复制整行。 */
function buildCopyPlanFromSelection(state: EditorState): CopyPlan | null {
  const doc = state.doc;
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
    return buildCopyPlan(state, plainParts, markdownParts, ranges, false);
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
    const payload = linewiseLinePayload(state, line);
    plainParts.push(payload.plain);
    markdownParts.push(payload.markdown);
    ranges.push({ from: line.from, to: Math.min(doc.length, line.to + 1) });
  }
  return buildCopyPlan(state, plainParts, markdownParts, ranges, true);
}

function buildPayload(
  markdown: string,
  sourcePrefixes: readonly string[] | undefined,
  linewise: boolean,
): string {
  return JSON.stringify({
    v: PAYLOAD_VERSION,
    markdown,
    ...(sourcePrefixes ? { sourcePrefixes } : {}),
    ...(linewise ? { linewise: true } : {}),
  });
}

function parsePayload(raw: string): ParsedPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { v?: unknown }).v === PAYLOAD_VERSION &&
      typeof (parsed as { markdown?: unknown }).markdown === "string"
    ) {
      let sourcePrefixes: readonly string[] | null = null;
      if (Object.hasOwn(parsed, "sourcePrefixes")) {
        const value = (parsed as { sourcePrefixes?: unknown }).sourcePrefixes;
        if (
          !Array.isArray(value) ||
          !value.every(
            (entry): entry is string => typeof entry === "string" && /^[ \t>]*$/u.test(entry),
          )
        ) {
          return null;
        }
        sourcePrefixes = value;
      }
      let linewise = false;
      if (Object.hasOwn(parsed, "linewise")) {
        const value = (parsed as { linewise?: unknown }).linewise;
        if (typeof value !== "boolean") {
          return null;
        }
        linewise = value;
      }
      return {
        markdown: (parsed as { markdown: string }).markdown,
        sourcePrefixes,
        linewise,
      };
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
  const plan = buildCopyPlanFromSelection(state);
  if (!plan || plan.ranges.length === 0) {
    return false;
  }
  // 纯文本与源码原文一致（无硬换行标记）：交回 CodeMirror 原生复制/剪切语义。
  if (plan.plain === plan.markdown) {
    return false;
  }
  // 行模式下若自有载荷无法通过行尾语义校验，交回原生路径。
  if (plan.linewise && markdownLinewiseHardBreakPlainText(plan.markdown) !== plan.plain) {
    return false;
  }
  data.clearData();
  data.setData("text/plain", plan.plain);
  data.setData(
    HARD_BREAK_CLIPBOARD_MIME,
    buildPayload(plan.markdown, plan.linewise ? undefined : plan.sourcePrefixes, plan.linewise),
  );
  if (event.type === "cut") {
    view.dispatch({
      changes: plan.ranges,
      scrollIntoView: true,
      userEvent: "delete.cut",
      ...(plan.linewise ? {} : { annotations: [authorizeWysiwygProtectedChange.of(true)] }),
    });
  }
  return true;
}

function isEditablePasteContext(state: EditorState): boolean {
  return state.selection.ranges.every((range) =>
    isEditableHardBreakContext(state, range.from, range.to),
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
  sourcePrefixes: readonly string[] | null,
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
  const adapted =
    sourcePrefixes === null
      ? null
      : adaptHardBreakFragmentContext(
          markdown,
          sourcePrefixes,
          continuationPrefixAt(state, range.from),
        );
  if (sourcePrefixes !== null && adapted === null) {
    return null;
  }
  const candidates = [
    ...(adapted === null ? [] : [adapted]),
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

/**
 * 行模式载荷中跨在**同一物理行内部**的硬换行原文；没有时返回 `null`。
 *
 * 判据只用载荷自身已验证的换行纯文本（`markdownLinewiseHardBreakPlainText`，与投影同源）：
 * 该行真实可见纯文本包含内部 LF 时才存在行内换行；行尾标记（`甲\\`、`甲  `、`甲<br>`）
 * 由整行复制追加的行尾 LF 提供真实换行，不产生内部 LF。代码、转义与属性内的尖括号
 * 都不参与判定，因此不会误判。
 */
function linewiseInlineMarkdown(markdown: string): string | null {
  return markdownLinewiseHardBreakPlainText(markdown).includes("\n")
    ? trimLinewiseDanglingMarkers(markdown)
    : null;
}

/**
 * 去掉行模式载荷末尾的断尾标记（行尾反斜杠 / 两个以上空格 / 行尾换行标签）。
 *
 * 这些标记在整行复制时不会携带下行内容，额外制造硬换行只会把新行变成软换行或露出源码，
 * 所以同行已有硬换行时只保留同行原文、丢弃断尾标记。判据同样只用已验证的纯文本：
 * 从后向前找到第一个“纯文本与整行模式一致”的前缀，它就是去掉断尾标记的原文。
 */
function trimLinewiseDanglingMarkers(markdown: string): string {
  const target = markdownLinewiseHardBreakPlainText(markdown);
  if (markdownHardBreakPlainText(markdown) === target) {
    return markdown;
  }
  for (let end = markdown.length - 1; end >= 0; end -= 1) {
    const candidate = markdown.slice(0, end);
    if (markdownHardBreakPlainText(candidate) === target) {
      return candidate;
    }
  }
  return markdown;
}

/** 纯文本回退规格：与 CodeMirror 原生 text/plain 粘贴一致，单事务替换各选区。 */
function plainTextPasteSpec(state: EditorState, plain: string): TransactionSpec {
  const replaced = state.changeByRange((range) => ({
    changes: { from: range.from, to: range.to, insert: plain },
    range: EditorSelection.cursor(range.from + plain.length, -1),
  }));
  return {
    changes: replaced.changes,
    selection: replaced.selection,
    scrollIntoView: true,
    userEvent: "input.paste",
    annotations: [Transaction.addToHistory.of(true)],
  };
}

/**
 * 在事务进入过滤器之前向保护层查询。
 *
 * `state.update` 默认会先跑 `wysiwygChangeProtection`：被拒绝的事务会被替换成
 * `docChanged=false` 的占位事务，再查就会把“已拒绝”误判为“允许”并绕过保护。
 * `filter:false` 保留意图变更，仅用于保护层判定。
 */
function isProtectedPasteAllowed(state: EditorState, spec: TransactionSpec): boolean {
  return isWysiwygPasteAllowed(state.update({ ...spec, filter: false }));
}

function dispatchAuthorizedPaste(view: EditorView, spec: TransactionSpec): void {
  view.dispatch(
    view.state.update({
      ...spec,
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    }),
  );
}

/**
 * 交回浏览器/CodeMirror 默认粘贴前，确认它仍会受保护层约束。
 *
 * CodeMirror 内置粘贴最终把 text/plain 作为普通事务派发，会经过
 * `wysiwygChangeProtection`；但排在前面的 smart paste 可能因富文本 HTML、
 * 选中文字包 URL 或代码环境带授权注解直接写入，这些情况下不能交回默认路径。
 */
function defaultPasteRespectsProtection(
  event: ClipboardEvent,
  state: EditorState,
  plain: string,
): boolean {
  const data = event.clipboardData;
  if (!data) {
    return false;
  }
  if (data.getData("text/html").trim().length > 0) {
    return false;
  }
  const hasNonEmptySelection = state.selection.ranges.some((range) => !range.empty);
  if (hasNonEmptySelection && isValidUrl(plain.trim())) {
    return false;
  }
  return !state.selection.ranges.some((range) => isCodeContext(state, range.from, range.to));
}

/**
 * 受保护的行级/硬换行粘贴被拒绝后的回退。
 *
 * 1. 先走既有纯文本粘贴路径（同样需通过保护策略）；允许则单事务写入并进入撤销栈；
 * 2. 纯文本同样被拒绝说明目标真正不可写：只有默认路径仍受保护时才交回浏览器；
 *    否则显式让普通事务走保护过滤器，产生标准拒绝提示且不改文档。
 */
function fallbackAfterProtectedPasteRejection(
  event: ClipboardEvent,
  view: EditorView,
  plain: string,
): boolean {
  const state = view.state;
  const fallbackSpec = plainTextPasteSpec(state, plain);
  if (isProtectedPasteAllowed(state, fallbackSpec)) {
    dispatchAuthorizedPaste(view, fallbackSpec);
    return true;
  }
  if (defaultPasteRespectsProtection(event, state, plain)) {
    return false;
  }
  // 不携带授权注解：由保护过滤器拒绝并产生标准提示/诊断，文档与撤销栈不变。
  view.dispatch(state.update(fallbackSpec));
  return true;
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
  const payload = parsePayload(rawPayload);
  if (!payload || payload.markdown.length === 0) {
    return false;
  }
  const { markdown, sourcePrefixes, linewise } = payload;
  // 自有载荷必须与随附的纯文本语义完全吻合（拒绝过期/拼凑/伪造的载荷）。
  // 选区片段可能缺少外层引用/列表前缀，用片段模式兜底再校验一次。
  const plain = data.getData("text/plain");
  if (linewise) {
    if (markdownLinewiseHardBreakPlainText(markdown) !== plain) {
      return false;
    }
  } else if (
    markdownHardBreakPlainText(markdown) !== plain &&
    markdownHardBreakFragmentPlainText(markdown) !== plain
  ) {
    return false;
  }
  if (sourcePrefixes !== null && !validateHardBreakFragmentPrefixes(markdown, sourcePrefixes)) {
    return false;
  }
  if (!isEditablePasteContext(state)) {
    return false;
  }
  if (linewise) {
    // 行内硬换行（同一物理行内的 `<br>` / 反斜杠）随整行复制时，纯文本插入会把标签降级成软换行。
    // 这类载荷仍走带目标上下文校验的原文保留路径，其余整行复制保持纯文本语义。
    // 载荷末尾的断尾标记（行尾反斜杠 / 双空格 / 行尾标签）没有携带下行内容，
    // 只保留同行原有硬换行，不额外制造硬换行也不露出源码。
    const inlinePayload = linewiseInlineMarkdown(markdown);
    const replaced = state.changeByRange((range) => {
      if (inlinePayload !== null) {
        const inlinePlain = markdownHardBreakPlainText(inlinePayload);
        if (!range.empty) {
          const adapted = choosePasteMarkdown(
            state,
            range,
            inlinePayload,
            inlinePlain,
            sourcePrefixes,
          );
          const insert = adapted ?? plain;
          return {
            changes: { from: range.from, to: range.to, insert },
            range: EditorSelection.cursor(range.from + insert.length),
          };
        }
        const line = state.doc.lineAt(range.from);
        const adapted = choosePasteMarkdown(
          state,
          { from: line.from, to: line.from },
          inlinePayload,
          inlinePlain,
          sourcePrefixes,
        );
        if (adapted !== null) {
          const insert = `${adapted}${state.lineBreak}`;
          return {
            changes: { from: line.from, insert },
            range: EditorSelection.cursor(line.from + insert.length, -1),
          };
        }
      }
      if (!range.empty) {
        return {
          changes: { from: range.from, to: range.to, insert: plain },
          range: EditorSelection.cursor(range.from + plain.length),
        };
      }
      const line = state.doc.lineAt(range.from);
      const insert = `${plain}${state.lineBreak}`;
      return {
        changes: { from: line.from, insert },
        range: EditorSelection.cursor(line.from + insert.length, -1),
      };
    });
    const linewiseSpec: TransactionSpec = {
      changes: replaced.changes,
      selection: replaced.selection,
      scrollIntoView: true,
      userEvent: "input.paste",
      annotations: [Transaction.addToHistory.of(true)],
    };
    // 先问保护层：受保护语义（表格 / 围栏代码 / HTML / MDX 块、受保护 marker/atom）
    // 下粘贴不得绕过保护层；被拒绝时先退回纯文本粘贴，只有安全时才交回浏览器默认路径。
    if (!isProtectedPasteAllowed(state, linewiseSpec)) {
      return fallbackAfterProtectedPasteRejection(event, view, plain);
    }
    dispatchAuthorizedPaste(view, linewiseSpec);
    return true;
  }
  let failed = false;
  const changes = state.changeByRange((range) => {
    const adapted = choosePasteMarkdown(state, range, markdown, plain, sourcePrefixes);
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
  const pasteSpec: TransactionSpec = {
    changes: changes.changes,
    selection: changes.selection,
    scrollIntoView: true,
    userEvent: "input.paste",
    annotations: [Transaction.addToHistory.of(true)],
  };
  if (!isProtectedPasteAllowed(state, pasteSpec)) {
    return fallbackAfterProtectedPasteRejection(event, view, plain);
  }
  dispatchAuthorizedPaste(view, pasteSpec);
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
