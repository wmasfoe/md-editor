/**
 * @file paragraph-insert-commands.ts
 * @description `Mod-Enter`（下方新段）与 `Mod-Shift-Enter`（上方新段）结构化命令。
 *
 * ## 为什么需要这一层
 * - `Mod-Enter` 此前落到 `@codemirror/commands` 默认键位 `insertBlankLine`：只在行尾插一个
 *   `\n`，Markdown 中只会形成软换行 / 容器 lazy continuation，而不是独立段落；
 * - `Mod-Shift-Enter` 在非图形编辑场景无人接管，直接落到浏览器原生换行，行为不一致。
 *
 * ## 语义
 * - 普通正文段落：定位整段首/末行（软换行续行不拆开），在段后/段前补齐空白分隔行，
 *   把光标放到新的独立新段空行行首；已有足够空行时复用，不新增冗余空行。
 * - ATX 标题：视为单行块，同样在下方/上方建立独立新段空行。
 * - 引用 / 列表 / 任务列表：定位包含当前行的最外层容器范围，在容器末尾下方 / 首行上方
 *   建立独立新段空行；未投影的裸 `-` / `1.` / `>` / `>123` 按普通正文处理。
 * - 源码模式、IME 合成中、多选区、compositionGuardRanges 非空、代码块 / 表格 / frontmatter /
 *   HTML / MDX 等特殊块内一律返回 false，交回既有链路。
 *
 * 所有事务均带 `authorizeWysiwygProtectedChange`、`isolateHistory("full")`、
 * `scrollIntoView`、`userEvent: "input"`，并写入 `setProseSplitStateEffect` 以保留
 * 新段 1.5 倍基线与「立即 Backspace 原位还原」能力；容器退出额外写入结构分隔上下文。
 */

import { isolateHistory } from "@codemirror/commands";
import {
  type ChangeSet,
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Extension,
  type Line,
  Prec,
  type StateCommand,
  type StateEffect,
  type Transaction,
} from "@codemirror/state";
import { keymap } from "@codemirror/view";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import { isBlankDocumentLine } from "../projections/paragraph-separator-projection.ts";
import {
  authorizeWysiwygProtectedChange,
  runEditingShortcut,
} from "../state/change-authorization.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";
import { recordsOnLine } from "./container-exit.ts";
import {
  type ContainerExitParagraphContext,
  type ProseSplitRestoreHint,
  setContainerExitParagraphContextEffect,
  setProseSplitStateEffect,
} from "./prose-split.ts";

/** 作为容器块处理的最外层范围记录种类。 */
const CONTAINER_RECORD_KINDS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-unordered",
  "list-item-ordered",
  "task",
]);

/**
 * 光标落入这些块级记录时命令让路（返回 false），避免吞掉原生 / 既有键位语义。
 * 标题与容器由本模块专门处理，不在此列。
 */
const UNSUPPORTED_BLOCK_RECORD_KINDS: ReadonlySet<string> = new Set([
  "deferred-code",
  "deferred-table",
  "table",
  "frontmatter",
  "html",
  "mdx-jsx",
  "heading-setext",
  "thematic-break",
  "reference-definition",
]);

type Direction = "below" | "above";

type LineClassification =
  | { readonly kind: "unsupported" }
  | { readonly kind: "container"; readonly records: readonly MarkdownRangeRecord[] }
  | { readonly kind: "heading" }
  | { readonly kind: "prose" };

interface ParagraphInsertPlan {
  readonly changes: ChangeSet;
  readonly selection: EditorSelection;
  readonly freshParagraphStarts: readonly number[];
  readonly restore: ProseSplitRestoreHint;
  readonly paragraphContext: ContainerExitParagraphContext | null;
}

/** 本编辑器当前是否处于可见即所得模式。 */
function isWysiwygMode(state: EditorState): boolean {
  return state.field(editorModeField, false) === "wysiwyg";
}

/** 公共门控：WYSIWYG、单选区、无 composition guard。 */
function isEligibleState(state: EditorState): boolean {
  if (!isWysiwygMode(state)) {
    return false;
  }
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const projection = state.field(wysiwygProjectionField, false);
  return !projection || projection.compositionGuardRanges.length === 0;
}

/** marker 后是否紧跟空格 / Tab（与块级前缀投影的空白门控同口径）。 */
function markerFollowedBySpace(
  state: EditorState,
  marker: { readonly from: number; readonly to: number },
): boolean {
  const line = state.doc.lineAt(Math.max(0, Math.min(marker.from, state.doc.length)));
  return (
    marker.to < line.to &&
    /[ \t]/u.test(state.sliceDoc(marker.to, Math.min(marker.to + 1, state.doc.length)))
  );
}

/**
 * 容器记录是否已真实投影（排除裸 `-` / `1.` / `>` / `>123`）。
 * 任务记录作为列表项子节点始终投影（与 list-projection 的 task 分支一致）。
 */
function isProjectedContainerRecord(state: EditorState, record: MarkdownRangeRecord): boolean {
  if (!CONTAINER_RECORD_KINDS.has(record.kind)) {
    return false;
  }
  if (record.kind === "task") {
    return true;
  }
  return record.markerRanges.some((marker) => markerFollowedBySpace(state, marker));
}

/** ATX 标题前缀后是否紧跟空格 / Tab（排除裸 `#` / `##`）。 */
function isProjectedAtxHeading(state: EditorState, record: MarkdownRangeRecord): boolean {
  const prefix = record.markerRanges[0];
  return prefix !== undefined && markerFollowedBySpace(state, prefix);
}

/** 块级记录是否属于本命令不触碰的特殊块。 */
function isUnsupportedBlockRecord(record: MarkdownRangeRecord): boolean {
  // 行内脚注引用（Footnote）依附在正文/容器内，不阻止所在段落插入新段；
  // 只有整行脚注定义（FootnoteDefinition）属于块级原子。
  if (record.kind === "footnote") {
    return record.nodeName === "FootnoteDefinition";
  }
  if (UNSUPPORTED_BLOCK_RECORD_KINDS.has(record.kind)) {
    return true;
  }
  // HTML 注释块同样属于 HTML 块；行内 HTMLTag 仍按正文处理。
  if (record.kind === "deferred-html" && record.nodeName === "CommentBlock") {
    return true;
  }
  // 插件 / 其他结构化块（table、frontmatter 等已在集合中）一律让路。
  return (
    record.interactionPolicy === "structured-block" && !CONTAINER_RECORD_KINDS.has(record.kind)
  );
}

/** 对单行做分层归类：特殊块 > 容器 > ATX 标题 > 普通正文。 */
function classifyLine(state: EditorState, line: Line): LineClassification {
  const records = recordsOnLine(state, line);
  if (records.some(isUnsupportedBlockRecord)) {
    return { kind: "unsupported" };
  }
  const containerRecords = records.filter((record) => isProjectedContainerRecord(state, record));
  if (containerRecords.length > 0) {
    return { kind: "container", records: containerRecords };
  }
  if (
    records.some((record) => record.kind === "heading-atx" && isProjectedAtxHeading(state, record))
  ) {
    return { kind: "heading" };
  }
  return { kind: "prose" };
}

/** 普通正文续行判定：非空、且不是标题 / 容器 / 特殊块。 */
function isPlainProseLine(state: EditorState, line: Line): boolean {
  if (isBlankDocumentLine(line)) {
    return false;
  }
  return classifyLine(state, line).kind === "prose";
}

/** 嵌套容器中取最外层记录（起点最靠前，同起点取终点最靠后）。 */
function selectOutermostContainer(records: readonly MarkdownRangeRecord[]): MarkdownRangeRecord {
  let outermost = records[0]!;
  for (const record of records) {
    if (
      record.fullRange.from < outermost.fullRange.from ||
      (record.fullRange.from === outermost.fullRange.from &&
        record.fullRange.to > outermost.fullRange.to)
    ) {
      outermost = record;
    }
  }
  return outermost;
}

/** 容器记录末尾所在行（去掉可能包含的行尾换行）。 */
function containerEndLine(state: EditorState, record: MarkdownRangeRecord): Line {
  const { from, to } = record.fullRange;
  const safeTo = to > from && state.doc.sliceString(to - 1, to) === "\n" ? to - 1 : to;
  return state.doc.lineAt(Math.max(0, Math.min(safeTo, state.doc.length)));
}

/** 容器记录首行（使用所在物理行的行首，而不是记录可能的内缩起点）。 */
function containerStartLine(state: EditorState, record: MarkdownRangeRecord): Line {
  const tableStart = Math.max(0, Math.min(record.fullRange.from, state.doc.length));
  const line = state.doc.lineAt(tableStart);
  return state.doc.line(line.number);
}

/** 收集事务的逆变更（供立即 Backspace 原位还原）。 */
function buildInverseChanges(oldState: EditorState, changes: ChangeSet): readonly ChangeSpec[] {
  const inverseChanges: ChangeSpec[] = [];
  changes.iterChanges((fromA, toA, fromB, toB) => {
    inverseChanges.push({
      from: fromB,
      to: toB,
      insert: oldState.doc.sliceString(fromA, toA),
    });
  });
  return inverseChanges;
}

/**
 * 规划在 `endLine` 下方建立独立新段空行。
 *
 * 所需空行总数：下方还有内容时 3（上分隔 / 新段行 / 下分隔），文末时 2
 * （上分隔 / 新段行）。已有空行数量不足时在 `endLine.to` 后插入补足，
 * 已足够时不删除任何已有空行，只把新段光标落到第二个空行行首。
 */
function planInsertBelow(
  state: EditorState,
  endLine: Line,
  containerRecord: MarkdownRangeRecord | null,
): ParagraphInsertPlan {
  const doc = state.doc;
  let blankCount = 0;
  let probeLineNumber = endLine.number + 1;
  while (probeLineNumber <= doc.lines && isBlankDocumentLine(doc.line(probeLineNumber))) {
    blankCount += 1;
    probeLineNumber += 1;
  }
  const hasNextContent = probeLineNumber <= doc.lines;
  const requiredBlankCount = hasNextContent ? 3 : 2;
  const insertCount = Math.max(0, requiredBlankCount - blankCount);
  const specs: ChangeSpec[] =
    insertCount > 0
      ? [
          {
            from: endLine.to,
            to: endLine.to,
            insert: "\n".repeat(insertCount),
          },
        ]
      : [];
  const changes = state.changes(specs);
  const newDoc = changes.apply(doc);
  // 上方至少补足 2 个空白行，第 2 个空行即新段行（首空行为上分隔）。
  const anchorLine = newDoc.line(endLine.number + 2);
  const cursor = anchorLine.from;

  let paragraphContext: ContainerExitParagraphContext | null = null;
  if (containerRecord) {
    const upperSeparatorLine = newDoc.line(endLine.number + 1);
    let lowerSeparatorPosition: number | null = null;
    let nextContentLineNumber = anchorLine.number + 1;
    while (
      nextContentLineNumber <= newDoc.lines &&
      isBlankDocumentLine(newDoc.line(nextContentLineNumber))
    ) {
      nextContentLineNumber += 1;
    }
    if (nextContentLineNumber <= newDoc.lines) {
      const candidate = newDoc.line(nextContentLineNumber - 1);
      if (candidate.number > anchorLine.number && isBlankDocumentLine(candidate)) {
        lowerSeparatorPosition = candidate.from;
      }
    }
    paragraphContext = {
      upperSeparatorPosition: upperSeparatorLine.from,
      lowerSeparatorPosition,
      containerLineFrom: endLine.from,
      paragraphAnchorPosition: cursor,
    };
  }

  return {
    changes,
    selection: EditorSelection.single(cursor),
    freshParagraphStarts: Object.freeze([cursor]),
    restore: {
      inverseChanges: buildInverseChanges(state, changes),
      restoreSelection: state.selection,
      exitCursor: cursor,
    },
    paragraphContext,
  };
}

/**
 * 规划在 `startLine` 上方建立独立新段空行。
 *
 * 上方有内容时需 3 个空行（上分隔 / 新段行 / 下分隔），文档顶部（上方无内容）
 * 需 2 个空行（新段行 / 下分隔）。已有空行不足时在 `startLine.from` 前插入补足。
 */
function planInsertAbove(state: EditorState, startLine: Line): ParagraphInsertPlan {
  const doc = state.doc;
  let probeLineNumber = startLine.number - 1;
  let blankCount = 0;
  while (probeLineNumber >= 1 && isBlankDocumentLine(doc.line(probeLineNumber))) {
    blankCount += 1;
    probeLineNumber -= 1;
  }
  const previousContentLine = probeLineNumber >= 1 ? doc.line(probeLineNumber) : null;
  const requiredBlankCount = previousContentLine ? 3 : 2;
  const insertCount = Math.max(0, requiredBlankCount - blankCount);
  const specs: ChangeSpec[] =
    insertCount > 0
      ? [
          {
            from: startLine.from,
            to: startLine.from,
            insert: "\n".repeat(insertCount),
          },
        ]
      : [];
  const changes = state.changes(specs);
  const newDoc = changes.apply(doc);
  // 上方有内容时新段取第二个空行（上分隔之后）；文档顶部取首行空行。
  const anchorLine = previousContentLine
    ? newDoc.line(previousContentLine.number + 2)
    : newDoc.line(1);
  const cursor = anchorLine.from;

  return {
    changes,
    selection: EditorSelection.single(cursor),
    freshParagraphStarts: Object.freeze([cursor]),
    restore: {
      inverseChanges: buildInverseChanges(state, changes),
      restoreSelection: state.selection,
      exitCursor: cursor,
    },
    paragraphContext: null,
  };
}

/** 计算当前行对应方向的新段插入计划；不可处理时返回 null。 */
function planParagraphInsert(state: EditorState, direction: Direction): ParagraphInsertPlan | null {
  const range = state.selection.main;
  const head = Math.max(0, Math.min(range.head, state.doc.length));
  const line = state.doc.lineAt(head);
  const classification = classifyLine(state, line);
  if (classification.kind === "unsupported") {
    return null;
  }

  if (direction === "below") {
    let endLine = line;
    let containerRecord: MarkdownRangeRecord | null = null;
    if (classification.kind === "container") {
      containerRecord = selectOutermostContainer(classification.records);
      endLine = containerEndLine(state, containerRecord);
    } else if (classification.kind === "prose" && !isBlankDocumentLine(line)) {
      // 向下跳过同段非空正文续行；遇空行 / 特殊块 / 容器 / 标题停止。
      while (endLine.number < state.doc.lines) {
        const nextLine = state.doc.line(endLine.number + 1);
        if (!isPlainProseLine(state, nextLine)) {
          break;
        }
        endLine = nextLine;
      }
    }
    return planInsertBelow(state, endLine, containerRecord);
  }

  let startLine = line;
  if (classification.kind === "container") {
    const containerRecord = selectOutermostContainer(classification.records);
    startLine = containerStartLine(state, containerRecord);
  } else if (classification.kind === "prose" && !isBlankDocumentLine(line)) {
    // 向上跳过同段非空正文续行；遇空行 / 特殊块 / 容器 / 标题停止。
    while (startLine.number > 1) {
      const previousLine = state.doc.line(startLine.number - 1);
      if (!isPlainProseLine(state, previousLine)) {
        break;
      }
      startLine = previousLine;
    }
  }
  return planInsertAbove(state, startLine);
}

/** 执行一次新段插入事务；未接管时返回 false。 */
function runParagraphInsert(
  target: { readonly state: EditorState; dispatch: (transaction: Transaction) => void },
  direction: Direction,
): boolean {
  const { state, dispatch } = target;
  if (state.readOnly || !isEligibleState(state)) {
    return false;
  }
  const plan = planParagraphInsert(state, direction);
  if (!plan) {
    return false;
  }
  const effects: StateEffect<unknown>[] = [
    setProseSplitStateEffect.of({
      freshParagraphStarts: plan.freshParagraphStarts,
      restore: plan.restore,
    }),
  ];
  if (plan.paragraphContext) {
    effects.push(setContainerExitParagraphContextEffect.of(plan.paragraphContext));
  }
  dispatch(
    state.update({
      changes: plan.changes,
      selection: plan.selection,
      scrollIntoView: true,
      userEvent: "input",
      effects,
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
}

/** `Mod-Enter`：在当前段 / 容器下方新起独立 Markdown 段落。 */
export const insertParagraphBelow: StateCommand = (target) => runParagraphInsert(target, "below");

/** `Mod-Shift-Enter`：在当前段 / 容器上方新起独立 Markdown 段落。 */
export const insertParagraphAbove: StateCommand = (target) => runParagraphInsert(target, "above");

/**
 * 挂载到 WYSIWYG 投影扩展的键位（`Prec.high`）：
 * - `Prec.highest` 的链接 / HTML 源码 / AI 建议键位先运行；
 * - 根键位的 `editGraphicalCodeBlock`（同 `Prec.high` 但挂在投影扩展之前）先于本键位；
 * - 仅在非 IME 合成中时接管，其余场景返回 false 放行。
 */
export const paragraphInsertKeymap: Extension = Prec.high(
  keymap.of([
    {
      key: "Mod-Enter",
      run: (view) => isWysiwygMode(view.state) && runEditingShortcut(view, insertParagraphBelow),
    },
    {
      key: "Mod-Shift-Enter",
      run: (view) => isWysiwygMode(view.state) && runEditingShortcut(view, insertParagraphAbove),
    },
  ]),
);
