/**
 * @fileoverview 外部磁盘变更的三向裁决 (External Disk Change Reconciliation)
 *
 * 当宿主在编辑器之外观测到磁盘文档发生变化（外部编辑器保存、版本控制检出、
 * 脚本重写等）时，必须在不丢失用户实时草稿的前提下决定后续动作。判断依据只有三份文本：
 *
 * 1. **基线** (`baseline`)：上一次由「打开」或「成功保存」观测到的磁盘文本；
 * 2. **当前磁盘** (`disk`)：刚刚读到的磁盘文本（可能已消失）；
 * 3. **实时草稿** (`draftMarkdown`)：编辑器缓冲区里的当前文本。
 *
 * 裁决结果只有四种：磁盘未变（无动作）、缓冲区干净（直接刷新）、编辑互不重叠或完全
 * 等价（安全合并），以及真冲突/无法安全合并（交回宿主做人工审阅）。
 *
 * 本模块是**纯函数 + 平台无关**的：磁盘读取、版本令牌、落盘和 UI 都属于宿主，
 * 这里只负责编辑语义，因此 Web / uTools / 移动端可以复用同一套裁决。
 */

import { normalizeLineEndings, type Markdown } from "@md-editor/shared";

/**
 * 宿主观测到的磁盘文档状态。
 *
 * `version` 是宿主侧的不透明内容令牌（桌面端为内容摘要），用于：
 * - 保存时把「期望基线」交给原生层，在原子 rename 之前与磁盘当前状态比对；
 * - 识别「读取期间基线已被保存推进」这种迟到读取，避免用过期快照覆盖新内容。
 */
export interface DiskDocumentState {
  /** 磁盘上的 Markdown 文本（换行已归一为 \n） */
  readonly markdown: Markdown;
  /** 宿主侧不透明内容版本令牌 */
  readonly version: string;
}

/** 需要人工审阅的原因 */
export type ExternalConflictReason =
  /** 草稿与磁盘编辑落在同一区域，无法安全合并 */
  | "overlapping-edits"
  /** 变更规模超出安全合并阈值（宁可让用户决定，也不做可能截断的合并） */
  | "merge-unavailable"
  /** 磁盘文件已不存在（被删除、移走或重命名） */
  | "disk-missing";

/** 三向裁决结果 */
export type ExternalDiskDecision =
  /** 磁盘内容与基线一致：无需任何动作 */
  | { readonly kind: "unchanged" }
  /** 缓冲区干净：可以直接采用磁盘文本（保留选区/视口由渲染层负责） */
  | { readonly kind: "refresh"; readonly disk: DiskDocumentState }
  /** 编辑互不重叠或完全等价：采用合并文本，同时把基线推进到磁盘文本 */
  | {
      readonly kind: "merged";
      readonly disk: DiskDocumentState;
      readonly markdown: Markdown;
    }
  /** 真冲突：保留草稿、不得覆盖已变化的文件，交回宿主做本地化差异审阅 */
  | {
      readonly kind: "conflict";
      readonly disk: DiskDocumentState | null;
      readonly reason: ExternalConflictReason;
    };

/** 一段按字符坐标给出的文本改动（把 `[from, to)` 换成 `insert`）。 */
export interface MarkdownTextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** 三向合并结果 */
export type ThreeWayMergeResult =
  | { readonly status: "merged"; readonly markdown: Markdown }
  | {
      readonly status: "conflict";
      readonly reason: Extract<ExternalConflictReason, "overlapping-edits" | "merge-unavailable">;
    };

/**
 * 行级 LCS 动态规划的安全上限（单元格数）。
 *
 * 超过上限时不做合并，直接返回 `merge-unavailable`：合并失败只会多开一次人工审阅，
 * 而硬算大矩阵会阻塞 UI 线程并让「跟随外部变更」变成卡顿来源。
 */
const MAX_MERGE_MATRIX_CELLS = 1_000_000;

/** 基线坐标下的一段替换（`start === end` 表示纯插入） */
interface LineHunk {
  readonly start: number;
  readonly end: number;
  readonly lines: readonly string[];
}

/**
 * 判断外部磁盘变更应如何落到当前文档。
 *
 * @param input.baseline 上次打开/成功保存观测到的磁盘状态
 * @param input.disk 刚刚读到的磁盘状态；`null` 表示文件已不存在
 * @param input.draftMarkdown 编辑器缓冲区的实时草稿
 */
export function decideExternalDiskChange(input: {
  readonly baseline: DiskDocumentState;
  readonly disk: DiskDocumentState | null;
  readonly draftMarkdown: Markdown;
}): ExternalDiskDecision {
  const { disk } = input;
  if (disk === null) {
    return { kind: "conflict", disk: null, reason: "disk-missing" };
  }
  if (disk.version === input.baseline.version) {
    return { kind: "unchanged" };
  }

  const baselineMarkdown = normalizeLineEndings(input.baseline.markdown);
  const diskMarkdown = normalizeLineEndings(disk.markdown);
  const draftMarkdown = normalizeLineEndings(input.draftMarkdown);
  const normalizedDisk: DiskDocumentState =
    disk.markdown === diskMarkdown ? disk : { ...disk, markdown: diskMarkdown };

  if (diskMarkdown === baselineMarkdown) {
    // 版本令牌变了但文本没变（例如仅换行风格变化）：推进基线，绝不覆盖草稿。
    return draftMarkdown === baselineMarkdown
      ? { kind: "refresh", disk: normalizedDisk }
      : { kind: "merged", disk: normalizedDisk, markdown: draftMarkdown };
  }
  if (draftMarkdown === baselineMarkdown) {
    return { kind: "refresh", disk: normalizedDisk };
  }
  if (draftMarkdown === diskMarkdown) {
    // 等价编辑：草稿已经等于磁盘内容，只需推进基线，脏标记随之清除。
    return { kind: "merged", disk: normalizedDisk, markdown: draftMarkdown };
  }

  const merge = mergeMarkdownVersions({
    base: baselineMarkdown,
    ours: draftMarkdown,
    theirs: diskMarkdown,
  });
  if (merge.status === "merged") {
    return { kind: "merged", disk: normalizedDisk, markdown: merge.markdown };
  }
  return { kind: "conflict", disk: normalizedDisk, reason: merge.reason };
}

/**
 * 行级三向合并：`ours`（草稿）与 `theirs`（磁盘）都相对于 `base`（基线）求改动块。
 *
 * 合并规则（与 git 的保守行为一致，但**只按行**）：
 * - 两侧改动块互不重叠 ⇒ 全部应用；
 * - 两侧在完全相同的基线区间做了完全相同的替换 ⇒ 视为等价编辑，只应用一次；
 * - 其余重叠（含同位置的不同插入）⇒ 冲突，交回宿主人工处理。
 */
export function mergeMarkdownVersions(input: {
  readonly base: Markdown;
  readonly ours: Markdown;
  readonly theirs: Markdown;
}): ThreeWayMergeResult {
  const base = splitLines(normalizeLineEndings(input.base));
  const ours = splitLines(normalizeLineEndings(input.ours));
  const theirs = splitLines(normalizeLineEndings(input.theirs));

  const ourHunks = collectLineHunks(base, ours);
  if (ourHunks === null) return { status: "conflict", reason: "merge-unavailable" };
  const theirHunks = collectLineHunks(base, theirs);
  if (theirHunks === null) return { status: "conflict", reason: "merge-unavailable" };

  const applied: LineHunk[] = [];
  for (const hunk of ourHunks) {
    applied.push(hunk);
  }
  for (const hunk of theirHunks) {
    if (applied.some((existing) => isSameHunk(existing, hunk))) {
      // 同一处、同一内容的改动：两侧等价，应用一次即可。
      continue;
    }
    if (applied.some((existing) => isOverlappingHunk(existing, hunk))) {
      return { status: "conflict", reason: "overlapping-edits" };
    }
    applied.push(hunk);
  }

  applied.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged = [...base];
  for (let index = applied.length - 1; index >= 0; index -= 1) {
    const hunk = applied[index]!;
    merged.splice(hunk.start, hunk.end - hunk.start, ...hunk.lines);
  }
  return { status: "merged", markdown: joinLines(merged) };
}

/**
 * 计算把 `base` 变成 `next` 的最小**行级**改动（字符坐标基于 `base`）。
 *
 * 宿主采用外部文本时必须把它落成局部改动，而不是整篇替换：整篇替换会让编辑器
 * 已有的撤销栈映射到错位的内容上 —— 用户撤销自己刚打的字，反而把外部改动覆盖掉。
 * 行级粒度与三向合并的粒度一致，因此合并结果相对草稿的差异永远落在磁盘改过的整行上，
 * 绝不会横切用户自己的编辑。
 *
 * @returns 按 `from` 升序、互不重叠的改动；文本相同返回空数组
 */
export function diffMarkdownChanges(base: Markdown, next: Markdown): readonly MarkdownTextChange[] {
  const baseLf = normalizeLineEndings(base);
  const nextLf = normalizeLineEndings(next);
  if (baseLf === nextLf) return [];
  const baseLines = splitLinesKeepingBreaks(baseLf);
  const nextLines = splitLinesKeepingBreaks(nextLf);
  const hunks = collectLineHunks(baseLines, nextLines);
  if (hunks === null) {
    // 超出安全阈值：LCS 矩阵会阻塞 UI。退化成一整段改动（仍是一份正确的内容）。
    return [{ from: 0, to: baseLf.length, insert: nextLf }];
  }
  const offsets = lineStartOffsets(baseLines);
  return hunks.map((hunk) => ({
    from: offsets[hunk.start]!,
    to: offsets[hunk.end]!,
    insert: hunk.lines.join(""),
  }));
}

/**
 * 计算 `variant` 相对于 `base` 的改动块（基线坐标）。
 *
 * @returns 改动块列表；改动规模超出安全阈值时返回 `null`
 */
function collectLineHunks(
  base: readonly string[],
  variant: readonly string[],
): readonly LineHunk[] | null {
  let prefix = 0;
  while (prefix < base.length && prefix < variant.length && base[prefix] === variant[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < base.length - prefix &&
    suffix < variant.length - prefix &&
    base[base.length - 1 - suffix] === variant[variant.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const baseMiddle = base.slice(prefix, base.length - suffix);
  const variantMiddle = variant.slice(prefix, variant.length - suffix);
  if (baseMiddle.length === 0) {
    return variantMiddle.length === 0 ? [] : [{ start: prefix, end: prefix, lines: variantMiddle }];
  }
  if (variantMiddle.length === 0) {
    return [{ start: prefix, end: prefix + baseMiddle.length, lines: [] }];
  }
  if (baseMiddle.length * variantMiddle.length > MAX_MERGE_MATRIX_CELLS) {
    return null;
  }

  // 最长公共子序列：回溯得到等价的中间序列，再压缩成基线坐标下的改动块。
  const matrix: number[][] = Array.from({ length: baseMiddle.length + 1 }, () =>
    Array.from({ length: variantMiddle.length + 1 }, () => 0),
  );
  for (let i = 1; i <= baseMiddle.length; i += 1) {
    for (let j = 1; j <= variantMiddle.length; j += 1) {
      matrix[i]![j] =
        baseMiddle[i - 1] === variantMiddle[j - 1]
          ? matrix[i - 1]![j - 1]! + 1
          : Math.max(matrix[i - 1]![j]!, matrix[i]![j - 1]!);
    }
  }

  const steps: Array<{ kind: "equal" } | { kind: "remove" } | { kind: "add"; line: string }> = [];
  let i = baseMiddle.length;
  let j = variantMiddle.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && baseMiddle[i - 1] === variantMiddle[j - 1]) {
      steps.push({ kind: "equal" });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || matrix[i]![j - 1]! >= matrix[i - 1]![j]!)) {
      steps.push({ kind: "add", line: variantMiddle[j - 1]! });
      j -= 1;
    } else {
      steps.push({ kind: "remove" });
      i -= 1;
    }
  }
  steps.reverse();

  const hunks: LineHunk[] = [];
  let baseIndex = prefix;
  let pending: { start: number; end: number; lines: string[] } | null = null;
  for (const step of steps) {
    if (step.kind === "equal") {
      if (pending) hunks.push(Object.freeze({ ...pending, lines: Object.freeze(pending.lines) }));
      pending = null;
      baseIndex += 1;
      continue;
    }
    pending ??= { start: baseIndex, end: baseIndex, lines: [] };
    if (step.kind === "remove") {
      baseIndex += 1;
      pending.end = baseIndex;
    } else {
      pending.lines.push(step.line);
    }
  }
  if (pending) hunks.push(Object.freeze({ ...pending, lines: Object.freeze(pending.lines) }));
  return hunks;
}

function isSameHunk(left: LineHunk, right: LineHunk): boolean {
  return (
    left.start === right.start &&
    left.end === right.end &&
    left.lines.length === right.lines.length &&
    left.lines.every((line, index) => line === right.lines[index])
  );
}

/**
 * 改动块是否落在同一基线区间。
 *
 * 纯插入块（`start === end`）只在**严格落在**另一改动块内部时才算重叠：紧贴边界的插入
 * 与相邻改动可以安全共存（这是「在别处插入一段」最常见的情形）。
 */
function isOverlappingHunk(left: LineHunk, right: LineHunk): boolean {
  const leftIsInsert = left.start === left.end;
  const rightIsInsert = right.start === right.end;
  if (leftIsInsert && rightIsInsert) {
    return left.start === right.start;
  }
  if (leftIsInsert) {
    return right.start < left.start && left.start < right.end;
  }
  if (rightIsInsert) {
    return left.start < right.start && right.start < left.end;
  }
  return left.start < right.end && right.start < left.end;
}

function splitLines(text: Markdown): string[] {
  return text.length === 0 ? [] : text.split("\n");
}

/**
 * 按行切分但**保留换行符**。
 *
 * `diffMarkdownChanges` 需要把改动块拼回原文，字符偏移也不能在末尾换行处错位，
 * 因此这里的「行」自带终止符（末行可能没有）。
 */
function splitLinesKeepingBreaks(text: Markdown): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    const breakIndex = text.indexOf("\n", start);
    if (breakIndex === -1) {
      lines.push(text.slice(start));
      break;
    }
    lines.push(text.slice(start, breakIndex + 1));
    start = breakIndex + 1;
  }
  return lines;
}

/** 每行起始处的字符偏移（末尾多一格 = 全文长度）。 */
function lineStartOffsets(lines: readonly string[]): readonly number[] {
  const offsets: number[] = Array.from({ length: lines.length + 1 }, () => 0);
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    offsets[index] = offset;
    offset += lines[index]!.length;
  }
  offsets[lines.length] = offset;
  return offsets;
}

function joinLines(lines: readonly string[]): Markdown {
  return lines.join("\n");
}
