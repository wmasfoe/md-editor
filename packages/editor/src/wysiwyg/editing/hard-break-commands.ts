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
import {
  continuationPrefixAt,
  hasVisibleDocumentContent,
} from "../../markdown/line-break-container-prefix.ts";
import { isContainerHardBreakBoundary } from "./hard-break-continuation-boundary.ts";
import * as safety from "./hard-break-safety.ts";
import * as softUpgrade from "./hard-break-soft-upgrade.ts";
import { planPendingTagSlash } from "./hard-break-tag-slash.ts";
import * as typedMarker from "./hard-break-typed-marker.ts";
import { shouldCheckBlockInvalidation } from "./hard-break-block-invalidation.ts";
import {
  inlineBoundaryDeletionRange,
  multilineTagDeletionRange,
} from "./hard-break-deletion-range.ts";
import { hardBreakContinuationLengths } from "../../markdown/line-break-continuation.ts";
import {
  endsWithUnescapedBackslash,
  guardedLineBreakInsert,
  LINE_BREAK_TAG,
} from "../../markdown/line-break-guard.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { hardBreakProtectionExtension } from "./hard-break-protection.ts";
import { isEditableHardBreakContext } from "./hard-break-context.ts";
import { setProseSplitStateEffect } from "./prose-split.ts";

interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** 用于确认 `\\\n<prefix>` 是否真的解析成硬换行（复用编辑器同一套 Markdown 扩展）。 */

export interface HardBreakSessionEntry {
  readonly from: number;
  readonly to: number;
  readonly kind: "tag" | "slash";
  /** 创建/转换时写入的源码原文（`<br>` 或标记 + 换行 + 续行前缀） */
  readonly expected: string;
  /** 用户在本次会话中主动输入的换行标记写法（默认反斜杠 `\\`） */
  readonly markerText?: string;
  /** 为防止反斜杠转义而在标记前补的配对反斜杠数量（删除本次会话换行时一并清除） */
  readonly guard?: number;
  /** 创建待定 `<br>` 时所属真实容器的续行前缀（输入正文转回硬换行时复用） */
  readonly continuationPrefix?: string;
}

const EMPTY_SESSION: readonly HardBreakSessionEntry[] = Object.freeze([]);

const setHardBreakSessionEffect = StateEffect.define<readonly HardBreakSessionEntry[]>();
/**
 * 追加一条会话记录。导出给组合收尾路径复用：输入法上屏后补做的标签回写
 * 必须与键入路径写入同一种条目，否则后续键入/删除的校验会认不出这条硬换行。
 */
export const addHardBreakSessionEntryEffect = StateEffect.define<HardBreakSessionEntry>();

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
  // 光标紧邻同一段内一条真实软 LF、下行还有可续写正文：就地把它升级为硬换行，
  // 不新添 LF（否则会多出一整行）。失败时继续走原有 pending `<br>` 路径。
  if (!hasFollowingContent && options.restoreOnBackspace !== true) {
    const plan = softUpgrade.planSoftLineBreakUpgrade(state, range.from);
    if (plan) {
      view.dispatch(
        state.update({
          changes: { from: plan.at, insert: plan.insert },
          selection: EditorSelection.cursor(plan.cursor),
          scrollIntoView: true,
          userEvent: "input.insertLine",
          effects: addHardBreakSessionEntryEffect.of({
            from: plan.from,
            // 就地升级复用**已存在**的那条 LF：会话条目的 `expected` 必须包含
            // 「硬换行反斜杠 + LF + 下行已有前缀」，否则后续键入会误判成不安全而回退成 `<br>`。
            to: plan.cursor,
            kind: "slash",
            expected: plan.expected,
            markerText: "\\",
            ...(plan.guard > 0 ? { guard: plan.guard } : {}),
          }),
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
        }),
      );
      return true;
    }
  }
  if (hasFollowingContent) {
    // 光标前奇数个未配对反斜杠：补 1 个配对反斜杠，原反斜杠保留为字面内容。
    const guard = endsWithUnescapedBackslash(doc, range.from) ? 1 : 0;
    const marker = guard === 1 ? "\\\\" : "\\";
    const inserted = `${marker}\n${prefix}`;
    const breakStart = range.from + guard;
    const candidate = doc.sliceString(0, range.from) + inserted + doc.sliceString(range.to);
    if (
      safety.hasSafeHardBreak(candidate, breakStart, prefix.length, 2, {
        source: doc.toString(),
        position: range.from,
      })
    ) {
      view.dispatch(
        state.update({
          changes: { from: range.from, to: range.to, insert: inserted },
          selection: EditorSelection.cursor(range.from + inserted.length),
          scrollIntoView: true,
          userEvent: "input.insertLine",
          effects: [
            addHardBreakSessionEntryEffect.of({
              from: breakStart,
              to: range.from + inserted.length,
              kind: "slash",
              expected: inserted.slice(guard),
              markerText: "\\",
              ...(guard > 0 ? { guard } : {}),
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
  // 紧贴未转义反斜杠后直接插 `<br>` 会被反斜杠转义成字面文本，先补配对反斜杠保持标签有效。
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
  // 用户真实键入换行标记字符（反斜杠或空格）时，先记下这次键入的位置与文本，
  // 再交给下面的会话逻辑。只对单字符键入生效：粘贴/拖放/多字符输入不算「刚手打」。
  if (from === to && (text === "\\" || /^ +$/u.test(text))) {
    typedMarker.recordTypedMarker(view, from, text);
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
    // 与输入法组合收尾共用同一份 marker / 续行前缀 / 配对反斜杠 / 语法安全判定：
    // 两条入口只在「正文从哪来」上不同，写入形态必须逐字一致。
    // 这里的 `text` 还没落到文档里，所以作为 `additionalInsert` 参与候选。
    const plan = planPendingTagSlash(state, tagEntry, text);
    if (plan) {
      const { slashText, markerText } = plan;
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
          ...(plan.guard > 0 ? { guard: plan.guard } : {}),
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
      if (
        !safety.hasSafeHardBreak(candidateText, mappedFrom, prefixLength, markerLength, {
          source: doc.toString(),
          position: entry.from,
        })
      ) {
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
  const marker = typedMarker.trailingHardBreakMarker(doc.sliceString(line.from, head));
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
  // 只有**用户刚真实键入**的标记才升级为硬换行：旧文档里本来就有的字面反斜杠/空格
  // 必须保持字面（否则普通 Enter 会吞掉原字符）。记录由键入路径写入，其它来源一律失效。
  // 例外：行中标记后有安全正文（`甲\|乙`）时断行意图明确；但路径尾部反斜杠不算标记。
  const pathTail = typedMarker.endsWithPathTail(doc.toString(), markerFrom + marker.text.length);
  if (
    pathTail ||
    (!hasFollowingContent && !typedMarker.isRecentlyTypedMarker(state, markerFrom, marker.text))
  ) {
    return false;
  }
  if (hasFollowingContent) {
    const inserted = `\n${prefix}`;
    const candidate = doc.sliceString(0, head) + inserted + doc.sliceString(head);
    if (
      safety.hasSafeHardBreak(candidate, markerFrom, prefix.length, marker.text.length + 1, {
        source: doc.toString(),
        position: markerFrom,
      })
    ) {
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
  const mergedBackward =
    multilineTagDeletionRange(state, head, "backward") ?? inlineBoundaryDeletionRange(state, head);
  if (mergedBackward) {
    return dispatchDeleteHardBreak(view, mergedBackward, mergedBackward.from, "delete.backward");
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
    // 本次会话写入的 `slash` 硬换行带配对反斜杠（`guard: 1`）时一并删除，
    // 精确还原成用户输入前的一个字面反斜杠；既有文档硬换行只删标记本身。
    const sessionSlash = entries.find(
      (entry) => entry.kind === "slash" && entry.from === record.fullRange.from,
    );
    const deleteFrom = record.fullRange.from - (sessionSlash?.guard ?? 0);
    return dispatchDeleteHardBreak(
      view,
      { from: deleteFrom, to: prefixEnd, insert: "" },
      deleteFrom,
      "delete.backward",
    );
  }
  // 只在下行只剩最后一个字符、删除后会令硬换行失效时保护（其余交默认 Backspace）。
  if (head - 1 === prefixEnd && head === line.to) {
    // 已有配对反斜杠时 `guardedLineBreakInsert` 的奇偶判定为偶数，不会重复补 `\`。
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
  const mergedForward =
    multilineTagDeletionRange(state, head, "forward") ?? inlineBoundaryDeletionRange(state, head);
  if (mergedForward) {
    return dispatchDeleteHardBreak(view, mergedForward, mergedForward.from, "delete.forward");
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
  const followingBreak = records.find((record) => {
    if (record.fullRange.from === head) {
      return true;
    }
    const slash = entries.find(
      (entry) => entry.kind === "slash" && entry.from === record.fullRange.from,
    );
    const guard = slash?.guard ?? 0;
    return guard > 0 && head === record.fullRange.from - guard;
  });
  if (followingBreak) {
    const prefixEnd = hardBreakContinuationEnd(state, followingBreak);
    const sessionSlash = entries.find(
      (entry) => entry.kind === "slash" && entry.from === followingBreak.fullRange.from,
    );
    const guard = sessionSlash?.guard ?? 0;
    const deleteFrom = guard > 0 ? followingBreak.fullRange.from - guard : head;
    if (prefixEnd > deleteFrom) {
      return dispatchDeleteHardBreak(
        view,
        { from: deleteFrom, to: prefixEnd, insert: "" },
        deleteFrom,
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
  typedMarker.recentTypedMarkerField,
  hardBreakProtectionExtension,
  hardBreakKeymap,
  hardBreakInputHandler,
];
