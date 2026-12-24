/**
 * @file cjk-typography.ts
 * @description 中文排版规范化的**纯计算层**：把「完整语法覆盖 + 选区源码范围」翻译成编辑清单。
 *
 * ## 为什么在 editor 包
 *
 * 规则本体是**机械文本规则**（Han ↔ 拉丁字母/数字之间补空格、常见半角标点按中文语境转全角），
 * 但「哪些源码不许改」只能由语法决定（代码围栏、行内代码、链接目标、裸 URL、YAML、HTML、
 * MDX 属性……）。语法归属编辑器，所以本模块与范围索引 / 语法树同侧，宿主（desktop）只拿到
 * 编辑清单与预览文本，不再自行解析 Markdown —— 与 arch 边界一致：provider 无关、无 AI。
 *
 * ## 三条不变量
 *
 * 1. **只改选区内部**：任何编辑的 `from/to` 都落在选区源码范围内；选区外的正文、标记与空白
 *    一个字符都不动（补空格要求两侧字符都在选区内，避免把空格插到选区外）。
 * 2. **受保护范围一律跳过**：代码、行内代码、链接目标/标题、裸 URL、YAML、HTML、MDX 标签属性
 *    与 MDX 表达式（`{…}`）属于「原样保留」的源码，绝不参与改写。裸 URL 与 MDX 表达式
 *    在语法树里覆盖不全，另按源码扫描兜底（见 `collectBareUrlRanges`）。
 * 3. **完整语法覆盖才出计划**：范围索引不是 `complete` 时无法判定受保护范围，直接拒绝出计划
 *    （fail-closed），不拿半棵树猜。
 * 4. **组合输入期间拒绝**：IME 组字未上屏时选区与文档都不是稳定事实，规划与应用都直接拒绝
 *    （见 `CjkTypographyPlanResult` / `CjkTypographyApplyResult` 的 `composing`）。
 *
 * 规则刻意保守：只做**插入空格**与**半角→全角**两个方向，从不删除或改写标点以外字符，
 * 因此版本号（`v1.2.3`）、小数（`3.14`）、省略号（`...`）与文件扩展名（`a.md`）保持原样。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, ChangeSpec } from "@codemirror/state";
import type { SyntaxNodeRef, Tree } from "@lezer/common";
import type { MarkdownSyntaxKind, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { isMdxModeActive, markdownRangeIndexField } from "../markdown/range-index.ts";
import { fingerprintSource } from "../markdown/range-types.ts";

/** 一条待应用的排版编辑：`[from, to)` 的原文 `source` 被替换为 `insert`。 */
export interface CjkTypographyEdit {
  readonly from: number;
  readonly to: number;
  /** 被替换的原文；插入型编辑为空串。确认时用它校验「原文未被改动」。 */
  readonly source: string;
  readonly insert: string;
  readonly kind: CjkTypographyEditKind;
}

export type CjkTypographyEditKind = "han-latin-space" | "punctuation-width";

/** 源码范围（半开区间）。 */
export interface CjkTypographyRange {
  readonly from: number;
  readonly to: number;
}

/**
 * 一份可预览、可确认的排版计划。
 *
 * 计划自带**文档版本 + 原文指纹 + 原文**：宿主与渲染器两层都用它校验「预览是否已过期」，
 * 避免把按旧文本算出的偏移应用到新文档上。
 */
export interface CjkTypographyPlan {
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly documentLength: number;
  readonly documentFingerprint: string;
  /** 计算时所依据的选区源码范围。 */
  readonly target: CjkTypographyRange;
  /** 选区原文（预览 diff 的左侧）。 */
  readonly original: string;
  /** 选区应用编辑后的文本（预览 diff 的右侧）。 */
  readonly updated: string;
  readonly edits: readonly CjkTypographyEdit[];
  readonly spacingCount: number;
  readonly punctuationCount: number;
}

export type CjkTypographyPlanResult =
  | { readonly status: "planned"; readonly plan: CjkTypographyPlan }
  /** 没有非空选区：本功能只作用于明确选中的文本。 */
  | { readonly status: "no-selection" }
  /** 语法树尚未覆盖全文，受保护范围无法判定。 */
  | { readonly status: "coverage-incomplete" }
  /** 选区里没有需要调整的边界（已符合规则，或全部落在受保护范围内）。 */
  | { readonly status: "no-changes" }
  /** 编辑器已销毁/不可用（宿主据此提示「编辑器未就绪」）。 */
  | { readonly status: "unavailable" }
  /**
   * 输入法组字未结束：选区里可能只有未上屏的拼音草稿，此时出的计划不可信。
   *
   * 与 `undo()` / `getDocumentMetrics()` 同一条既有约定（`controller.ts` 的 `isComposing`）：
   * 组字期间不读状态、不改文档 —— 否则预览可能展示拼音草稿，dispatch 还会打断输入法。
   */
  | { readonly status: "composing" };

export type CjkTypographyApplyResult =
  | { readonly status: "applied"; readonly appliedCount: number }
  | { readonly status: "stale"; readonly reason: "document" | "selection" }
  | { readonly status: "destroyed" }
  | { readonly status: "rejected" }
  /** 组字进行中：此时 `dispatch` 会打断/打乱 IME 组合，一律不落地。 */
  | { readonly status: "composing" };

/**
 * 这些记录类型的整段源码都必须原样保留，不参与排版改写。
 *
 * 用 `kind`（而不是节点名）是因为它同时覆盖 CM6 语法树与 MDX/micromark 侧的记录：
 * frontmatter 由 `@md-editor/markdown-fidelity` 提供，MDX 由 micromark 解析，
 * 二者在语法树里没有对应节点。
 */
const PROTECTED_RECORD_KINDS: ReadonlySet<MarkdownSyntaxKind> = new Set<MarkdownSyntaxKind>([
  "frontmatter",
  "deferred-code",
  "inline-code",
  "deferred-html",
  "html",
  "inline-math",
  "block-math",
  "reference-definition",
  "raw-fallback",
]);

/**
 * 这些记录的**标记范围**（`[`、`]`、`(`、`)`、`<`、`>` 等）不允许改成全角。
 *
 * 链接/图片的 `)` 后面常紧跟汉字；若不保护标记，`(a.png)` 会被改成 `（a.png）` 而破坏语法。
 * 只保护标记、不保护整段记录：链接文本仍是正文，应当照常排版。
 */
const MARKER_PROTECTED_RECORD_KINDS: ReadonlySet<MarkdownSyntaxKind> = new Set<MarkdownSyntaxKind>([
  "link",
  "image",
  "autolink",
  "reference-link",
  "reference-image",
  "footnote",
]);

/**
 * 语法树里必须原样保留的节点：链接/图片目标与标题、引用标签、裸 URL（`URL` 节点）、
 * HTML 标签/注释/处理指令、转义与实体、代码正文与代码语言标记。
 *
 * 链接记录的 `fullRange` 覆盖整段 `[文本](目标)`，但**链接文本仍然是正文**，所以要按节点
 * 精确保护目标而不是整段链接。
 */
const PROTECTED_NODE_NAMES: ReadonlySet<string> = new Set<string>([
  "Autolink",
  "URL",
  "LinkTitle",
  "LinkLabel",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "Escape",
  "Entity",
  "CodeText",
  "CodeInfo",
]);

/** Han 字符（含扩展区与兼容区；含 `々`、`〇`）。 */
const HAN_CODEPOINTS: readonly (readonly [number, number])[] = Object.freeze([
  [0x3005, 0x3005],
  [0x3007, 0x3007],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0x20000, 0x2fa1f],
]);

/**
 * 常见半角标点 → 全角。只在**紧邻 Han 字符**时转换。
 *
 * 不含引号与破折号：中英文引号习惯差异大，自动改写风险高于收益（本版刻意不做）。
 */
const HALF_WIDTH_PUNCTUATION: ReadonlyMap<number, string> = new Map([
  [0x2c, "，"],
  [0x3b, "；"],
  [0x3a, "："],
  [0x21, "！"],
  [0x3f, "？"],
  [0x28, "（"],
  [0x29, "）"],
  [0x2e, "。"],
]);

/** 句点：`。` 之外的半角 `.` 只在这些语境之外的 Han 边界上转全角。 */
const FULL_STOP_CODEPOINT = 0x2e;

/**
 * Markdown 结构字符：紧邻它们的标点不参与全角化。
 *
 * 否则 `中文![图](url)` 的 `!` 会被改成 `！` 而破坏图片语法；`中文](url)` 的 `(` 同理。
 */
const MARKDOWN_STRUCTURE_CODEPOINTS: ReadonlySet<number> = new Set(
  "[ ] ( ) * _ ~ ` | \\ < > { } $ #".split(" ").map((character) => character.codePointAt(0) ?? -1),
);

function isHanCodePoint(codePoint: number): boolean {
  if (codePoint < 0) {
    return false;
  }
  for (const [start, end] of HAN_CODEPOINTS) {
    if (codePoint >= start && codePoint <= end) {
      return true;
    }
  }
  return false;
}

function isLatinAlphanumericCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x30 && codePoint <= 0x39) ||
    (codePoint >= 0x41 && codePoint <= 0x5a) ||
    (codePoint >= 0x61 && codePoint <= 0x7a)
  );
}

/** 读取 `index` 之前那个完整字符的码点（跨代理对时回到高位代理）。 */
function codePointEndingBefore(source: string, index: number): number {
  if (index <= 0) {
    return -1;
  }
  const low = source.charCodeAt(index - 1);
  if (index - 2 >= 0 && low >= 0xdc00 && low <= 0xdfff) {
    const high = source.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      return source.codePointAt(index - 2) ?? -1;
    }
  }
  return low;
}

function mergeSourceRanges(ranges: readonly SourceRange[]): readonly SourceRange[] {
  const sorted = ranges
    .filter((range) => range.to > range.from)
    .toSorted((left, right) => left.from - right.from || left.to - right.to);
  const merged: SourceRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      if (range.to > last.to) {
        merged[merged.length - 1] = { from: last.from, to: range.to };
      }
      continue;
    }
    merged.push({ from: range.from, to: range.to });
  }
  return merged;
}

/**
 * MDX 元素只保护**标签与属性**（开标签 + 闭标签），children 仍是正文。
 *
 * `<Callout title="中文">正文</Callout>` 的 `title` 属性不许改，但「正文」应当照常排版。
 * 自闭合/无 children 的元素整段保护。
 */
function pushMdxTagRanges(
  fullRange: SourceRange,
  contentRange: SourceRange | null,
  out: SourceRange[],
): void {
  const hasChildren =
    contentRange !== null &&
    contentRange.to > contentRange.from &&
    contentRange.from >= fullRange.from &&
    contentRange.to <= fullRange.to;
  if (!hasChildren) {
    out.push({ from: fullRange.from, to: fullRange.to });
    return;
  }
  out.push({ from: fullRange.from, to: contentRange.from });
  out.push({ from: contentRange.to, to: fullRange.to });
}

/**
 * MDX 表达式（`{…}`）的受保护范围。
 *
 * MDX 的流式与行内表达式不在任何现成的语法面里：`lang-markdown` 不认识 MDX，范围索引只
 * 产出 `mdx-jsx` 元素记录（带表达式属性/children 的元素还会整段降级丢弃）。而花括号里是
 * JavaScript 正身，补一个空格就会破坏代码（`{fmt("中文abc")}` → `{fmt("中文 abc")}`）。
 * 因此这里按源码扫描补齐这一段。
 *
 * 扫描刻意保守：支持嵌套花括号与字符串字面量（`"` / `'` / `` ` `` 内的花括号不是边界），
 * 未闭合的花括号不产生范围（那不是表达式，只是正文里的一个字符）。宁可多保护一段，
 * 也不改到代码。
 */
export function collectMdxExpressionRanges(source: string): readonly SourceRange[] {
  const ranges: SourceRange[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    if (source[cursor] !== "{") {
      cursor += 1;
      continue;
    }
    const end = findMdxExpressionEnd(source, cursor);
    if (end === -1) {
      cursor += 1;
      continue;
    }
    ranges.push({ from: cursor, to: end });
    cursor = end;
  }
  return ranges;
}

/** 从 `start` 处的 `{` 找到配对 `}` 之后的下标；找不到（未闭合）返回 -1。 */
function findMdxExpressionEnd(source: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index] ?? "";
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "{") {
      depth += 1;
      continue;
    }
    if (character === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/**
 * 裸 URL 的开头形态：带 scheme（`http` / `https` / `ftp`）或 `www.`。
 *
 * 与 `wysiwyg/input/bracket-escape.ts` 的裸 URL 切片同一约定：吃符直到空白或
 * `<`、`"`、`'`。不要求词边界（`xhttps://…` 也算 URL）：宁可多保护一段，
 * 也不能把空格插进链接。
 */
const BARE_URL_PATTERN = /(?:(?:https?|ftp):\/\/|www\.)[^\s<>"']+/gi;

/**
 * 裸 URL 的受保护范围（源码扫描兜底）。
 *
 * 为什么不能只靠语法树：`@codemirror/lang-markdown` 的 GFM 自动链接只认 **ASCII 主机名**。
 * `见https://例子.com/x中文abc结束` 在语法树里只有 `Paragraph`、没有 `URL` 节点，
 * 整段链接于是落进正文规则，被插上空格（`https://例子.com/x 中文 abc 结束`）—— 链接直接废了。
 * 这与 `collectMdxExpressionRanges` 同一取径：语法面不提供的范围，按源码补齐。
 *
 * 边界刻意与 GFM 自动链接同形：一路吃到行尾（所以 `见https://e.com/b,结束`
 * 的 `,结束` 也在 ASCII 主机对应的 `URL` 节点内）。因此补扫**不会缩小**既有保护，
 * 只是把非 ASCII 主机补上。
 */
export function collectBareUrlRanges(source: string): readonly SourceRange[] {
  const ranges: SourceRange[] = [];
  for (const match of source.matchAll(BARE_URL_PATTERN)) {
    const from = match.index;
    if (from === undefined) {
      continue;
    }
    ranges.push({ from, to: from + match[0].length });
  }
  return ranges;
}

/**
 * 把补扫到的裸 URL 加进 `out`，但**只补语法层没认出来的那些**。
 *
 * 语法树已经认得的 URL（`URL` 节点 / 链接目标）边界比源码扫描更准，例如链接目的地遇 `)`
 * 而止：`见[说明](https://例子.com/a中文)与后面abc` 里 `)` 之后的正文仍是正文，
 * 不能因为扫描段“顺路”把它包进去。所以：扫描段起点已被既有保护覆盖时直接跳过（语法层说了算）；
 * 否则（非 ASCII 主机名等语法树没认出的情况）整段补上。
 */
function pushBareUrlRanges(
  source: string,
  existing: readonly SourceRange[],
  out: SourceRange[],
): void {
  for (const range of collectBareUrlRanges(source)) {
    if (findEnclosingRange(existing, range.from) === null) {
      out.push(range);
    }
  }
}

/** 在已排序、已合并的范围表里找出覆盖 `position` 的那一段（没有则 null）。 */
function findEnclosingRange(sorted: readonly SourceRange[], position: number): SourceRange | null {
  let low = 0;
  let high = sorted.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = sorted[middle]!;
    if (position < range.from) {
      high = middle - 1;
      continue;
    }
    if (position >= range.to) {
      low = middle + 1;
      continue;
    }
    return range;
  }
  return null;
}

/**
 * 收集全文的受保护源码范围（已排序、已合并）。
 *
 * 三个来源缺一不可：
 * - 范围索引记录：frontmatter（语法树里根本没有 YAML 节点）、MDX 元素、代码块与行内代码；
 * - 语法树节点：链接目标/标题、裸 URL、HTML 标签与注释、转义与实体；
 * - 源码扫描：MDX 的 `{…}` 表达式（仅 MDX 文档，见 `collectMdxExpressionRanges`）与
 *   语法树认不出的裸 URL（见 `collectBareUrlRanges`）。
 *
 * 普通 Markdown 里的花括号只是正文，不参与保护。
 */
export function collectCjkTypographyProtectedRanges(
  state: EditorState,
  tree?: Tree,
): readonly SourceRange[] {
  const source = state.doc.toString();
  const ranges: SourceRange[] = [];
  const index = state.field(markdownRangeIndexField, false);
  if (index) {
    for (const record of index.records) {
      if (record.kind === "mdx-jsx") {
        pushMdxTagRanges(record.fullRange, record.contentRange, ranges);
        continue;
      }
      if (PROTECTED_RECORD_KINDS.has(record.kind)) {
        ranges.push(record.fullRange);
        continue;
      }
      if (MARKER_PROTECTED_RECORD_KINDS.has(record.kind)) {
        ranges.push(...record.markerRanges);
      }
    }
  }

  const syntax = tree ?? ensureSyntaxTree(state, source.length, 1_000) ?? syntaxTree(state);
  syntax.iterate({
    enter(node: SyntaxNodeRef) {
      if (PROTECTED_NODE_NAMES.has(node.name)) {
        ranges.push({ from: node.from, to: node.to });
      }
    },
  });

  if (isMdxModeActive(state, index)) {
    ranges.push(...collectMdxExpressionRanges(source));
  }

  // 裸 URL 补扫：语法树只认 ASCII 主机名（见 `collectBareUrlRanges`）。
  pushBareUrlRanges(source, mergeSourceRanges(ranges), ranges);

  return mergeSourceRanges(ranges);
}

/** 把受保护范围压进选区的位图，避免每个字符都做区间查找。 */
function buildProtectedMask(
  protectedRanges: readonly SourceRange[],
  from: number,
  to: number,
): Uint8Array {
  const mask = new Uint8Array(Math.max(0, to - from));
  for (const range of protectedRanges) {
    const start = Math.max(range.from, from);
    const end = Math.min(range.to, to);
    for (let index = start; index < end; index += 1) {
      mask[index - from] = 1;
    }
  }
  return mask;
}

/**
 * 单个选区内的机械排版规则。纯函数：不读编辑器、不改文档。
 *
 * 规则一（Han ↔ 拉丁）：Han 与 ASCII 字母/数字**直接相邻**时插入一个空格；
 * 两侧必须都在 `target` 内（只往选区内部加字符）。
 *
 * 规则二（半角 → 全角标点）：常见半角标点在紧邻 Han 且不紧邻 Markdown 结构字符时转全角。
 * `.` 额外要求两侧都不是 ASCII 字母数字、也不是另一个 `.`，因此 `v1.2.3`、`3.14`、
 * `a.md`、`...` 全部保持原样。
 */
export function collectCjkTypographyEdits(
  source: string,
  target: CjkTypographyRange,
  protectedRanges: readonly SourceRange[],
): readonly CjkTypographyEdit[] {
  const from = Math.max(0, Math.min(target.from, source.length));
  const to = Math.max(from, Math.min(target.to, source.length));
  if (to <= from) {
    return [];
  }
  const protectedMask = buildProtectedMask(protectedRanges, from, to);
  const isProtected = (position: number): boolean =>
    position >= from && position < to && protectedMask[position - from] === 1;

  const edits: CjkTypographyEdit[] = [];

  // 规则一：字符边界处的 Han ↔ 拉丁间距（两侧都必须落在选区内）。
  for (let boundary = from + 1; boundary < to; boundary += 1) {
    if (isProtected(boundary - 1) || isProtected(boundary)) {
      continue;
    }
    const before = codePointEndingBefore(source, boundary);
    const after = source.codePointAt(boundary) ?? -1;
    const spaced =
      (isHanCodePoint(before) && isLatinAlphanumericCodePoint(after)) ||
      (isLatinAlphanumericCodePoint(before) && isHanCodePoint(after));
    if (spaced) {
      edits.push({
        from: boundary,
        to: boundary,
        source: "",
        insert: " ",
        kind: "han-latin-space",
      });
    }
  }

  // 规则二：半角标点在全角化语境下转全角（标点本身必须在选区内）。
  let cursor = from;
  while (cursor < to) {
    const codePoint = source.codePointAt(cursor) ?? -1;
    const width = codePoint > 0xffff ? 2 : 1;
    const fullWidth = HALF_WIDTH_PUNCTUATION.get(codePoint);
    if (fullWidth === undefined || cursor + width > to || isProtected(cursor)) {
      cursor += width;
      continue;
    }
    const before = codePointEndingBefore(source, cursor);
    const after = source.codePointAt(cursor + width) ?? -1;
    const blockedByMarkdown =
      MARKDOWN_STRUCTURE_CODEPOINTS.has(before) || MARKDOWN_STRUCTURE_CODEPOINTS.has(after);
    const inChineseContext = isHanCodePoint(before) || isHanCodePoint(after);
    const fullStopBlocked =
      codePoint === FULL_STOP_CODEPOINT &&
      (isLatinAlphanumericCodePoint(before) ||
        isLatinAlphanumericCodePoint(after) ||
        before === FULL_STOP_CODEPOINT ||
        after === FULL_STOP_CODEPOINT);
    if (blockedByMarkdown || !inChineseContext || fullStopBlocked) {
      cursor += width;
      continue;
    }
    edits.push({
      from: cursor,
      to: cursor + width,
      source: source.slice(cursor, cursor + width),
      insert: fullWidth,
      kind: "punctuation-width",
    });
    cursor += width;
  }

  return edits.toSorted((left, right) => left.from - right.from || left.to - right.to);
}

/** 按编辑清单重建 `target` 范围内的文本（预览右侧）。 */
function applyEditsToRange(
  source: string,
  target: CjkTypographyRange,
  edits: readonly CjkTypographyEdit[],
): string {
  let cursor = target.from;
  let updated = "";
  for (const edit of edits) {
    updated += source.slice(cursor, edit.from);
    updated += edit.insert;
    cursor = edit.to;
  }
  return updated + source.slice(cursor, target.to);
}

function clampRange(target: CjkTypographyRange, length: number): CjkTypographyRange {
  const from = Math.max(0, Math.min(target.from, length));
  const to = Math.max(from, Math.min(target.to, length));
  return { from, to };
}

/**
 * 生成排版计划。
 *
 * `documentGeneration` / `contentRevision` 由调用方（渲染器）提供：计划里要带上它们，
 * 确认时才可能发现「预览期间文档变了」。
 */
export function buildCjkTypographyPlan(input: {
  readonly state: EditorState;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly target: CjkTypographyRange;
}): CjkTypographyPlanResult {
  const source = input.state.doc.toString();
  const target = clampRange(input.target, source.length);
  if (target.to <= target.from) {
    return { status: "no-selection" };
  }

  const index = input.state.field(markdownRangeIndexField, false);
  if (!index || !index.coverage.complete) {
    return { status: "coverage-incomplete" };
  }
  const tree = ensureSyntaxTree(input.state, source.length, 1_000) ?? syntaxTree(input.state);
  if (tree.length < source.length) {
    return { status: "coverage-incomplete" };
  }

  const edits = collectCjkTypographyEdits(
    source,
    target,
    collectCjkTypographyProtectedRanges(input.state, tree),
  );
  if (edits.length === 0) {
    return { status: "no-changes" };
  }

  return {
    status: "planned",
    plan: Object.freeze({
      documentGeneration: input.documentGeneration,
      contentRevision: input.contentRevision,
      documentLength: source.length,
      documentFingerprint: fingerprintSource(source),
      target,
      original: source.slice(target.from, target.to),
      updated: applyEditsToRange(source, target, edits),
      edits: Object.freeze(edits),
      spacingCount: edits.filter((edit) => edit.kind === "han-latin-space").length,
      punctuationCount: edits.filter((edit) => edit.kind === "punctuation-width").length,
    }),
  };
}

export type CjkTypographyPlanCheck = "fresh" | "document-changed" | "selection-changed";

export interface CjkTypographyPlanInspection {
  readonly check: CjkTypographyPlanCheck;
  /** 仅在 `fresh` 时给出：可直接交给 `view.dispatch({ changes })` 的变更集。 */
  readonly changes?: readonly ChangeSpec[];
}

/**
 * 确认前的过期校验（渲染器侧）。
 *
 * 四道闸：文档版本（generation + contentRevision）、全文长度与指纹、选区范围、以及**每条编辑
 * 覆盖的原文**。任一不符即 `stale` —— 绝不把旧偏移应用到新文本上。
 */
export function inspectCjkTypographyPlan(
  state: EditorState,
  versions: {
    readonly documentGeneration: number;
    readonly contentRevision: number;
    readonly selection: CjkTypographyRange;
  },
  plan: CjkTypographyPlan,
): CjkTypographyPlanInspection {
  if (
    versions.documentGeneration !== plan.documentGeneration ||
    versions.contentRevision !== plan.contentRevision ||
    state.doc.length !== plan.documentLength ||
    fingerprintSource(state.doc.toString()) !== plan.documentFingerprint
  ) {
    return { check: "document-changed" };
  }
  if (
    versions.selection.from !== plan.target.from ||
    versions.selection.to !== plan.target.to ||
    state.doc.sliceString(plan.target.from, plan.target.to) !== plan.original
  ) {
    return { check: "selection-changed" };
  }
  for (const edit of plan.edits) {
    if (state.doc.sliceString(edit.from, edit.to) !== edit.source) {
      return { check: "document-changed" };
    }
  }
  return {
    check: "fresh",
    changes: plan.edits.map((edit) => ({
      from: edit.from,
      to: edit.to,
      insert: edit.insert,
    })),
  };
}
