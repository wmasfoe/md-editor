/**
 * @file hard-break-commands.ts
 * @description 硬换行编辑语义：Shift+Enter 同段硬换行、本次会话待完成换行的回写转换，
 * 以及删空/改块导致硬换行失效时的同事务保护。
 *
 * 边界：
 * - 仅编辑层；不接管普通 Enter（由 markdown-commands / paragraph-commands 负责）；
 * - 表格单元格内换行由表格组件自己处理（本模块跳过 table / code / 行内代码等上下文）；
 * - 会话状态只记录本次由 Shift+Enter 创建的换行；文档整体替换或切到源码模式即清空，
 *   打开既有文档不重写已有 `<br>` / 反斜杠写法。
 */

import { isolateHistory } from "@codemirror/commands";
import {
  ChangeSet,
  EditorSelection,
  type EditorState,
  type Extension,
  Prec,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";
import {
  continuationPrefixAt,
  continuationPrefixComponentsAt,
  hasVisibleDocumentContent,
} from "../../markdown/line-break-container-prefix.ts";
import { hardBreakContinuationLengths } from "../../markdown/line-break-continuation.ts";
import { guardedLineBreakInsert, LINE_BREAK_TAG } from "../../markdown/line-break-guard.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { hardBreakProtectionExtension } from "./hard-break-protection.ts";
import { setProseSplitStateEffect } from "./prose-split.ts";

const HARD_BREAK_INSERT = "\\\n";
const BLOCK_INTERRUPT_TAIL_LIMIT = 12;

interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** 用于确认 `\\\n<prefix>` 是否真的解析成硬换行（复用编辑器同一套 Markdown 扩展）。 */
const hardBreakSafetyParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

export interface HardBreakSessionEntry {
  readonly from: number;
  readonly to: number;
  readonly kind: "tag" | "slash";
  /** 创建/转换时写入的源码原文（`<br>` 或标记 + 换行 + 续行前缀） */
  readonly expected: string;
  /** 用户在本次会话中主动输入的换行标记写法（默认反斜杠 `\\`） */
  readonly markerText?: string;
  /** 为防止反斜杠转义而在 `<br>` 前补的保护空格数量（删除该换行时一并清除） */
  readonly guard?: number;
  /** 创建待定 `<br>` 时所属真实容器的续行前缀（输入正文转回硬换行时复用） */
  readonly continuationPrefix?: string;
}

const EMPTY_SESSION: readonly HardBreakSessionEntry[] = Object.freeze([]);

const setHardBreakSessionEffect = StateEffect.define<readonly HardBreakSessionEntry[]>();
const addHardBreakSessionEntryEffect = StateEffect.define<HardBreakSessionEntry>();

/**
 * 本次会话由 Shift+Enter 创建的换行（`<br>` 与已转换的反斜杠换行）。
 * 文档整体替换 / 切源码模式清空；普通编辑仅映射位置并校验原文仍然存在。
 */
export const hardBreakSessionField = StateField.define<readonly HardBreakSessionEntry[]>({
  create() {
    return EMPTY_SESSION;
  },
  update(entries, transaction) {
    if ((transaction.state.field(editorModeField, false) ?? "wysiwyg") === "source") {
      return EMPTY_SESSION;
    }
    const setEffect = transaction.effects.find((effect) => effect.is(setHardBreakSessionEffect));
    if (setEffect) {
      return freezeEntries(validateEntries(setEffect.value, transaction.newDoc));
    }
    if (!transaction.docChanged) {
      return entries;
    }
    if (replacesWholeDocument(transaction)) {
      return EMPTY_SESSION;
    }
    const mapped = mapSessionEntries(entries, transaction.changes, transaction.newDoc);
    const additions = transaction.effects.flatMap((effect) =>
      effect.is(addHardBreakSessionEntryEffect) ? [effect.value] : [],
    );
    if (additions.length === 0) {
      return mapped;
    }
    return freezeEntries(validateEntries([...mapped, ...additions], transaction.newDoc));
  },
});

function replacesWholeDocument(transaction: {
  readonly changes: ChangeSet;
  readonly startState: EditorState;
}): boolean {
  const length = transaction.startState.doc.length;
  if (length === 0) {
    return false;
  }
  let whole = false;
  transaction.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === length) {
      whole = true;
    }
  });
  return whole;
}

function mapSessionEntries(
  entries: readonly HardBreakSessionEntry[],
  changes: ChangeSet,
  newDoc: Text,
): readonly HardBreakSessionEntry[] {
  const out: HardBreakSessionEntry[] = [];
  for (const entry of entries) {
    const from = changes.mapPos(entry.from, 1);
    const to = changes.mapPos(entry.to, -1);
    if (to > from) {
      out.push({ ...entry, from, to });
    }
  }
  return freezeEntries(validateEntries(out, newDoc));
}

function validateEntries(
  entries: readonly HardBreakSessionEntry[],
  doc: Text,
): readonly HardBreakSessionEntry[] {
  return entries.filter(
    (entry) =>
      entry.to > entry.from &&
      entry.to <= doc.length &&
      doc.sliceString(entry.from, entry.to) === entry.expected,
  );
}

function freezeEntries(
  entries: readonly HardBreakSessionEntry[],
): readonly HardBreakSessionEntry[] {
  if (entries.length === 0) {
    return EMPTY_SESSION;
  }
  return Object.freeze(
    entries.toSorted((left, right) => left.from - right.from).map((entry) => Object.freeze(entry)),
  );
}

function isWysiwygState(state: EditorState): boolean {
  return (state.field(editorModeField, false) ?? "wysiwyg") === "wysiwyg";
}

/** 表格 / 代码 / 行内代码 / frontmatter / 整块 HTML 与 MDX 不走普通正文硬换行语义。 */
function isEditableHardBreakContext(state: EditorState, from: number, to: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return true;
  }
  return !index.overlapping(from, to).some((record) => {
    switch (record.kind) {
      case "table":
      case "deferred-code":
      case "inline-code":
      case "frontmatter":
      case "html":
      case "mdx-jsx":
        return true;
      default:
        return false;
    }
  });
}

/** 既有 HardBreak 记录的续行（结构前缀 + 额外 ASCII 空白）在下一行中的结束位置。 */
function hardBreakContinuationEnd(
  state: EditorState,
  record: { readonly fullRange: { readonly from: number; readonly to: number } },
): number {
  const doc = state.doc;
  const breakLine = doc.lineAt(record.fullRange.from);
  const nextLine = doc.lineAt(record.fullRange.to);
  return (
    nextLine.from + hardBreakContinuationLengths(breakLine.text, nextLine.text).continuationLength
  );
}

function findHardBreak(
  node: SyntaxNode,
  breakStart: number,
  markerLength: number,
): { readonly parent: SyntaxNode | null } | null {
  if (
    node.name === "HardBreak" &&
    node.from === breakStart &&
    node.to === breakStart + markerLength
  ) {
    return { parent: node.parent };
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const found = findHardBreak(child, breakStart, markerLength);
    if (found) {
      return found;
    }
  }
  return null;
}

/**
 * 候选文档是否在 `breakStart` 处形成真实硬换行，且换行后的正文仍属于同一父节点。
 * `markerLength` = 标记文本长度 + 换行符 1（反斜杠/两个空格为 3，四个空格为 5）。
 */
function hasSafeHardBreak(
  source: string,
  breakStart: number,
  prefixLength: number,
  markerLength = 2,
): boolean {
  const tree = hardBreakSafetyParser.parse(source);
  const found = findHardBreak(tree.topNode, breakStart, markerLength);
  if (!found?.parent) {
    return false;
  }
  return found.parent.to >= breakStart + markerLength + prefixLength + 1;
}

interface TrailingHardBreakMarker {
  readonly text: string;
}

/** 读取行内光标前的硬换行标记（至少两个 ASCII 行尾空格，或奇数个反斜杠中的最后一个）。 */
function trailingHardBreakMarker(before: string): TrailingHardBreakMarker | null {
  const spaces = / {2,}$/u.exec(before)?.[0];
  if (spaces) {
    return { text: spaces };
  }
  let count = 0;
  for (let index = before.length - 1; index >= 0 && before[index] === "\\"; index -= 1) {
    count += 1;
  }
  return count % 2 === 1 ? { text: "\\" } : null;
}

function restoreOnBackspaceEffect(
  state: EditorState,
  from: number,
  insertedLength: number,
  exitCursor: number,
): StateEffect<unknown> {
  return setProseSplitStateEffect.of({
    freshParagraphStarts: Object.freeze([]),
    restore: {
      inverseChanges: [{ from, to: from + insertedLength, insert: "" }],
      restoreSelection: state.selection,
      exitCursor,
    },
  });
}

export function insertHardBreak(
  view: EditorView,
  options: { readonly restoreOnBackspace?: boolean } = {},
): boolean {
  const state = view.state;
  if (view.composing || !isWysiwygState(state)) {
    return false;
  }
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const range = state.selection.main;
  if (!isEditableHardBreakContext(state, range.from, range.to)) {
    return false;
  }
  const doc = state.doc;
  const line = doc.lineAt(range.from);
  const prefix = continuationPrefixAt(state, range.from);
  const hasFollowingContent = doc.sliceString(range.to, line.to).trim().length > 0;
  if (hasFollowingContent) {
    const inserted = `${HARD_BREAK_INSERT}${prefix}`;
    const candidate = doc.sliceString(0, range.from) + inserted + doc.sliceString(range.to);
    if (hasSafeHardBreak(candidate, range.from, prefix.length)) {
      view.dispatch(
        state.update({
          changes: { from: range.from, to: range.to, insert: inserted },
          selection: EditorSelection.cursor(range.from + inserted.length),
          scrollIntoView: true,
          userEvent: "input.insertLine",
          effects: [
            addHardBreakSessionEntryEffect.of({
              from: range.from,
              to: range.from + inserted.length,
              kind: "slash",
              expected: inserted,
              markerText: "\\",
            }),
            ...(options.restoreOnBackspace
              ? [
                  restoreOnBackspaceEffect(
                    state,
                    range.from,
                    inserted.length,
                    range.from + inserted.length,
                  ),
                ]
              : []),
          ],
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
        }),
      );
      return true;
    }
  }
  // 段末（或反斜杠写法不安全）先保存为 `<br>`：立即显示下一行，输入后文再安全回写。
  // 紧贴未转义反斜杠后直接插 `<br>` 会被反斜杠转义成字面文本，先垫一个空格保持标签有效。
  const guarded = guardedLineBreakInsert(doc, range.from);
  const insertedTag = guarded.insert;
  const tagFrom = range.from + guarded.tagOffset;
  const tagTo = tagFrom + LINE_BREAK_TAG.length;
  view.dispatch(
    state.update({
      changes: { from: range.from, to: range.to, insert: insertedTag },
      selection: EditorSelection.cursor(tagTo),
      scrollIntoView: true,
      userEvent: "input.insertLine",
      effects: [
        addHardBreakSessionEntryEffect.of({
          from: tagFrom,
          to: tagTo,
          kind: "tag",
          expected: LINE_BREAK_TAG,
          markerText: "\\",
          continuationPrefix: prefix,
          ...(guarded.guard > 0 ? { guard: guarded.guard } : {}),
        }),
        ...(options.restoreOnBackspace
          ? [restoreOnBackspaceEffect(state, range.from, insertedTag.length, tagTo)]
          : []),
      ],
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
}

/**
 * 输入拦截：
 * 1. 光标紧跟会话创建的 `<br>` 时，若 `\\\n<prefix>输入` 能安全表达，则同事务改写为反斜杠写法；
 * 2. 本次会话创建的反斜杠硬换行若被后续输入破坏（如键出列表/标题前缀），同事务回退为 `<br>`。
 */
export function handleHardBreakInput(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  const state = view.state;
  if (view.composing || text.length === 0 || !isWysiwygState(state)) {
    return false;
  }
  const entries = state.field(hardBreakSessionField, false);
  if (!entries || entries.length === 0) {
    return false;
  }
  if (!isEditableHardBreakContext(state, from, to)) {
    return false;
  }
  const doc = state.doc;
  const tagEntry =
    from === to ? entries.find((entry) => entry.kind === "tag" && entry.to === from) : undefined;
  if (tagEntry) {
    const prefix = tagEntry.continuationPrefix ?? continuationPrefixAt(state, tagEntry.from);
    const markerText = tagEntry.markerText ?? "\\";
    const slashText = `${markerText}\n${prefix}`;
    const guard = tagEntry.guard ?? 0;
    const spacesMarker = markerText.trim().length === 0;
    const breakStart = tagEntry.from - (spacesMarker ? guard : 0);
    const markerLength = markerText.length + 1 + (spacesMarker ? guard : 0);
    const candidate = doc.sliceString(0, tagEntry.from) + slashText + text + doc.sliceString(to);
    if (hasSafeHardBreak(candidate, breakStart, prefix.length, markerLength)) {
      const insert = `${slashText}${text}`;
      const changeSpec: TextChange = { from: tagEntry.from, to: tagEntry.to, insert };
      const changes = state.changes(changeSpec);
      const newDoc = changes.apply(doc);
      const nextEntries = [
        ...mapSessionEntries(entries, changes, newDoc),
        {
          from: tagEntry.from,
          to: tagEntry.from + slashText.length,
          kind: "slash" as const,
          expected: slashText,
          markerText,
        },
      ];
      view.dispatch(
        state.update({
          changes: changeSpec,
          selection: EditorSelection.cursor(tagEntry.from + insert.length),
          scrollIntoView: true,
          userEvent: "input.type",
          effects: setHardBreakSessionEffect.of(nextEntries),
          annotations: [authorizeWysiwygProtectedChange.of(true)],
        }),
      );
      return true;
    }
  }

  const baseSpec: TextChange = { from, to, insert: text };
  const baseChanges = state.changes(baseSpec);
  const candidateDoc = baseChanges.apply(doc);
  const candidateText = candidateDoc.toString();
  const revertPlans: { readonly change: TextChange; readonly guard: number }[] = [];
  for (const entry of entries) {
    if (entry.kind !== "slash") {
      continue;
    }
    const mappedFrom = baseChanges.mapPos(entry.from, 1);
    const mappedTo = baseChanges.mapPos(entry.to, -1);
    if (
      mappedTo <= mappedFrom ||
      candidateDoc.sliceString(mappedFrom, mappedTo) !== entry.expected
    ) {
      continue;
    }
    if (shouldCheckBlockInvalidation(candidateDoc, mappedFrom, mappedTo, from, text)) {
      const newlineIndex = entry.expected.indexOf("\n");
      const markerLength =
        newlineIndex >= 0 ? newlineIndex + 1 : Math.max(1, entry.expected.length);
      const prefixLength = Math.max(0, entry.expected.length - markerLength);
      if (!hasSafeHardBreak(candidateText, mappedFrom, prefixLength, markerLength)) {
        const guarded = guardedLineBreakInsert(candidateDoc, mappedFrom);
        revertPlans.push({
          change: { from: mappedFrom, to: mappedTo, insert: guarded.insert },
          guard: guarded.guard,
        });
      }
    }
  }
  if (revertPlans.length === 0) {
    return false;
  }
  const revertChanges = revertPlans.map((plan) => plan.change);
  const revertSet = ChangeSet.of(revertChanges, candidateDoc.length);
  const combined = baseChanges.compose(revertSet);
  const finalDoc = combined.apply(doc);
  const caret = revertSet.mapPos(from + text.length, 1);
  const nextEntries = mapSessionEntries(entries, combined, finalDoc);
  const addedTags: HardBreakSessionEntry[] = [];
  for (const plan of revertPlans) {
    const start = revertSet.mapPos(plan.change.from, -1) + plan.guard;
    const end = start + LINE_BREAK_TAG.length;
    addedTags.push({
      from: start,
      to: end,
      kind: "tag",
      expected: LINE_BREAK_TAG,
      ...(plan.guard > 0 ? { guard: plan.guard } : {}),
    });
  }
  view.dispatch(
    state.update({
      changes: combined,
      selection: EditorSelection.cursor(caret),
      scrollIntoView: true,
      userEvent: "input.type",
      effects: setHardBreakSessionEffect.of([...nextEntries, ...addedTags]),
      annotations: [authorizeWysiwygProtectedChange.of(true)],
    }),
  );
  return true;
}

function shouldCheckBlockInvalidation(
  candidateDoc: Text,
  breakFrom: number,
  breakTo: number,
  changeFrom: number,
  text: string,
): boolean {
  // 仅当变更落在硬换行后的下一行附近（可能改变块起始语法）时才解析校验，避免每次按键全量解析。
  const line = candidateDoc.lineAt(Math.min(breakTo, candidateDoc.length));
  if (changeFrom < line.from - 1 || changeFrom > line.to) {
    return false;
  }
  if (text.includes("\n") || text.includes("\r")) {
    return true;
  }
  const prefixLength = approximateHiddenLinePrefixLength(candidateDoc, line.from, line.to);
  const visibleBefore = Math.max(0, changeFrom - line.from - prefixLength);
  return visibleBefore <= BLOCK_INTERRUPT_TAIL_LIMIT || breakTo === line.from;
}

/** 预筛专用：粗略估计行首隐藏/标记字符长度，避免每次按键都全量解析。 */
function approximateHiddenLinePrefixLength(doc: Text, lineFrom: number, lineTo: number): number {
  let index = lineFrom;
  while (index < lineTo && /[ \t>*+-]|\d/u.test(doc.sliceString(index, index + 1))) {
    index += 1;
  }
  return index - lineFrom;
}

/**
 * 容器内既有硬换行后的下一行内容起点：无选区，前面是真实 HardBreak，
 * 同一容器链，光标前无可见正文而光标后仍有正文。
 */
function isContainerHardBreakBoundary(state: EditorState, head: number): boolean {
  const doc = state.doc;
  const line = doc.lineAt(head);
  if (hasVisibleDocumentContent(state, line.from, head)) {
    return false;
  }
  if (!hasVisibleDocumentContent(state, head, line.to)) {
    return false;
  }
  const components = continuationPrefixComponentsAt(state, head);
  if (components.length === 0) {
    return false;
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const targetKey = components.join("");
  return index.touching(line.from, line.from).some((record) => {
    if (
      record.nodeName !== "HardBreak" ||
      record.parserCoverage !== "complete" ||
      record.fullRange.to !== line.from ||
      !isEffectiveHardBreakRecord(state, record)
    ) {
      return false;
    }
    const previousLine = doc.lineAt(record.fullRange.from);
    if (!hasVisibleDocumentContent(state, previousLine.from, record.fullRange.from)) {
      return false;
    }
    return continuationPrefixComponentsAt(state, record.fullRange.from).join("") === targetKey;
  });
}

/**
 * 普通 Enter 遇上用户刚手打的合法硬换行标记（行尾/行中反斜杠或两个以上空格）：
 * 与 Shift+Enter 一致，有安全后文时保留用户写法直接拆行；无后文时先安全写为 `<br>`，
 * 并把用户原标记写法记入本次会话，输入后文时同事务恢复。
 */
export function handleHardBreakEnter(view: EditorView): boolean {
  const state = view.state;
  if (view.composing || !isWysiwygState(state)) {
    return false;
  }
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const range = state.selection.main;
  if (!range.empty || !isEditableHardBreakContext(state, range.from, range.to)) {
    return false;
  }
  const doc = state.doc;
  const head = range.head;
  if (isContainerHardBreakBoundary(state, head)) {
    return insertHardBreak(view, { restoreOnBackspace: true });
  }
  const line = doc.lineAt(head);
  const marker = trailingHardBreakMarker(doc.sliceString(line.from, head));
  if (!marker) {
    return false;
  }
  const markerFrom = head - marker.text.length;
  // 续行缩进 / 容器前缀 / 仅空白不算真实内容尾部的手打标记。
  if (!hasVisibleDocumentContent(state, line.from, markerFrom)) {
    return false;
  }
  const prefix = continuationPrefixAt(state, head);
  const hasFollowingContent = doc.sliceString(head, line.to).trim().length > 0;
  if (hasFollowingContent) {
    const inserted = `\n${prefix}`;
    const candidate = doc.sliceString(0, head) + inserted + doc.sliceString(head);
    if (hasSafeHardBreak(candidate, markerFrom, prefix.length, marker.text.length + 1)) {
      const expected = `${marker.text}\n${prefix}`;
      view.dispatch(
        state.update({
          changes: { from: head, insert: inserted },
          selection: EditorSelection.cursor(head + inserted.length),
          scrollIntoView: true,
          userEvent: "input.insertLine",
          effects: addHardBreakSessionEntryEffect.of({
            from: markerFrom,
            to: markerFrom + expected.length,
            kind: "slash",
            expected,
            markerText: marker.text,
          }),
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
        }),
      );
      return true;
    }
  }
  // 无后文或后文无法构成安全硬换行：把用户手打标记换成安全 `<br>`（保留后续物理换行/下文）。
  const guarded = guardedLineBreakInsert(doc, markerFrom);
  const tagFrom = markerFrom + guarded.tagOffset;
  const tagTo = tagFrom + LINE_BREAK_TAG.length;
  view.dispatch(
    state.update({
      changes: { from: markerFrom, to: head, insert: guarded.insert },
      selection: EditorSelection.cursor(tagTo),
      scrollIntoView: true,
      userEvent: "input.insertLine",
      effects: addHardBreakSessionEntryEffect.of({
        from: tagFrom,
        to: tagTo,
        kind: "tag",
        expected: LINE_BREAK_TAG,
        markerText: marker.text,
        continuationPrefix: prefix,
        ...(guarded.guard > 0 ? { guard: guarded.guard } : {}),
      }),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
}

function dispatchDeleteHardBreak(
  view: EditorView,
  changes: TextChange,
  cursor: number,
  userEvent: string,
): true {
  const state = view.state;
  view.dispatch(
    state.update({
      changes,
      selection: EditorSelection.cursor(cursor),
      scrollIntoView: true,
      userEvent,
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
}

/** Backspace：下行开头（含续行前缀）一次合并；删除下行最后一个字导致硬换行失效时同事务转为 `<br>`。 */
export function handleHardBreakBackspace(view: EditorView): boolean {
  const state = view.state;
  if (view.composing || !isWysiwygState(state)) {
    return false;
  }
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const range = state.selection.main;
  if (!range.empty) {
    return false;
  }
  const head = range.head;
  if (!isEditableHardBreakContext(state, head, head)) {
    return false;
  }
  const doc = state.doc;
  const entries = state.field(hardBreakSessionField, false) ?? EMPTY_SESSION;
  const sessionTag = entries.find(
    (entry) =>
      entry.kind === "tag" &&
      (entry.to === head || ((entry.guard ?? 0) > 0 && head === entry.from)),
  );
  if (sessionTag) {
    const start = sessionTag.from - (sessionTag.guard ?? 0);
    return dispatchDeleteHardBreak(
      view,
      { from: start, to: sessionTag.to, insert: "" },
      start,
      "delete.backward",
    );
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const line = doc.lineAt(head);
  const record = index.records.find(
    (candidate) =>
      candidate.nodeName === "HardBreak" &&
      candidate.parserCoverage === "complete" &&
      candidate.fullRange.to === line.from &&
      isEffectiveHardBreakRecord(state, candidate),
  );
  if (!record) {
    return false;
  }
  const prefixEnd = hardBreakContinuationEnd(state, record);
  if (head <= prefixEnd) {
    return dispatchDeleteHardBreak(
      view,
      { from: record.fullRange.from, to: prefixEnd, insert: "" },
      record.fullRange.from,
      "delete.backward",
    );
  }
  // 只在下行只剩最后一个字符、删除后会令硬换行失效时保护（其余交默认 Backspace）。
  if (head - 1 === prefixEnd && head === line.to) {
    const guarded = guardedLineBreakInsert(doc, record.fullRange.from);
    return dispatchDeleteHardBreak(
      view,
      { from: record.fullRange.from, to: line.to, insert: guarded.insert },
      record.fullRange.from + guarded.insert.length,
      "delete.backward",
    );
  }
  return false;
}

/** Delete：上行末尾一次合并；或删除下行最后一个字时同事务转为 `<br>`。 */
export function handleHardBreakDelete(view: EditorView): boolean {
  const state = view.state;
  if (view.composing || !isWysiwygState(state)) {
    return false;
  }
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const range = state.selection.main;
  if (!range.empty) {
    return false;
  }
  const head = range.head;
  if (!isEditableHardBreakContext(state, head, head)) {
    return false;
  }
  const entries = state.field(hardBreakSessionField, false) ?? EMPTY_SESSION;
  const sessionTag = entries.find((entry) => {
    if (entry.kind !== "tag") {
      return false;
    }
    const guard = entry.guard ?? 0;
    return head === entry.from || (guard > 0 && head === entry.from - guard);
  });
  if (sessionTag) {
    const start = sessionTag.from - (sessionTag.guard ?? 0);
    return dispatchDeleteHardBreak(
      view,
      { from: start, to: sessionTag.to, insert: "" },
      start,
      "delete.forward",
    );
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const doc = state.doc;
  const records = index.records.filter(
    (candidate) =>
      candidate.nodeName === "HardBreak" &&
      candidate.parserCoverage === "complete" &&
      isEffectiveHardBreakRecord(state, candidate),
  );
  // 1) 光标正处在上行末尾（刚在硬换行标记前）：一次合并断行与下行续行前缀。
  const followingBreak = records.find((record) => record.fullRange.from === head);
  if (followingBreak) {
    const prefixEnd = hardBreakContinuationEnd(state, followingBreak);
    if (prefixEnd > head) {
      return dispatchDeleteHardBreak(
        view,
        { from: head, to: prefixEnd, insert: "" },
        head,
        "delete.forward",
      );
    }
  }
  // 2) 光标在下行内容起点，且下行只剩这一个字符：删除后同事务转 `<br>`。
  const line = doc.lineAt(head);
  const record = records.find((candidate) => candidate.fullRange.to === line.from);
  if (!record) {
    return false;
  }
  const prefixEnd = hardBreakContinuationEnd(state, record);
  if (head === prefixEnd && head + 1 === line.to) {
    const guarded = guardedLineBreakInsert(doc, record.fullRange.from);
    return dispatchDeleteHardBreak(
      view,
      { from: record.fullRange.from, to: line.to, insert: guarded.insert },
      record.fullRange.from + guarded.insert.length,
      "delete.forward",
    );
  }
  return false;
}

const hardBreakKeymap = Prec.highest(
  keymap.of([
    {
      key: "Enter",
      run: (view) => handleHardBreakEnter(view),
    },
    {
      key: "Shift-Enter",
      run: (view) => insertHardBreak(view),
    },
    {
      key: "Backspace",
      run: (view) => handleHardBreakBackspace(view),
    },
    {
      key: "Delete",
      run: (view) => handleHardBreakDelete(view),
    },
  ]),
);

const hardBreakInputHandler = EditorView.inputHandler.of((view, from, to, text) =>
  handleHardBreakInput(view, from, to, text),
);

export const hardBreakEditingExtension: Extension = [
  hardBreakSessionField,
  hardBreakProtectionExtension,
  hardBreakKeymap,
  hardBreakInputHandler,
];
