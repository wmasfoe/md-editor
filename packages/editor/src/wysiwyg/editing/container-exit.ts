/**
 * @file container-exit.ts
 * @description 引用 / 列表容器的退出规划与退出后「一次 Backspace 原位还原」。
 *
 * ## 退出语义（已确认口径）
 * 当空容器行（如 `> `、`- `、`1. `、`- [ ] ` 的顶层项）按 Enter 退出为正文段落时：
 * - 光标不能落到会被 lazy continuation 吸回的位置，而应落在一个真正的正文新段空行上；
 * - 新段空行上方必须有空行把它与容器内容隔开（否则 Markdown 会 lazy continuation 吸回），
 *   下方若已有内容也必须留空行隔开；
 * - 合理复用已有空行、不改其他已有空行或后文；嵌套逐层退出由列表 outdent / 引用续行完成。
 *
 * 规划方式：清空当前容器行后，其自身成为容器后的第一个空行。按其后已有空行数量补齐所需
 * 「分隔空行」（有后续内容需 3 个空行：上分隔 / 新段行 / 下分隔；文末需 2 个空行：上分隔 /
 * 新段行），不删除任何已有空行；最后把光标放到新段行行首。
 *
 * ## 还原提示
 * 退出事务同时写入最近一次退出前的逆变更与光标位置。紧接着在新的段首按一次 Backspace 时，
 * 直接应用逆变更，无损回到「退出前容器末尾」，保留后文、已有空行及原本文末换行。
 * 任何后续文档或选区改动都会清除该提示，因此已输入正文后不会误删用户文字。
 */

import { isolateHistory } from "@codemirror/commands";
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type Extension,
  type Line,
  type StateCommand,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { isBlankDocumentLine } from "../projections/paragraph-separator-projection.ts";
import {
  setContainerExitParagraphContextEffect,
  type ContainerExitParagraphContext,
} from "./prose-split.ts";

export interface ContainerExitRestoreHint {
  /** 在退出后的文档坐标中撤销本次退出的变更（恢复退出前原文）。 */
  readonly inverseChanges: readonly ChangeSpec[];
  /** 还原时应恢复的选区（退出前容器内容行行末）。 */
  readonly restoreSelection: EditorSelection;
  /** 退出后光标位置，用于确认用户「立即」按了 Backspace 而未移动光标。 */
  readonly exitCursor: number;
}

export const setContainerExitRestoreEffect = StateEffect.define<ContainerExitRestoreHint | null>();

/**
 * 标记「刚刚通过 Enter 续行创建了一个空容器行」。
 * 仅用于判断紧随其后的退出是否属于同一组连续 Enter：若是，退出后的 Backspace 还原应去掉
 * 这次自动续行产生的空标记行；若空标记行是文档原有内容，则保持原样还原。
 */
export const setContainerContinuationMarkerEffect = StateEffect.define<boolean>();

export const containerContinuationMarkerField = StateField.define<boolean>({
  create() {
    return false;
  },
  update(previous, transaction) {
    let next = previous;
    let touched = false;
    for (const effect of transaction.effects) {
      if (effect.is(setContainerContinuationMarkerEffect)) {
        next = effect.value;
        touched = true;
      }
    }
    if (touched) {
      return next;
    }
    if (transaction.docChanged || transaction.selection) {
      return false;
    }
    return previous;
  },
});

export const containerExitRestoreField = StateField.define<ContainerExitRestoreHint | null>({
  create() {
    return null;
  },
  update(previous, transaction) {
    let next = previous;
    let touchedEffect = false;
    for (const effect of transaction.effects) {
      if (effect.is(setContainerExitRestoreEffect)) {
        next = effect.value;
        touchedEffect = true;
      }
    }
    if (touchedEffect) {
      return next;
    }
    // 除本次退出本身外，任何文档或选区改动都使还原提示失效。
    if (transaction.docChanged || transaction.selection) {
      return null;
    }
    return previous;
  },
});

export interface ContainerExitPlan {
  readonly specs: readonly ChangeSpec[];
  readonly selection: EditorSelection;
  readonly restore: ContainerExitRestoreHint;
  /** 退出形成的结构分隔上下文，供结构分隔投影复用。 */
  readonly paragraphContext: ContainerExitParagraphContext;
}

/**
 * 规划退出当前空容器行：清空标记文本、补齐上下分隔空行、把光标放在新段空行行首。
 * 首行没有可分隔的上方容器内容时返回 null，由调用方退回简单清空路径。
 */
/** 仅由引用标记与空白组成的空引用行（如 `>`、`> `、`> >`）。 */
function isEmptyQuoteMarkerLine(line: Line): boolean {
  return /^[ \t]*(?:>[ \t]*)+$/u.test(line.text);
}

export function planContainerExit(
  state: EditorState,
  line: Line,
  options: {
    readonly collapseContinuationLine?: boolean;
    /** 退出顶层引用时吸收紧邻上方的空引用行（嵌套退出一层留下的分隔行）。 */
    readonly absorbPrecedingEmptyQuoteLines?: boolean;
  } = {},
): ContainerExitPlan | null {
  const doc = state.doc;
  if (line.number <= 1) {
    return null;
  }
  let firstRemovedLineNumber = line.number;
  if (options.absorbPrecedingEmptyQuoteLines === true) {
    let candidate = line.number - 1;
    while (candidate >= 1 && isEmptyQuoteMarkerLine(doc.line(candidate))) {
      firstRemovedLineNumber = candidate;
      candidate -= 1;
    }
  }
  const previousLineNumber = firstRemovedLineNumber - 1;
  if (previousLineNumber < 1) {
    return null;
  }
  const previousLine = doc.line(previousLineNumber);
  const removeStart = doc.line(firstRemovedLineNumber).from;
  let followingBlankLineCount = 0;
  let probeLineNumber = line.number + 1;
  while (probeLineNumber <= doc.lines && isBlankDocumentLine(doc.line(probeLineNumber))) {
    followingBlankLineCount += 1;
    probeLineNumber += 1;
  }
  const hasNextContent = probeLineNumber <= doc.lines;
  // 清空当前行后，它自身成为容器后的第一个空行。
  const postClearBlankLineCount = 1 + followingBlankLineCount;
  // 统一用「一个换行」替换空容器行（及其上方吸收的空引用行）：既清掉容器标记，又把该行
  // 变成新段上方的分隔空行；既有空行/末尾换行全部留在新段行之后。
  const specs: ChangeSpec[] = [{ from: removeStart, to: line.to, insert: "\n" }];
  if (hasNextContent) {
    // 替换后再补下分隔空行，使「上分隔 / 新段行 / 下分隔」三行齐全且不删除已有空行。
    const afterReplaceBlankLineCount = postClearBlankLineCount + 1;
    const missingBlankLines = Math.max(0, 3 - afterReplaceBlankLineCount);
    if (missingBlankLines > 0) {
      const insertAt = doc.line(probeLineNumber).from;
      specs.push({ from: insertAt, to: insertAt, insert: "\n".repeat(missingBlankLines) });
    }
  }
  const cursorLineNumber = previousLine.number + 2;
  const changes = state.changes(specs);
  const newDoc = changes.apply(doc);
  const cursorLine = newDoc.line(Math.max(1, Math.min(cursorLineNumber, newDoc.lines)));
  const selection = EditorSelection.single(cursorLine.from);
  const upperSeparatorLine = newDoc.line(Math.max(1, cursorLineNumber - 1));
  // 下分隔行只认「下一段正文（非空行）之前的最后一个空行」；额外空行保持可停靠。
  let lowerSeparatorLineNumber: number | null = null;
  let nextContentLineNumber = cursorLine.number + 1;
  while (
    nextContentLineNumber <= newDoc.lines &&
    isBlankDocumentLine(newDoc.line(nextContentLineNumber))
  ) {
    nextContentLineNumber += 1;
  }
  if (nextContentLineNumber <= newDoc.lines && nextContentLineNumber > cursorLine.number + 1) {
    const candidateLowerLine = newDoc.line(nextContentLineNumber - 1);
    if (isBlankDocumentLine(candidateLowerLine)) {
      lowerSeparatorLineNumber = candidateLowerLine.number;
    }
  }

  // 还原目标：默认回到退出前文档（可能保留原有空容器标记行）；
  // 若空容器行是紧邻上一步 Enter 续行刚创建的，则一并去掉该自动续行，回到最初容器末尾。
  const restoreTargetDoc = options.collapseContinuationLine
    ? state.changes([{ from: previousLine.to, to: line.to, insert: "" }]).apply(doc)
    : doc;
  const exitText = newDoc.toString();
  const restoreText = restoreTargetDoc.toString();
  let commonPrefix = 0;
  while (
    commonPrefix < exitText.length &&
    commonPrefix < restoreText.length &&
    exitText.charCodeAt(commonPrefix) === restoreText.charCodeAt(commonPrefix)
  ) {
    commonPrefix += 1;
  }
  let commonSuffix = 0;
  while (
    commonPrefix + commonSuffix < exitText.length &&
    commonPrefix + commonSuffix < restoreText.length &&
    exitText.charCodeAt(exitText.length - 1 - commonSuffix) ===
      restoreText.charCodeAt(restoreText.length - 1 - commonSuffix)
  ) {
    commonSuffix += 1;
  }
  const restoreChanges: ChangeSpec[] =
    commonPrefix === exitText.length && commonPrefix === restoreText.length
      ? []
      : [
          {
            from: commonPrefix,
            to: exitText.length - commonSuffix,
            insert: restoreText.slice(commonPrefix, restoreText.length - commonSuffix),
          },
        ];
  const restore: ContainerExitRestoreHint = {
    inverseChanges: restoreChanges,
    restoreSelection: EditorSelection.single(previousLine.to),
    exitCursor: selection.main.head,
  };
  return {
    specs,
    selection,
    restore,
    paragraphContext: {
      upperSeparatorPosition: upperSeparatorLine.from,
      lowerSeparatorPosition:
        lowerSeparatorLineNumber === null ? null : newDoc.line(lowerSeparatorLineNumber).from,
      containerLineFrom: previousLine.from,
      paragraphAnchorPosition: selection.main.head,
    },
  };
}

/** 退出后立即按一次 Backspace：无损回到退出前容器末尾。 */
export const restoreContainerExitBackward: StateCommand = ({ state, dispatch }) => {
  const hint = state.field(containerExitRestoreField, false) ?? null;
  if (!hint) {
    return false;
  }
  const selection = state.selection;
  if (selection.ranges.length !== 1) {
    return false;
  }
  const range = selection.main;
  if (!range.empty || range.head !== hint.exitCursor) {
    return false;
  }
  dispatch(
    state.update({
      changes: hint.inverseChanges as ChangeSpec[],
      selection: hint.restoreSelection,
      scrollIntoView: true,
      userEvent: "delete.backward",
      effects: setContainerExitRestoreEffect.of(null),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
};

/** 结构化 Enter / 命令的统一上下文守卫：非 IME 组合且无 composition guard。 */
export function canRunStructuredCommand(state: EditorState): boolean {
  const projection = state.field(wysiwygProjectionField, false);
  return !projection || projection.compositionGuardRanges.length === 0;
}

/** Enter 容器续行统一守卫：仅 WYSIWYG、非 IME 组合、无 composition guard。 */
export function isWysiwygStructuredEnterContext(view: EditorView): boolean {
  return (
    !view.composing &&
    (view.state.field(editorModeField, false) ?? "wysiwyg") === "wysiwyg" &&
    canRunStructuredCommand(view.state)
  );
}

/** 把当前空容器行退出为正文新段；返回 true 表示已派发事务。 */
export function dispatchContainerExit(
  target: { readonly state: EditorState; dispatch: (transaction: Transaction) => void },
  line: Line,
  options: { readonly absorbPrecedingEmptyQuoteLines?: boolean } = {},
): boolean {
  const { state, dispatch } = target;
  const collapseContinuationLine = state.field(containerContinuationMarkerField, false) === true;
  const plan = planContainerExit(state, line, { collapseContinuationLine, ...options });
  if (!plan) {
    // 首行空容器行上方没有可分隔的容器内容：退回清空当前行的原路径。
    dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: EditorSelection.cursor(line.from),
        annotations: authorizeWysiwygProtectedChange.of(true),
        userEvent: "delete.dedent",
      }),
    );
    return true;
  }
  dispatch(
    state.update({
      changes: plan.specs as ChangeSpec[],
      selection: plan.selection,
      scrollIntoView: true,
      effects: [
        setContainerExitRestoreEffect.of(plan.restore),
        setContainerExitParagraphContextEffect.of(plan.paragraphContext),
      ],
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      userEvent: "delete.dedent",
    }),
  );
  return true;
}

/** 列表项容器记录 kind（续行 marker 归属判定）。 */
export const LIST_CONTINUATION_RECORD_KINDS: ReadonlySet<string> = new Set([
  "list-item-unordered",
  "list-item-ordered",
]);

/** 由其他专用投影接管、不能按续行/正文拆分的特殊块 record kind。 */
export const NON_CONTINUATION_BLOCK_RECORD_KINDS: ReadonlySet<string> = new Set([
  "frontmatter",
  "deferred-code",
  "deferred-table",
  "table",
  "html",
  "mdx-jsx",
]);

/** 当前行从属的列表项 owner（marker 可在更早物理行）。 */
export interface ListContinuationOwner {
  readonly record: MarkdownRangeRecord;
  readonly marker: SourceRange;
  readonly markerLine: Line;
  readonly recordFrom: number;
}

/** 与目标行重叠的语法记录（索引缺失时为空）。 */
export function recordsOnLine(state: EditorState, line: Line): readonly MarkdownRangeRecord[] {
  return state.field(markdownRangeIndexField, false)?.overlapping(line.from, line.to) ?? [];
}

/** 找出当前行所属的最内层列表项 owner。 */
export function innermostListContinuationOwner(
  state: EditorState,
  line: Line,
  records: readonly MarkdownRangeRecord[],
): ListContinuationOwner | null {
  const doc = state.doc;
  let best: ListContinuationOwner | null = null;
  for (const record of records) {
    if (!LIST_CONTINUATION_RECORD_KINDS.has(record.kind)) {
      continue;
    }
    const markerLineFrom = doc.lineAt(record.fullRange.from).from;
    const marker = record.markerRanges.find(
      (candidate) => doc.lineAt(candidate.from).from === markerLineFrom,
    );
    if (!marker) {
      continue;
    }
    if (best === null || record.fullRange.from > best.recordFrom) {
      best = {
        record,
        marker,
        markerLine: doc.lineAt(marker.from),
        recordFrom: record.fullRange.from,
      };
    }
  }
  return best;
}

/** 列表续行行末开启同级新项的完整行前缀（外层引用/缩进 + 新 marker）。 */
export function listSiblingItemPrefix(state: EditorState, owner: ListContinuationOwner): string {
  const markerLinePrefix = continuationPrefixAt(state, owner.marker.from);
  const indentWidth = listItemContinuationIndentWidth(state, owner.marker, owner.markerLine);
  const prefixBeforeMarker = markerLinePrefix.slice(
    0,
    Math.max(0, markerLinePrefix.length - indentWidth),
  );
  return `${prefixBeforeMarker}${nextListContinuationMarker(
    state,
    owner.record,
    owner.marker,
    owner.markerLine,
  )}`;
}

/**
 * 列表项内容列的续行缩进宽度：`ListMark` 宽度 + marker 后的分隔空白宽度。
 * 任务项按父列表 marker 计算（不计 checkbox），与 CommonMark 列表续行口径一致。
 */
export function listItemContinuationIndentWidth(
  state: EditorState,
  marker: SourceRange,
  markerLine: Line,
): number {
  const markerText = state.sliceDoc(marker.from, marker.to);
  const afterMarker = state.sliceDoc(marker.to, markerLine.to);
  const separator = /^[ \t]*/u.exec(afterMarker)?.[0] ?? "";
  return markerText.length + separator.length;
}

/**
 * 构造列表项下一同级项的 marker 文本：无序沿用原 marker 与分隔空白；有序递增编号；
 * 任务列表补未勾选 checkbox（与新行分隔空白）。只返回新列表项的行首 marker 部分，
 * 调用方负责拼接外层引用/列表缩进前缀。
 */
export function nextListContinuationMarker(
  state: EditorState,
  record: MarkdownRangeRecord,
  marker: SourceRange,
  markerLine: Line,
): string {
  const markerText = state.sliceDoc(marker.from, marker.to);
  const afterMarker = state.sliceDoc(marker.to, markerLine.to);
  const separator = /^[ \t]*/u.exec(afterMarker)?.[0] ?? "";
  let nextMarker = markerText + separator;
  if (record.kind === "list-item-ordered") {
    nextMarker = nextMarker.replace(
      /^(\d+)([.)])/u,
      (_match, number: string, suffix: string) => `${Number(number) + 1}${suffix}`,
    );
  }
  const index = state.field(markdownRangeIndexField, false);
  const taskMarker = index
    ?.overlapping(markerLine.from, markerLine.to)
    .filter((item) => item.kind === "task")
    .flatMap((item) => item.markerRanges)
    .find(
      (candidate) =>
        candidate.from >= marker.to && state.doc.lineAt(candidate.from).from === markerLine.from,
    );
  if (taskMarker) {
    nextMarker += state.sliceDoc(taskMarker.from, taskMarker.to).replace(/\[[ xX]\]/u, "[ ]");
    const afterTask = state.sliceDoc(taskMarker.to, markerLine.to);
    nextMarker += /^[ \t]*/u.exec(afterTask)?.[0] ?? "";
  }
  return nextMarker;
}

/** 投影扩展入口：挂载最近一次容器退出还原提示字段。 */
export function createContainerExitRestoreExtension(): Extension {
  return [containerExitRestoreField, containerContinuationMarkerField];
}

/** 测试/诊断：读取当前是否持有可用的容器退出还原提示。 */
export function inspectContainerExitRestore(state: EditorState): ContainerExitRestoreHint | null {
  return state.field(containerExitRestoreField, false) ?? null;
}
