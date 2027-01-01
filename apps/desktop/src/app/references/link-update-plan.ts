/**
 * @file link-update-plan.ts
 * @description 移动/改名后的链接修复计划（纯函数，不做任何 I/O，不碰 store）。
 *
 * 计划在**移动之后**构建，因此每个引用都要先还原成「移动前视角」再判断：
 * 1. `oldSource = inverseMovedPath(当前文档路径)`；
 * 2. 用移动前的存在性谓词 `preMoveExists(p) = existingMappedPaths.has(mapMovedPath(p))`
 *    解析原地址——它复刻一期的 `isKnown`，只是把「现在是否存在」换成「移动后是否还在」；
 * 3. `newTarget = mapMovedPath(oldAbsolute)`，只有 `resolved` 且映射后确实存在才改写。
 *
 * 这样不需要「移动前快照」，冷启动也能工作；同时绝不猜测：原本缺失、工作区外、
 * 外部协议、纯锚点、候选不唯一命中之外的情况一律不动。
 */

import type { MarkdownReferenceKind, MarkdownSourceRange } from "@md-editor/editor";
import {
  dirname,
  formatReferenceTarget,
  inferReferenceTargetStyle,
  parseReferenceTarget,
  resolveReferenceTargetSync,
  splitReferenceTargetSuffix,
} from "@md-editor/file-system";
import { linkUpdateEditKey } from "./link-update-edit-key";
import type { ReferenceIndexDocument } from "./reference-index";
import type { ReferenceOccurrence } from "./reference-extraction";
import { normalizeWritePath, writePathKey } from "../runtime/window-operation-coordinator";

/** 一次移动/改名的路径映射（规范化绝对路径）。 */
export interface PathMoveMapping {
  readonly kind: "file" | "folder";
  readonly from: string;
  readonly to: string;
}

/** 计划构建输入。 */
export interface LinkUpdatePlanInput {
  readonly mapping: PathMoveMapping;
  /** 工作区根；为空表示没有工作区语义（根绝对地址按文件系统绝对路径解析）。 */
  readonly workspaceRoot: string | null;
  /** 移动后索引里的文档（含打开文档的缓冲区覆盖层）。 */
  readonly documents: readonly ReferenceIndexDocument[];
  /**
   * `mapMovedPath(candidate)` 的批量存在性结果。
   *
   * 由宿主用一次原生批量查询取回（覆盖 PDF、目录、树外附件），计划层零逐路径 I/O。
   */
  readonly existingMappedPaths: ReadonlySet<string>;
}

/** 一条待改写的引用。 */
export interface LinkUpdateEdit {
  /** 移动后的源文档路径。 */
  readonly sourcePath: string;
  readonly kind: MarkdownReferenceKind;
  /** 目标地址在源码中的范围（应用时按它原地替换）。 */
  readonly targetRange: MarkdownSourceRange;
  readonly rawTarget: string;
  readonly newRawTarget: string;
  /** 引用所在行号（1 起）；正文不可得时为 `null`。 */
  readonly line: number | null;
  /** 引用身份，供 apply 阶段在重新抽取后匹配。 */
  readonly occurrence: ReferenceOccurrence;
  /** 移动前的目标绝对路径。 */
  readonly oldAbsolute: string;
  /** 移动后的目标绝对路径。 */
  readonly newAbsolute: string;
  readonly retainedId?: string;
  readonly retryUnresolved?: boolean;
  readonly retrySourceDigest?: Promise<string | null>;
}

/** 一次移动对应的修复计划。 */
export interface LinkUpdatePlan {
  readonly mapping: PathMoveMapping;
  readonly edits: readonly LinkUpdateEdit[];
  /** 涉及改写的文档数。 */
  readonly documentCount: number;
}

/** 一次计划调用内复用的映射常量（不含任何跨调用缓存）。 */
interface PreparedPathMoveMapping {
  readonly kind: PathMoveMapping["kind"];
  readonly to: string;
  readonly fromKey: string;
  readonly fromPrefix: string;
  readonly fromSegments: number;
  readonly toPrefix: string;
}

type NormalizePathForMapping = (path: string) => string;
type PathKeyForMapping = (path: string) => string;

/** 规范化 mapping 端点；buildLinkUpdatePlan 可注入单次调用的缓存函数。 */
function preparePathMoveMapping(
  mapping: PathMoveMapping,
  normalize: NormalizePathForMapping = normalizeWritePath,
  writeKey: PathKeyForMapping = writePathKey,
): PreparedPathMoveMapping {
  const from = normalize(mapping.from);
  const to = normalize(mapping.to);
  const fromKey = writeKey(from);
  return {
    kind: mapping.kind,
    to,
    fromKey,
    fromPrefix: fromKey.endsWith("/") ? fromKey : `${fromKey}/`,
    fromSegments: from.replace(/\/$/u, "").split("/").length,
    toPrefix: to.replace(/\/$/u, ""),
  };
}

/** 使用预处理的 mapping 执行与原 mapMovedPath 相同的路径映射。 */
function mapMovedPathWithPrepared(
  path: string,
  mapping: PreparedPathMoveMapping,
  normalize: NormalizePathForMapping = normalizeWritePath,
  writeKey: PathKeyForMapping = writePathKey,
): string {
  const target = normalize(path);
  const targetKey = writeKey(target);
  if (targetKey === mapping.fromKey) return mapping.to;
  if (mapping.kind === "file") return target;
  if (!targetKey.startsWith(mapping.fromPrefix)) return target;
  return `${mapping.toPrefix}/${target.split("/").slice(mapping.fromSegments).join("/")}`;
}

/**
 * 把移动前的路径映射到移动后。
 *
 * 文件夹按前缀替换整棵子树，其余路径原样返回；
 * 只接受单个 mapping，不做大小写折叠——大小写只变的改名由调用方给出显式 mapping。
 */
export function mapMovedPath(path: string, mapping: PathMoveMapping): string {
  return mapMovedPathWithPrepared(path, preparePathMoveMapping(mapping));
}

/** 把移动后的路径还原为移动前的路径（`mapMovedPath` 的反向映射）。 */
export function inverseMovedPath(path: string, mapping: PathMoveMapping): string {
  return mapMovedPath(path, { kind: mapping.kind, from: mapping.to, to: mapping.from });
}

/**
 * 构建链接修复计划。
 *
 * 算法见 PRD §4.2：先反演源路径、再用移动前视角解析、最后按**新**源路径重新格式化地址。
 * 同一 `(sourcePath, targetRange)` 只保留一条（引用式使用与其定义指向同一段地址；
 * 身份取定义那条，见下方去重注释）；输出按 `(sourcePath, targetRange.from)` 稳定排序，
 * 保证展示与 apply 的确定性。
 */
export function buildLinkUpdatePlan(input: LinkUpdatePlanInput): LinkUpdatePlan {
  const { mapping, workspaceRoot, documents, existingMappedPaths } = input;

  // 单次计划调用内复用重复的路径规范化、父目录与解析结果；依赖上下文（mapping、
  // workspaceRoot、existingMappedPaths）在此次调用内固定，任何 Map 都不会跨调用存活。
  const normalizedPathCache = new Map<string, string>();
  const normalizeCached = (path: string): string => {
    const cached = normalizedPathCache.get(path);
    if (cached !== undefined) return cached;
    const normalized = normalizeWritePath(path);
    normalizedPathCache.set(path, normalized);
    return normalized;
  };
  const pathKeyCache = new Map<string, string>();
  const writeKeyCached = (path: string): string => {
    const cached = pathKeyCache.get(path);
    if (cached !== undefined) return cached;
    const key = writePathKey(path);
    pathKeyCache.set(path, key);
    return key;
  };

  const forwardMapping = preparePathMoveMapping(mapping, normalizeCached, writeKeyCached);
  const inverseMapping = preparePathMoveMapping(
    { kind: mapping.kind, from: mapping.to, to: mapping.from },
    normalizeCached,
    writeKeyCached,
  );
  const mappedForwardCache = new Map<string, string>();
  const mapForward = (path: string): string => {
    const cached = mappedForwardCache.get(path);
    if (cached !== undefined) return cached;
    const mapped = mapMovedPathWithPrepared(path, forwardMapping, normalizeCached, writeKeyCached);
    mappedForwardCache.set(path, mapped);
    return mapped;
  };
  const mappedInverseCache = new Map<string, string>();
  const mapInverse = (path: string): string => {
    const cached = mappedInverseCache.get(path);
    if (cached !== undefined) return cached;
    const mapped = mapMovedPathWithPrepared(path, inverseMapping, normalizeCached, writeKeyCached);
    mappedInverseCache.set(path, mapped);
    return mapped;
  };
  const preMoveExists = (absolutePath: string): boolean =>
    existingMappedPaths.has(mapForward(absolutePath));

  const parsedTargetCache = new Map<string, ReturnType<typeof parseReferenceTarget>>();
  const parseTargetCached = (rawTarget: string) => {
    const cached = parsedTargetCache.get(rawTarget);
    if (cached !== undefined) return cached;
    const parsed = parseReferenceTarget(rawTarget);
    parsedTargetCache.set(rawTarget, parsed);
    return parsed;
  };

  // 外层解析使用固定的 preMoveExists；resolveReferenceTargetSync 的结果只依赖
  // rawTarget、源文档父目录与 workspaceRoot（documentPath 仅用于取父目录）。
  const resolutionCache = new Map<string, ReturnType<typeof resolveReferenceTargetSync>>();
  const resolveTargetCached = (
    rawTarget: string,
    documentPath: string,
    documentDirectory: string,
  ): ReturnType<typeof resolveReferenceTargetSync> => {
    const cacheKey = JSON.stringify([rawTarget, documentDirectory, workspaceRoot]);
    const cached = resolutionCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const resolution = resolveReferenceTargetSync({
      rawTarget,
      documentPath,
      workspaceRoot,
      fileExists: preMoveExists,
    });
    resolutionCache.set(cacheKey, resolution);
    return resolution;
  };

  // 格式化与 round-trip 校验对相同（rawTarget、源父目录、目标、workspaceRoot）是纯函数；
  // 首次仍完整执行 formatReferenceTarget 与 round-trip 守卫，之后复用同一结果。
  const formattedCache = new Map<string, string | null>();
  const formatMovedReferenceCached = (
    rawTarget: string,
    sourcePath: string,
    sourceDirectory: string,
    destination: string,
  ): string | null => {
    const cacheKey = JSON.stringify([rawTarget, sourceDirectory, destination, workspaceRoot]);
    const cached = formattedCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const next = formatMovedReference(
      rawTarget,
      sourcePath,
      destination,
      workspaceRoot,
      writeKeyCached,
    );
    formattedCache.set(cacheKey, next);
    return next;
  };

  const edits: LinkUpdateEdit[] = [];
  const editIndexByRange = new Map<string, number>();

  for (const document of documents) {
    const sourcePath = document.path;
    const sourceDirectory = dirname(sourcePath);
    // 移动前视角的源路径：源文档自己可能就在这次移动里（P4 型「出链也要重算」）。
    const oldSource = mapInverse(sourcePath);
    const oldSourceDirectory = dirname(oldSource);

    for (const [index, reference] of document.references.entries()) {
      const parts = parseTargetCached(reference.rawTarget);
      if (parts.isExternal || parts.isSelfAnchor || parts.pathText.trim().length === 0) continue;

      const resolution = resolveTargetCached(reference.rawTarget, oldSource, oldSourceDirectory);
      // 原本就缺失 / 落在工作区外 / 外部协议：不猜，跳过。
      if (resolution.resolution !== "resolved" || !resolution.absolutePath) continue;

      const oldAbsolute = resolution.absolutePath;
      const newAbsolute = mapForward(oldAbsolute);

      // 只替换地址的路径前缀，`?query` / `#fragment` 原样拼回。
      const newRawTarget = formatMovedReferenceCached(
        reference.rawTarget,
        sourcePath,
        sourceDirectory,
        newAbsolute,
      );
      // 源和目标都没变：字节保持不动，计划里也不留噪声。
      if (newRawTarget === reference.rawTarget) continue;

      // 守卫：计划层会把原地址的 query/fragment 原样拼回格式化结果，格式化层无法替它自检，
      // 所以这里必须再验证一次「新地址能解析回目标」；解不回去的编辑不产出（宁缺毋错）。
      if (!newRawTarget) {
        console.debug(
          `[link-update-plan] 新地址无法解析回目标，跳过该编辑：${sourcePath} ${reference.rawTarget} → ${newRawTarget}`,
        );
        continue;
      }

      // apply 阶段要按 occurrence 重新定位引用；没有身份的引用无法安全匹配，不进入计划。
      const occurrence = document.referenceOccurrences?.[index];
      if (!occurrence) continue;

      const edit: LinkUpdateEdit = {
        sourcePath,
        kind: reference.kind,
        targetRange: reference.targetRange,
        rawTarget: reference.rawTarget,
        newRawTarget,
        line: document.referenceLines?.[index] ?? null,
        occurrence,
        oldAbsolute,
        newAbsolute,
        ...(document.retrySourceDigest !== undefined
          ? { retrySourceDigest: document.retrySourceDigest }
          : {}),
      };

      // 去重按「源文档 + 地址范围」：引用式使用与它的定义指向同一段地址，只能留一条。
      // 注意这里不用 {@link linkUpdateEditKey}（那是勾选/合并身份，按 occurrence 计）。
      const rangeKey = `${sourcePath}\u0000${reference.targetRange.from}:${reference.targetRange.to}`;
      const existingIndex = editIndexByRange.get(rangeKey);
      if (existingIndex !== undefined) {
        const existing = edits[existingIndex]!;
        // 同一段地址被多条引用记录指向（引用式使用 → 定义）：只保留一条改写。
        if (existing.newRawTarget !== newRawTarget) {
          console.warn(
            `[link-update-plan] 同一地址范围出现不同改写结果，保留第一条：${sourcePath}@${reference.targetRange.from}`,
          );
          continue;
        }
        // 身份必须取**定义**那一条：真正被改写的是定义，`reference-use` 只是「谁在用它」。
        // 保留首个 use 作身份会让它在正文里增删/改字时漂移——跨计划不再合并成同一引用
        // （清单渲染两行、apply first-wins 写进旧目标），清单开着时也会把用户刚取消的行
        // 当成新增行重新勾上。行号仍保留首个 use 的那一行，UI 展示位置不变。
        if (edit.kind === "reference-definition" && existing.kind !== "reference-definition") {
          edits[existingIndex] = { ...edit, line: existing.line };
        }
        continue;
      }
      editIndexByRange.set(rangeKey, edits.length);
      edits.push(edit);
    }
  }

  edits.sort(
    (left, right) =>
      comparePaths(left.sourcePath, right.sourcePath) ||
      left.targetRange.from - right.targetRange.from ||
      left.targetRange.to - right.targetRange.to,
  );

  return {
    mapping,
    edits,
    documentCount: new Set(edits.map((edit) => edit.sourcePath)).size,
  };
}

/**
 * 合并待处理队列里的多个计划（last-plan-wins）。
 *
 * 连续移动会产生多个计划：后一个计划对同一引用（同 occurrence）的结论覆盖前一个，
 * 否则先应用 plan1 会让 plan2 的地址看起来像「用户已手改」而被丢弃。
 * 合并结果的 `mapping` 取队列里最后一个（只用于展示/诊断，不再参与计算）。
 */
export function mergeLinkUpdatePlans(
  plans: readonly [LinkUpdatePlan, ...LinkUpdatePlan[]],
): LinkUpdatePlan {
  const byRange = new Map<string, LinkUpdateEdit>();
  for (const plan of plans) {
    for (const edit of plan.edits) byRange.set(linkUpdateEditKey(edit), edit);
  }
  const edits = [...byRange.values()].toSorted(
    (left, right) =>
      comparePaths(left.sourcePath, right.sourcePath) ||
      left.targetRange.from - right.targetRange.from ||
      left.targetRange.to - right.targetRange.to,
  );
  return {
    mapping: plans.at(-1)!.mapping,
    edits,
    documentCount: new Set(edits.map((edit) => edit.sourcePath)).size,
  };
}

function formatMovedReference(
  rawTarget: string,
  sourcePath: string,
  destination: string,
  workspaceRoot: string | null,
  writeKey: PathKeyForMapping = writePathKey,
): string | null {
  const { suffix } = splitReferenceTargetSuffix(rawTarget);
  const style = inferReferenceTargetStyle(rawTarget);
  const prefix = formatReferenceTarget({
    absolutePath: destination,
    documentPath: sourcePath,
    workspaceRoot,
    style: style.style,
    angleBrackets: style.angleBrackets,
    encodeSegments: style.encodeSegments,
  });
  const next = `${prefix}${suffix}`;
  const destinationKey = writeKey(destination);
  const roundTrip = resolveReferenceTargetSync({
    rawTarget: next,
    documentPath: sourcePath,
    workspaceRoot,
    fileExists: (candidate) => writeKey(candidate) === destinationKey,
  });
  return roundTrip.resolution === "resolved" &&
    roundTrip.absolutePath &&
    writeKey(roundTrip.absolutePath) === destinationKey
    ? next
    : null;
}

/** Keep the user's original occurrence and checkbox while following later moves. */
export function followRetainedLinkDestinations(
  plan: LinkUpdatePlan,
  mapping: PathMoveMapping,
  workspaceRoot: string,
): LinkUpdatePlan {
  const edits = plan.edits.map((edit) => {
    const sourcePath = mapMovedPath(edit.sourcePath, mapping);
    const newAbsolute = mapMovedPath(edit.newAbsolute, mapping);
    if (sourcePath === edit.sourcePath && newAbsolute === edit.newAbsolute) return edit;
    const newRawTarget = formatMovedReference(
      edit.rawTarget,
      sourcePath,
      newAbsolute,
      workspaceRoot,
    );
    return {
      ...edit,
      retainedId: linkUpdateEditKey(edit),
      sourcePath,
      newAbsolute,
      newRawTarget: newRawTarget ?? edit.newRawTarget,
      retryUnresolved: newRawTarget === null,
    };
  });
  return { ...plan, edits, documentCount: new Set(edits.map(({ sourcePath }) => sourcePath)).size };
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
