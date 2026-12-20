/**
 * @file hard-break-deletion-range.ts
 * @description 换行与相邻语法的合并删除范围：Backspace/Delete 一次跨过整个换行单元。
 *
 * 只回答一个问题——「这次删除应当覆盖哪段源码」，不自己 dispatch、不碰选区、
 * 不判断保护语义之外的文档结构。两类形状需要整段删除，否则原文会被破坏：
 * - 跨行合法换行标签（含其中的容器续行前缀）；
 * - 行内格式边界处的软换行 / 行尾标签与相邻开闭标记。
 *
 * 所有判据都来自真实 Markdown 范围索引与 shared 标签判定，不靠字符白名单猜文本。
 */

import type { EditorState } from "@codemirror/state";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { guardSpaceBefore } from "../../markdown/line-break-guard.ts";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import { isOnlyInlineSyntax } from "../../markdown/line-break-inline-coverage.ts";
import { INLINE_FORMAT_KINDS } from "../../markdown/line-break-inline-format.ts";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";

/** 删除范围（`insert` 恒为空串，保持调用方语义单一）。 */
type DeletionRange = {
  readonly from: number;
  readonly to: number;
  /** 替换文本；通常为空串，只有需要保留中间语法时才非空。 */
  readonly insert: string;
};

/**
 * 行内格式边界处的换行合并删除范围。
 *
 * 两类形状需要把「换行 + 紧邻的行内开/闭标记」当作一个可撤事务一起删掉，
 * 否则会只剩 `甲乙**`（标记被误删）或只删掉一半：
 * - 软换行后紧跟行首标签：`甲\n**<br>乙**` → `甲**乙**`；
 * - 标签后紧跟闭合标记：`**甲<br>**\n乙` → `**甲**乙`（物理换行与标记一起消失）。
 *
 * 只使用语法树已确认的行内记录边界，不把格式标记当普通字符吞：
 * 中间的真实内容与其它语法全部保留。
 */
export function inlineBoundaryDeletionRange(
  state: EditorState,
  head: number,
): DeletionRange | null {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  const doc = state.doc;
  for (const record of index.records) {
    if (record.nodeName !== "HTMLTag" || record.parserCoverage !== "complete") {
      continue;
    }
    const from = record.fullRange.from;
    const to = record.fullRange.to;
    if (doc.lineAt(from).number !== doc.lineAt(Math.max(from, to - 1)).number) {
      continue;
    }
    if (!isLineBreakHtmlTag(doc.sliceString(from, to))) {
      continue;
    }
    // 行首标签：软换行 + 行首标签 → 删到上一行行尾。
    // 「行首」包含「行首只有开标记」的情形（`甲\n**<br>乙**` 里 `<br>` 前只有 `**`）。
    const line = doc.lineAt(from);
    // 行首判定：剥掉容器续行前缀后，标签之前只剩行内语法（开标记）。
    const linePrefix = continuationPrefixAt(state, line.from);
    const contentStart = line.from + linePrefix.length;
    const atLineStart = contentStart <= from && isOnlyInlineSyntax(index, doc, contentStart, from);
    // 标签被外层行内格式/链接包裹，且该包裹**从上一行开始**（`甲\n**<br>乙**`）：
    // 把上一行的物理换行与标签一起删掉，保留开闭标记。
    if (enclosesTag(index, from, to)) {
      const wrapper = enclosingInlineRange(index, from, to);
      // 只有标签前后都是纯语法（开标记 / 闭合标记 / 目的地 / 允许忽略的空白）时才允许
      // 跨行合并；中间夹着正文时必须只删该次换行自身，邻行 LF 与正文一字不碰
      // （`**甲<br>乙**` 里 `乙` 是正文）。
      const syntaxOnly =
        hasOnlySyntaxBeforeTag(state, index, from) &&
        hasOnlySyntaxAfterTag(index, doc, to, line.to);
      if (syntaxOnly && wrapper && doc.lineAt(wrapper.from).number <= line.number) {
        // 只删「上一行的物理换行 + 标签」，保留标签前的开标记：
        // `甲\n**<br>乙**` → `甲**乙**`。用「上一行行尾 → 标签末尾，替换成开标记原文」
        // 表达，而不是把开标记一起删掉。
        const opening = doc.sliceString(wrapper.from, from);
        const previousLine = doc.lineAt(Math.max(0, line.from - 1));
        // Backspace：光标在标签之后（含下一行续行前缀之后）；Delete：光标在标签之前。
        // 两侧都用整段范围比较，避免容器续行前缀把光标推到行尾之外。
        const nextLine = line.to < doc.length ? doc.lineAt(line.to + 1) : null;
        const afterLimit = nextLine
          ? nextLine.from + continuationPrefixAt(state, nextLine.from).length
          : line.to;
        const atBoundary =
          head >= from ? head <= Math.max(line.to, afterLimit) : head >= previousLine.to;
        if (atBoundary && previousLine.to < from) {
          const range = { from: previousLine.to, to, insert: opening };
          if (isSingleEditableRange(state, { from: previousLine.to, to })) {
            return range;
          }
        }
      }
    }
    if (atLineStart && line.from > 0) {
      // 软换行 + 行首标签：只在标签被外层行内格式/链接包裹时才合并
      // （`甲\n**<br>乙**`），否则是普通软换行 + 独立标签，保持原行为。
      // 只删「物理换行 + 标签」，标签前后的格式标记原样保留：
      // `甲\n**<br>乙**` → `甲**乙**`。
      if (!enclosesTag(index, from, to)) {
        continue;
      }
      const previousLine = doc.lineAt(line.from - 1);
      // Backspace：光标贴在标签之后到行尾之间。
      // Delete：光标在上一行行尾（即软换行之前），删掉软换行与标签。
      const atLabelHead =
        head >= from ? head <= line.to : head >= previousLine.to && head <= previousLine.to + 1;
      if (!atLabelHead) {
        continue;
      }
      // 保留标签前的开标记：用「上一行行尾 → 标签末尾，替换成开标记原文」表达。
      const wrapper = enclosingInlineRange(index, from, to);
      const opening = wrapper ? doc.sliceString(wrapper.from, from) : "";
      const range = { from: previousLine.to, to, insert: opening };
      if (isSingleEditableRange(state, { from: previousLine.to, to })) {
        return range;
      }
      continue;
    }
    // 标签后只剩外层行内记录的闭合部分（`**甲<br>**` 的 `**`）才算行尾；
    // 后面还有真实正文时保持原行为。
    if (!enclosesTag(index, from, to)) {
      continue;
    }
    if (doc.sliceString(to, line.to).trim().length === 0) {
      continue;
    }
    // 标签与闭合标记之间不得有真实正文。
    if (!hasOnlySyntaxAfterTag(index, doc, to, line.to)) {
      continue;
    }
    if (!isOnlyEnclosingTail(index, doc, to, line.to, from)) {
      continue;
    }
    if (line.to >= doc.length) {
      // 文末行：只有标签 + 闭合标记，没有下一行可并入，交给默认删除。
      continue;
    }
    // 删除「标签 + 该物理换行」，但把中间的闭合标记原样保留：
    // `**甲<br>**\n乙` → `**甲**乙`。闭合标记位于 `to..line.to`，不能一并删掉。
    // 标签后是闭合标记；其后的行尾空白最多一个 ASCII 空格（`**甲<br>** \n乙`）。
    // 单个空格不构成额外硬换行，可随本次合并一并忽略；两个以上空格是另一条
    // 合法硬换行（`**甲<br>**  \n乙`），必须保留两行距离。
    const tailText = doc.sliceString(to, line.to);
    if (/ {2,}$/u.test(tailText)) {
      continue;
    }

    const closing = tailText.replace(/ ?$/u, "");
    if (closing.length === 0) {
      continue;
    }
    // 下一行的容器续行前缀（如 `> ` / 列表缩进）随本次合并一起吞掉，
    // 否则会残留 `> **甲**> 乙` 这种双前缀。保留本行自己的前缀即可。
    const nextLine = doc.lineAt(line.to + 1);
    // 只吞掉下一行的**容器续行前缀**，绝不进入下一行的正文。
    const prefixLength = continuationPrefixAt(state, nextLine.from).length;
    const rangeEnd = nextLine.from + Math.min(prefixLength, nextLine.length);
    // Backspace 落在下一行内容起点（含容器续行前缀之后），Delete 落在标签前。
    // 只删到「下一行内容起点」：下一行的正文一个字都不碰。
    const atRangeHead = (head >= line.to + 1 && head <= rangeEnd) || head === from;
    if (atRangeHead && isSingleEditableRange(state, { from, to: rangeEnd })) {
      return { from, to: rangeEnd, insert: closing };
    }
  }
  return null;
}

/** 范围是否只被普通行内记录覆盖（不碰代码/表格/frontmatter 等受保护内容）。 */
function isSingleEditableRange(
  state: EditorState,
  range: { readonly from: number; readonly to: number },
): boolean {
  return isEditableRange(state, range.from, range.to);
}

/**
 * 光标两侧跨行合法换行标签的合并删除范围。
 *
 * 跨行标签（`> 甲<br\n> title='A'>乙`）在语法树里是单个 HTMLTag，原文含真实引用续行前缀。
 * 光标在标签后的正文前按 Backspace、或在标签前按 Delete 时，应当一次删掉整个标签（含
 * 其中的结构前缀），得到 `> 甲乙`；一次撤销完整恢复标签与第二行的引用前缀。
 *
 * 只认“标签自身跨物理行”的合法标签；单行标签、代码、转义与伪标签不在此列。
 */
export function multilineTagDeletionRange(
  state: EditorState,
  head: number,
  direction: "backward" | "forward",
): DeletionRange | null {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  const doc = state.doc;
  for (const record of index.records) {
    if (record.nodeName !== "HTMLTag" || record.parserCoverage !== "complete") {
      continue;
    }
    const from = record.fullRange.from;
    const to = record.fullRange.to;
    if (doc.lineAt(from).number === doc.lineAt(Math.max(from, to - 1)).number) {
      continue;
    }
    const raw = doc.sliceString(from, to);
    if (!/[\r\n]/u.test(raw)) {
      continue;
    }
    // 防转义保护空格属于标记：删除时一并覆盖，否则会残留一个空格。
    const guardFrom = guardSpaceBefore(doc.toString(), from)?.from ?? from;
    if (direction === "backward" ? to !== head : guardFrom !== head) {
      continue;
    }
    return { from: guardFrom, to, insert: "" };
  }
  return null;
}

/**
 * `from..to` 是否只由外层行内记录（格式/链接）的闭合部分构成。
 *
 * `**甲<br>**` 里 `<br>` 之后只剩粗体的闭合 `**`；`[甲<br>](./x)` 里只剩 `](./x)`。
 * 只认记录范围本身，不猜字符：后面若还有真实正文（如 `甲<br>乙`）返回 false。
 */
function isOnlyEnclosingTail(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  tagTo: number,
  lineTo: number,
  tagFrom: number,
): boolean {
  if (tagTo >= lineTo) {
    return true;
  }
  // `from..to` 必须落在外层行内记录之内（闭合部分本身），记录结束不得越过行尾；
  // 记录后允许最多一个 ASCII 空格（`**甲<br>** \n乙` 里那个空格不构成硬换行）。
  const line = doc.lineAt(tagTo);
  const tail = doc.sliceString(tagTo, line.to);
  if (/ {2,}$/u.test(tail)) {
    return false;
  }
  return index.overlapping(tagFrom, tagTo).some((record) => {
    if (!INLINE_FORMAT_KINDS.has(record.kind)) {
      return false;
    }
    return (
      record.fullRange.from <= tagFrom &&
      record.fullRange.to >= tagTo &&
      record.fullRange.to <= line.to
    );
  });
}

/**
 * 标签之前（同一行内、开标记之后）是否只有语法。
 *
 * `**甲<br>乙**` 里 `<br>` 前是正文 `甲`（位于开标记与标签之间），返回 false——
 * 这种形状不能跨行合并，只能删该次换行自身。
 */
function hasOnlySyntaxBeforeTag(
  state: EditorState,
  index: MarkdownRangeIndex,
  tagFrom: number,
): boolean {
  const doc = state.doc;
  const line = doc.lineAt(tagFrom);
  const prefix = continuationPrefixAt(state, line.from);
  const start = line.from + prefix.length;
  if (start >= tagFrom) {
    return true;
  }
  // 开标记与标签之间必须没有正文。`**甲<br>**` 里 `甲` 是正文，返回 false；
  // `**<br>乙**` 里开标记紧贴标签，返回 true。
  return isOnlyInlineSyntax(index, doc, start, tagFrom);
}

/** 标签之后到行尾是否只有语法（闭合标记、链接地址、允许忽略的空白）。 */
function hasOnlySyntaxAfterTag(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  tagTo: number,
  lineTo: number,
): boolean {
  const after = doc.sliceString(tagTo, lineTo);
  if (after.trim().length === 0) {
    return true;
  }
  return isOnlyInlineSyntax(index, doc, tagTo, lineTo);
}

/**
 * 包裹标签的外层行内记录范围（取最外层）。
 *
 * 取最外层是因为 `[**乙**](./xy)` 里最内层是粗体，只保留它会丢掉链接的 `[` 与目的地。
 */
function enclosingInlineRange(
  index: MarkdownRangeIndex,
  from: number,
  to: number,
): { readonly from: number; readonly to: number } | null {
  const wrapper = index
    .overlapping(from, to)
    .filter(
      (record) =>
        INLINE_FORMAT_KINDS.has(record.kind) &&
        record.contentRange !== null &&
        record.fullRange.from <= from &&
        record.fullRange.to >= to,
    )
    .toSorted((left, right) => left.fullRange.from - right.fullRange.from)[0];
  return wrapper ? { from: wrapper.fullRange.from, to: wrapper.fullRange.to } : null;
}

/**
 * 标签是否被某个行内格式/链接记录包裹。
 *
 * 用标签整体范围判断（而非单点），因为标签末尾常恰好等于内容区边界
 * （`**甲<br>**` 的 `<br>` 结束于内容区末尾）。
 */
function enclosesTag(index: MarkdownRangeIndex, from: number, to: number): boolean {
  return index.overlapping(from, to).some((record) => {
    if (!INLINE_FORMAT_KINDS.has(record.kind) || record.contentRange === null) {
      return false;
    }
    return record.fullRange.from <= from && record.fullRange.to >= to;
  });
}

/**
 * 范围是否落在可自由编辑的正文内：排除表格、围栏代码、行内代码、frontmatter、
 * HTML 块与 MDX。与 `hard-break-commands` 的上下文判定保持同一份 kind 清单。
 */
function isEditableRange(state: EditorState, from: number, to: number): boolean {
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
