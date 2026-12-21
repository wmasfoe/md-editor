/**
 * @file hard-break-continuation-boundary.ts
 * @description 真实硬换行边界定位与 Enter 拆段计划。
 *
 * 这里把「行尾硬换行标记起点（视觉行尾）」与「续行内容起点」识别为同一结构边界：
 * - 只接受 parserCoverage=complete、有效、已投影的 HardBreak 记录（反斜杠 / 两个以上空格）；
 * - 行尾位置与投影原子范围一致：含配对反斜杠的隐藏起点；续行起点按真实容器链前缀与
 *   CommonMark 续行忽略空白计算，覆盖嵌套引用/列表与 lazy continuation；
 * - Enter 计划只做一处替换：消费硬换行标记及旧连接（标记、物理换行、续行结构前缀），
 *   按普通 Enter 的容器规则写回分段或同级条目，光标停在原续行内容之前。
 *
 * 不在此模块处理：手工键入标记（hard-break-commands 的既有路径）、行内 `<br>`（HTMLTag
 * 投影）、代码/表格等受保护块（isEditableHardBreakContext 拒绝）。
 */

import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, type EditorState, type Line } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import {
  continuationPrefixAt,
  hasVisibleDocumentContent,
} from "../../markdown/line-break-container-prefix.ts";
import { extendWithPairedBackslash } from "../../markdown/line-break-paired-backslash.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { lineBreakProjectionField } from "../projections/line-break-projection.ts";
import { parseQuoteLinePrefix, resolveQuoteLine } from "../projections/list-projection.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { isEditableHardBreakContext } from "./hard-break-context.ts";
import {
  innermostListContinuationOwner,
  listSiblingItemPrefix,
  recordsOnLine,
  setContainerContinuationMarkerEffect,
} from "./container-exit.ts";
import { setProseSplitStateEffect } from "./prose-split.ts";

export interface ProjectedHardBreakBoundary {
  readonly record: MarkdownRangeRecord;
  readonly breakLine: Line;
  readonly continuationLine: Line;
  /** 投影隐藏范围起点（含配对反斜杠），也是视觉行尾停靠位置。 */
  readonly markerFrom: number;
  /** 标记源码终点（物理换行之前）。 */
  readonly markerEnd: number;
  /** 旧连接终点 = 续行内容起点（投影原子范围终点）。 */
  readonly connectionEnd: number;
}

export interface HardBreakBoundaryEnterPlan {
  /** 本次单事务替换的旧连接范围 [from, to)。 */
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  /** 替换后的新段 / 新项原续行内容起点光标。 */
  readonly cursor: number;
  /** 是否落在引用 / 列表容器（用于保持既有容器续行标记语义）。 */
  readonly container: boolean;
}

/** 续行结构前缀（容器链）匹配后的额外 ASCII 空白长度；即投影原子范围终点偏移。 */
function continuationContentLength(
  state: EditorState,
  record: MarkdownRangeRecord,
  continuationLine: Line,
): number {
  const requiredPrefix = continuationPrefixAt(state, record.fullRange.from);
  const text = continuationLine.text;
  let structuralLength = 0;
  while (
    structuralLength < requiredPrefix.length &&
    structuralLength < text.length &&
    text[structuralLength] === requiredPrefix[structuralLength]
  ) {
    structuralLength += 1;
  }
  let length = structuralLength;
  while (length < text.length && (text[length] === " " || text[length] === "\t")) {
    length += 1;
  }
  return length;
}

/**
 * 定位光标当前所在的已投影硬换行边界。
 *
 * 光标必须正好停在投影原子范围的两端之一：
 * - `markerFrom`：视觉行尾（硬换行标记起点，含配对反斜杠起始）；
 * - `connectionEnd`：续行内容起点（跳过容器续行前缀与额外 ASCII 空白之后）。
 */
export function findProjectedHardBreakBoundary(
  state: EditorState,
  head: number,
): ProjectedHardBreakBoundary | null {
  const projection = state.field(lineBreakProjectionField, false);
  if (!projection || projection.mode !== "wysiwyg") {
    return null;
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  const doc = state.doc;
  for (const record of index.records) {
    if (
      record.nodeName !== "HardBreak" ||
      record.parserCoverage !== "complete" ||
      !isEffectiveHardBreakRecord(state, record)
    ) {
      continue;
    }
    const raw = doc.sliceString(record.fullRange.from, record.fullRange.to);
    const newlineLength = raw.endsWith("\r\n") ? 2 : raw.endsWith("\n") ? 1 : 0;
    if (newlineLength === 0) {
      continue;
    }
    const markerEnd = record.fullRange.to - newlineLength;
    if (markerEnd <= record.fullRange.from) {
      continue;
    }
    const breakLine = doc.lineAt(record.fullRange.from);
    const markerFrom =
      breakLine.from +
      extendWithPairedBackslash(breakLine.text, record.fullRange.from - breakLine.from);
    const continuationLine = doc.lineAt(record.fullRange.to);
    if (continuationLine.from !== record.fullRange.to) {
      continue;
    }
    const connectionEnd =
      continuationLine.from + continuationContentLength(state, record, continuationLine);
    if (head !== markerFrom && head !== connectionEnd) {
      continue;
    }
    if (!hasVisibleDocumentContent(state, breakLine.from, record.fullRange.from)) {
      continue;
    }
    if (!hasVisibleDocumentContent(state, connectionEnd, continuationLine.to)) {
      continue;
    }
    if (!isEditableHardBreakContext(state, markerFrom, connectionEnd)) {
      continue;
    }
    return Object.freeze({
      record,
      breakLine,
      continuationLine,
      markerFrom,
      markerEnd,
      connectionEnd,
    });
  }
  return null;
}

/** 容器链内当前边界的目标容器归属：内嵌引用优先于外层列表，其余为列表同级项。 */
function planBoundaryContainerSeparation(
  state: EditorState,
  breakLine: Line,
): { readonly insert: string; readonly container: boolean } {
  const records = recordsOnLine(state, breakLine);
  const owner = innermostListContinuationOwner(state, breakLine, records);
  const quoteRecords = records.filter((candidate) => candidate.kind === "quote");
  const hasInnerQuote =
    owner !== null &&
    quoteRecords.some((candidate) => candidate.fullRange.from > owner.record.fullRange.from);
  if (owner && !hasInnerQuote) {
    // 列表新起同级条目：复用既有列表编号/checkbox/嵌套缩进规则。
    return { insert: `\n${listSiblingItemPrefix(state, owner)}`, container: true };
  }
  if (hasInnerQuote) {
    // 列表项内嵌引用：留在内层引用，补完整引用+列表续行前缀。
    return { insert: `\n${continuationPrefixAt(state, breakLine.to)}`, container: true };
  }
  if (quoteRecords.length > 0) {
    // 引用内分段：与 handleBlockquoteEnter 同口径，以已解析 quote 容器深度前缀生成
    // 空引用分隔行 + 新段前缀（覆盖首行、显式续行与省略 marker 的 lazy continuation）。
    const resolved = resolveQuoteLine(state, breakLine);
    if (resolved) {
      return { insert: `\n${resolved.separator}\n${resolved.prefix}`, container: true };
    }
    const parsed = parseQuoteLinePrefix(breakLine.text);
    if (parsed) {
      const separator = parsed.prefix.replace(/[ \t]+$/u, "");
      return { insert: `\n${separator}\n${parsed.prefix}`, container: true };
    }
    return { insert: `\n${continuationPrefixAt(state, breakLine.to)}`, container: true };
  }
  // 普通正文：删除旧连接后按普通 Enter 生成空行分段，落在原续行内容前。
  return { insert: "\n\n", container: false };
}

/**
 * 规划在已投影硬换行边界按 Enter 的单事务替换。
 *
 * 两个停靠位置（视觉行尾 / 续行内容起点）得到完全相同的替换与最终光标。
 */
export function planHardBreakBoundaryEnter(
  state: EditorState,
  head: number,
): HardBreakBoundaryEnterPlan | null {
  const boundary = findProjectedHardBreakBoundary(state, head);
  if (!boundary) {
    return null;
  }
  const { breakLine, markerFrom, connectionEnd } = boundary;
  const { insert, container } = planBoundaryContainerSeparation(state, breakLine);
  return {
    from: markerFrom,
    to: connectionEnd,
    insert,
    cursor: markerFrom + insert.length,
    container,
  };
}

/** 在已投影硬换行边界按 Enter：单事务消费旧连接，按普通 Enter 规则重建分段/同级条目。 */
export function handleHardBreakBoundaryEnter(view: EditorView): boolean {
  const { state } = view;
  const plan = planHardBreakBoundaryEnter(state, state.selection.main.head);
  if (!plan) {
    return false;
  }
  const removed = state.doc.sliceString(plan.from, plan.to);
  const restore = {
    inverseChanges: [{ from: plan.from, to: plan.from + plan.insert.length, insert: removed }],
    restoreSelection: state.selection,
    exitCursor: plan.cursor,
  };
  view.dispatch(
    state.update({
      changes: { from: plan.from, to: plan.to, insert: plan.insert },
      selection: EditorSelection.cursor(plan.cursor),
      scrollIntoView: true,
      userEvent: "input.insertLine",
      effects: [
        setProseSplitStateEffect.of({
          freshParagraphStarts: Object.freeze([]),
          restore,
        }),
        ...(plan.container ? [setContainerContinuationMarkerEffect.of(true)] : []),
      ],
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
}
