/**
 * @file reference-definition-sync.ts
 * @description 引用定义索引与简写引用候选的构建/增量同步层。
 *
 * 与 `reference-definitions.ts`（纯标签归一化/树采集）分工：
 * - 本模块处理构建期上下文、脏区映射、定义标签增删时对远处简写引用的定向失效；
 * - 范围索引只负责调用本模块并持有产出的不可变状态（不把增量细节塞进索引主文件）。
 */

import type { ChangeDesc, Transaction } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import type {
  MarkdownNodePolicy,
  SourceRange,
  SyntaxPluginRegistry,
} from "@md-editor/plugin-sdk/syntax";
import {
  directChildren,
  insertMergedRange,
  mapRange,
  nodeRange,
  touchesAny,
} from "./extractors/common.ts";
import { getMarkdownNodePolicy } from "./node-policy.ts";
import {
  changedReferenceDefinitionLabels,
  collectReferenceDefinitions,
  createReferenceDefinitionState,
  mergeReferenceDefinitionEntries,
  readShortcutReferenceLabel,
  type ReferenceDefinitionEntry,
  type ReferenceDefinitionIndex,
  type ReferenceDefinitionState,
  type ShortcutReferenceCandidate,
} from "./reference-definitions.ts";

/** 范围索引持有的引用定义/候选只读快照。 */
export interface MarkdownRangeIndexReferenceState {
  readonly definitions: ReferenceDefinitionIndex;
  readonly entries: readonly ReferenceDefinitionEntry[];
  readonly shortcutCandidates: readonly ShortcutReferenceCandidate[];
  readonly signature: string;
}

/** 单次构建/更新传入范围索引的引用上下文。 */
export interface ReferenceBuildContext {
  readonly state: ReferenceDefinitionState;
  readonly carriedShortcutCandidates: readonly ShortcutReferenceCandidate[];
}

const EMPTY_REFERENCE_INDEX_STATE: MarkdownRangeIndexReferenceState = Object.freeze({
  definitions: new Map(),
  entries: Object.freeze([]),
  shortcutCandidates: Object.freeze([]),
  signature: "[]",
});

/**
 * 范围索引实例 → 引用快照。
 *
 * §6.1 例外（已登记）：弱键生命周期元数据。owner 是 `MarkdownRangeIndex` 实例本身；
 * 快照必须与索引同生共死（旧索引被替换后快照立即失效），且不能给索引类增加结构字段
 * （那会把「引用解析」耦合进索引的数据形状）。重置条件：索引实例被回收；
 * 弱引用回收由引擎保证；每个文档各自的索引互不影响。
 */
const referenceStates = new WeakMap<object, MarkdownRangeIndexReferenceState>();

/** 为新建的范围索引挂接引用快照并原样返回。 */
export function attach<T extends object>(index: T, state: MarkdownRangeIndexReferenceState): T {
  referenceStates.set(index, state);
  return index;
}

/** 读取范围索引携带的引用快照（未挂接时返回空快照）。 */
export function of(index: object): MarkdownRangeIndexReferenceState {
  return referenceStates.get(index) ?? EMPTY_REFERENCE_INDEX_STATE;
}

/** 构建上下文：显式传入（增量）或从当前语法树全量采集（首次/刷新）。 */
export function createReferenceBuildContext(
  source: string,
  tree: Tree,
  provided?: ReferenceBuildContext,
): ReferenceBuildContext {
  if (provided) {
    return provided;
  }
  return {
    state: createReferenceDefinitionState(collectReferenceDefinitions(source, tree)),
    carriedShortcutCandidates: [],
  };
}

/** 合并脏区外复用与脏区内新采集的简写引用候选（按节点起点排序去重）。 */
export function mergeShortcutCandidates(
  carried: readonly ShortcutReferenceCandidate[],
  collected: readonly ShortcutReferenceCandidate[],
): ShortcutReferenceCandidate[] {
  const byRange = new Map<string, ShortcutReferenceCandidate>();
  for (const candidate of [...carried, ...collected]) {
    const key = `${candidate.sourceRange.from}:${candidate.sourceRange.to}`;
    if (!byRange.has(key)) {
      byRange.set(key, candidate);
    }
  }
  return [...byRange.values()].toSorted(
    (left, right) => left.sourceRange.from - right.sourceRange.from,
  );
}

/** 构建期的引用上下文遍历器：解析子节点策略、采集简写引用候选并在结束时产出快照。 */
export interface ReferenceBuildPass {
  readonly definitions: ReferenceDefinitionIndex;
  policyFor(
    child: SyntaxNode,
    source: string,
    blockRange: SourceRange,
    pluginRegistry?: SyntaxPluginRegistry,
  ): MarkdownNodePolicy | null;
  finish(): MarkdownRangeIndexReferenceState;
}

/** 创建一次构建的引用上下文遍历器（增量传入上下文，否则整树采集定义）。 */
export function pass(
  source: string,
  tree: Tree,
  provided?: ReferenceBuildContext,
): ReferenceBuildPass {
  const context = createReferenceBuildContext(source, tree, provided);
  const collected: ShortcutReferenceCandidate[] = [];
  return {
    definitions: context.state.definitions,
    policyFor(child, sourceText, blockRange, pluginRegistry) {
      const childNodes = directChildren(child);
      const childNames = childNodes.map((node) => node.name);
      const shortcutLabel = readShortcutReferenceLabel(child, childNodes, sourceText);
      if (shortcutLabel) {
        collected.push({
          label: shortcutLabel,
          sourceRange: nodeRange(child),
          blockRange,
        });
      }
      return getMarkdownNodePolicy(
        child.name,
        child.parent?.name ?? null,
        childNames,
        pluginRegistry,
        shortcutLabel && context.state.definitions.has(shortcutLabel)
          ? { shortcutReferenceDefined: true }
          : undefined,
      );
    },
    finish() {
      return {
        definitions: context.state.definitions,
        entries: context.state.entries,
        shortcutCandidates: mergeShortcutCandidates(context.carriedShortcutCandidates, collected),
        signature: context.state.signature,
      };
    },
  };
}

export type IncrementalReferenceUpdate = ReferenceBuildContext;

/**
 * 增量维护引用定义状态：
 * 1. 脏区外定义映射复用 + 脏区内定义重扫，重建「首个定义优先」标签索引；
 * 2. 定义标签增/删时，只把受影响标签的远处简写引用块加入脏区（不因普通按键全量重解析）；
 * 3. 产出本次构建上下文与可复用的脏区外简写引用候选。
 */
export function sync(
  previousIndex: object,
  transaction: Transaction,
  tree: Tree,
  oldDirty: readonly SourceRange[],
  newDirty: SourceRange[],
): IncrementalReferenceUpdate {
  const previousReference = of(previousIndex);
  const newSource = transaction.newDoc.toString();
  let state = collectUpdatedReferenceState(
    previousReference.entries,
    transaction.changes,
    tree,
    newSource,
    oldDirty,
    newDirty,
  );
  const changedLabels = changedReferenceDefinitionLabels(
    previousReference.definitions,
    state.definitions,
  );
  if (changedLabels.size > 0) {
    for (const candidate of previousReference.shortcutCandidates) {
      if (!changedLabels.has(candidate.label)) {
        continue;
      }
      const mappedBlockRange = mapRange(candidate.blockRange, transaction.changes);
      if (mappedBlockRange) {
        insertMergedRange(newDirty, mappedBlockRange);
      }
    }
    state = collectUpdatedReferenceState(
      previousReference.entries,
      transaction.changes,
      tree,
      newSource,
      oldDirty,
      newDirty,
    );
  }
  const carriedShortcutCandidates: ShortcutReferenceCandidate[] = [];
  for (const candidate of previousReference.shortcutCandidates) {
    if (touchesAny(candidate.sourceRange, oldDirty)) {
      continue;
    }
    const sourceRange = mapRange(candidate.sourceRange, transaction.changes);
    const blockRange = mapRange(candidate.blockRange, transaction.changes);
    if (!sourceRange || !blockRange || touchesAny(sourceRange, newDirty)) {
      continue;
    }
    carriedShortcutCandidates.push({ ...candidate, sourceRange, blockRange });
  }
  return { state, carriedShortcutCandidates };
}

function collectUpdatedReferenceState(
  previousEntries: readonly ReferenceDefinitionEntry[],
  changes: ChangeDesc,
  tree: Tree,
  newSource: string,
  oldDirty: readonly SourceRange[],
  newDirty: readonly SourceRange[],
): ReferenceDefinitionState {
  const carried: ReferenceDefinitionEntry[] = [];
  for (const entry of previousEntries) {
    if (touchesAny(entry.sourceRange, oldDirty)) {
      continue;
    }
    const sourceRange = mapRange(entry.sourceRange, changes);
    const blockRange = mapRange(entry.blockRange, changes);
    if (!sourceRange || !blockRange || touchesAny(sourceRange, newDirty)) {
      continue;
    }
    carried.push({ ...entry, sourceRange, blockRange });
  }
  const fresh = collectReferenceDefinitions(newSource, tree, newDirty);
  return createReferenceDefinitionState(mergeReferenceDefinitionEntries([...carried, ...fresh]));
}
