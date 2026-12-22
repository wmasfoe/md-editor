import type { Marked, Token } from "marked";
import { closesFence, findTopLevelBoundaryLines, openFence } from "./container-boundary.ts";
import { parseContainerLine } from "./container-line.ts";
import {
  lexWithTokenSpans,
  type ContinuationLineOrigin,
  type TokenLocation,
} from "./continuation-span.ts";

/**
 * 容器内硬换行续行的等价视图（供 marked 块级词法使用）。
 *
 * marked 在列表/引用容器里会误拆「行尾真实硬换行 + 合法续行」：
 * 惰性续行被 html/paragraph 边界截断、引用+列表时会漏掉硬换行或插入多余空行。
 * 这里只在原文按行的基础上，给紧跟在真实行尾硬换行之后的**合法段落续行**
 * 补齐缺失的显式容器前缀（引用 `>` 与列表内容缩进），正文与行数不变。
 *
 * 边界：
 * - 只处理位于容器内（行内有 `>` 或列表标记）、行尾为真实 CommonMark 硬换行
 *   （奇数个反斜杠或 2 个以上空格）的行；
 * - 下一行必须是合法段落续行（非空行、非标题/围栏/分隔线/列表/引用/HTML 块起始、
 *   非独立标签行）；否则原样保留；
 * - 围栏代码块与 HTML 块内部不处理；
 * - 改写只插入前缀字符，`source` 之外用 `restoreRaw` 把 marked 产出的容器 raw
 *   还原为原始源片段。
 */
export interface ContinuationView {
  /** 供 marked 词法使用的等价视图；无需改写时与原文逐字相同 */
  readonly source: string;
  /**
   * 用带源位置追踪的 marked lexer 词法化等价视图。
   * 记录每个容器 token 的 raw/text 对应到视图/原文的源行区间，避免按文本回填。
   */
  lex(marked: Marked): Token[];
  /** 带源行映射重新词法化已有 token raw 的行区间（容器泄漏拆分修复） */
  lexRawLines(
    marked: Marked,
    token: Token,
    rawLines: readonly string[],
    start: number,
    end: number,
  ): Token[];
  /** 在已有 token raw 的指定行前插入空行并重新词法化（嵌套容器泄漏修复） */
  lexRawWithInsertedLine(marked: Marked, token: Token, source: string, insertLine: number): Token[];
  /** 把 marked 的容器 raw（list / list_item / blockquote）还原为原始源片段 */
  restoreRaw(raw: string, token: Token, field?: "raw" | "text"): string;
}

interface LineRecord {
  readonly viewLine: string;
  readonly origLine: string;
  /** 插入点在原行中的偏移 */
  readonly at: number;
  readonly inserted: string;
}

interface ViewLineMeta {
  readonly kind: "source" | "boundary";
  readonly text: string;
  readonly origLine: string;
  readonly record?: LineRecord;
}

const BLOCK_HTML =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?: +|\n|\/?>)|<(?:script|pre|style|textarea|!--)/i;
/** 省略前缀续行到显式恢复前缀之间的有界扫描行数（防止长段扫描） */
const MAX_LAZY_RESUME_LINES = 64;

/** 行尾是真实 CommonMark 硬换行：奇数个反斜杠，或两个及以上 ASCII 空格 */
function hasHardBreakAtEnd(content: string): boolean {
  let backslashes = 0;
  for (let i = content.length - 1; i >= 0 && content[i] === "\\"; i -= 1) backslashes += 1;
  return backslashes % 2 === 1 || / {2,}$/.test(content);
}

/** 该行能否作为上一段落的惰性续行（会中断段落的块起始一律不行） */
function isLegalContinuation(rest: string): boolean {
  const trimmed = rest.replace(/^[ \t]+/, "");
  if (!trimmed) return false;
  if (/^#{1,6}(?:[ \t]|$)/.test(trimmed)) return false;
  if (openFence(trimmed)) return false;
  if (/^(?:\*[ \t]*){3,}$|^(?:-[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(trimmed)) return false;
  if (trimmed.startsWith(">")) return false;
  if (/^(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(trimmed)) return false;
  if (BLOCK_HTML.test(trimmed)) return false;
  if (/^<[A-Za-z][^>]*>\s*$/.test(trimmed)) return false;
  if (/^=+[ \t]*$/.test(trimmed)) return false;
  return true;
}

/** 识别 HTML 块起始（返回类型 1–7，用于跳过块内行）；简化自 CommonMark 6.6 */
function htmlBlockKind(content: string): number | null {
  if (/^ {0,3}<(?:script|pre|style|textarea)(?:\s|>|$)/i.test(content)) return 1;
  if (/^ {0,3}<!--/.test(content)) return 2;
  if (/^ {0,3}<\?/.test(content)) return 3;
  if (/^ {0,3}<![A-Z]/.test(content)) return 4;
  if (/^ {0,3}<!\[CDATA\[/.test(content)) return 5;
  if (BLOCK_HTML.test(content.replace(/^[ \t]+/, ""))) return 6;
  if (
    /^<[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?\/?>\s*$|^<\/[A-Za-z][A-Za-z0-9-]*\s*>\s*$/.test(
      content.trim(),
    )
  ) {
    return 7;
  }
  return null;
}

function closesHtmlBlock(kind: number, content: string): boolean {
  switch (kind) {
    case 1:
      return /<\/(?:script|pre|style|textarea)>/i.test(content);
    case 2:
      return content.includes("-->");
    case 3:
      return content.includes("?>");
    case 4:
      return content.includes(">");
    case 5:
      return content.includes("]]>");
    default:
      return false;
  }
}

/** 按物理换行拆分原文，保留每行原始行尾（支持 LF / CRLF / CR，与 marked 归一化一致） */
function splitPhysicalLines(markdown: string): { lines: string[]; eols: string[] } {
  const lines: string[] = [];
  const eols: string[] = [];
  let start = 0;
  for (let index = 0; index < markdown.length; index += 1) {
    const char = markdown[index];
    if (char === "\n") {
      lines.push(markdown.slice(start, index));
      eols.push("\n");
      start = index + 1;
      continue;
    }
    if (char === "\r") {
      const crlf = markdown[index + 1] === "\n";
      lines.push(markdown.slice(start, index));
      eols.push(crlf ? "\r\n" : "\r");
      index += crlf ? 1 : 0;
      start = index + 1;
    }
  }
  lines.push(markdown.slice(start));
  eols.push("");
  return { lines, eols };
}

export function buildContinuationView(markdown: string): ContinuationView {
  const { lines: originalLines, eols } = splitPhysicalLines(markdown);
  const lines = originalLines.slice();
  const out = lines.slice();
  const records = new Map<number, LineRecord>();

  let fence: { char: string; length: number } | null = null;
  let htmlKind: number | null = null;
  let inMath = false;
  let pendingPrefix: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] as string;
    let parsed = parseContainerLine(line);
    let contentTrim = parsed.content.replace(/^[ \t]+/, "");

    if (fence) {
      if (closesFence(contentTrim, fence)) fence = null;
      pendingPrefix = null;
      continue;
    }
    if (htmlKind !== null) {
      if (contentTrim === "" || closesHtmlBlock(htmlKind, contentTrim)) htmlKind = null;
      pendingPrefix = null;
      continue;
    }
    const isMathBoundary = /^\$\$\s*$/.test(contentTrim);
    const insideMath = inMath || isMathBoundary;
    if (isMathBoundary) inMath = !inMath;

    if (pendingPrefix !== null) {
      const prefix = pendingPrefix;
      pendingPrefix = null;
      let common = 0;
      while (common < line.length && common < prefix.length && line[common] === prefix[common]) {
        common += 1;
      }
      if (common < prefix.length && isLegalContinuation(line.slice(common))) {
        const inserted = prefix.slice(common);
        const origLine = line;
        line = line.slice(0, common) + inserted + line.slice(common);
        out[index] = line;
        records.set(index, { viewLine: line, origLine, at: common, inserted });
        parsed = parseContainerLine(line);
        contentTrim = parsed.content.replace(/^[ \t]+/, "");
      }
    }

    // 引用 + 列表项内一段普通正文续行省略了前缀，随后又显式恢复到同一允许前缀：
    // 有界扫描这段省略行，仅在其间全部是合法普通正文续写时补齐前缀，使后续显式
    // 续行仍留在同一列表项；不满足（空行/块起始/Setext/纯引用等）则原样不动。
    if (
      !insideMath &&
      !parsed.indentedCode &&
      parsed.hasQuote &&
      parsed.hasList &&
      isLegalContinuation(parsed.content)
    ) {
      const resumePrefix = parsed.prefix;
      const limit = Math.min(lines.length, index + 1 + MAX_LAZY_RESUME_LINES);
      let resumeAt = -1;
      for (let cursor = index + 1; cursor < limit; cursor += 1) {
        const candidate = lines[cursor] as string;
        const candidateParsed = parseContainerLine(candidate);
        if (candidateParsed.indentedCode) break;
        if (
          candidate !== "" &&
          !/^[ \t]/.test(candidate) &&
          !candidateParsed.hasMarker &&
          isLegalContinuation(candidate)
        ) {
          continue;
        }
        if (
          candidateParsed.hasQuote &&
          !candidateParsed.hasList &&
          candidateParsed.prefix === resumePrefix &&
          isLegalContinuation(candidateParsed.content)
        ) {
          resumeAt = cursor;
        }
        break;
      }
      if (resumeAt > index + 1) {
        for (let cursor = index + 1; cursor < resumeAt; cursor += 1) {
          const origLine = lines[cursor] as string;
          const viewLine = resumePrefix + origLine;
          lines[cursor] = viewLine;
          out[cursor] = viewLine;
          records.set(cursor, { viewLine, origLine, at: 0, inserted: resumePrefix });
        }
      }
    }

    const openedFence = parsed.indentedCode ? null : openFence(contentTrim);
    if (openedFence) {
      fence = openedFence;
      continue;
    }
    const blockKind = htmlBlockKind(parsed.content);
    if (blockKind !== null) {
      htmlKind = blockKind;
      continue;
    }
    if (
      parsed.hasMarker &&
      !parsed.indentedCode &&
      hasHardBreakAtEnd(parsed.content) &&
      isLegalContinuation(parsed.content)
    ) {
      pendingPrefix = parsed.prefix;
    }
  }

  const boundaryLines = findTopLevelBoundaryLines(out);
  const viewLines: string[] = [];
  const viewMeta: ViewLineMeta[] = [];
  const viewEndings: string[] = [];
  let boundaryCursor = 0;
  for (let index = 0; index < out.length; index += 1) {
    while (boundaryLines[boundaryCursor] === index) {
      viewLines.push("");
      viewEndings.push("\n");
      viewMeta.push({ kind: "boundary", text: "", origLine: "" });
      boundaryCursor += 1;
    }
    const text = out[index] as string;
    const record = records.get(index);
    viewLines.push(text);
    viewEndings.push(eols[index] ?? "");
    viewMeta.push({
      kind: "source",
      text,
      origLine: record?.origLine ?? originalLines[index] ?? "",
      ...(record ? { record } : {}),
    });
  }
  const source = viewLines.map((line, index) => `${line}${viewEndings[index] ?? ""}`).join("");
  const rootOrigins: readonly ContinuationLineOrigin[] = viewLines.map((_, index) => ({
    viewLine: index,
    startCol: 0,
  }));
  const recordCount = records.size;
  const locations = new WeakMap<Token, TokenLocation>();

  const restoreSlice = (viewLineIndex: number, startCol: number, endCol: number): string => {
    const meta = viewMeta[viewLineIndex];
    if (!meta) return "";
    const record = meta.record;
    if (!record) return meta.text.slice(startCol, endCol);
    const insEnd = record.at + record.inserted.length;
    const map = (position: number): number => {
      if (position <= record.at) return position;
      if (position <= insEnd) return record.at;
      return position - record.inserted.length;
    };
    return meta.origLine.slice(map(startCol), map(endCol));
  };

  const restoreLine = (line: string, origin: ContinuationLineOrigin): string => {
    if (!origin) return line;
    const meta = viewMeta[origin.viewLine];
    if (!meta) return line;
    const endCol = origin.startCol + line.length;
    if (origin.startCol < 0 || endCol > meta.text.length) return line;
    // 只有当前行与视图源区间逐字一致时才映射；否则（转换/展开改变过文本）保持原样。
    if (meta.text.slice(origin.startCol, endCol) !== line) return line;
    return restoreSlice(origin.viewLine, origin.startCol, endCol);
  };

  const restoreWithOrigins = (
    raw: string,
    origins: readonly ContinuationLineOrigin[] | undefined,
  ): string => {
    if (!raw || !origins) return raw;
    const rawLines = raw.split("\n");
    if (origins.length !== rawLines.length) return raw;
    return rawLines.map((line, index) => restoreLine(line, origins[index] ?? null)).join("\n");
  };

  const lexFragment = (
    marked: Marked,
    fragmentSource: string,
    origins: readonly ContinuationLineOrigin[],
  ): Token[] => lexWithTokenSpans(marked, fragmentSource, origins, locations);

  return {
    source,
    lex(marked: Marked): Token[] {
      return lexFragment(marked, source, rootOrigins);
    },
    lexRawLines(
      marked: Marked,
      token: Token,
      rawLines: readonly string[],
      start: number,
      end: number,
    ): Token[] {
      const fragmentSource = rawLines.slice(start, end).join("\n");
      const origins = locations.get(token)?.raw;
      if (!origins || origins.length !== rawLines.length) return marked.lexer(fragmentSource);
      return lexFragment(marked, fragmentSource, origins.slice(start, end));
    },
    lexRawWithInsertedLine(
      marked: Marked,
      token: Token,
      fragmentSource: string,
      insertLine: number,
    ): Token[] {
      const rawLines = token.raw.split("\n");
      const origins = locations.get(token)?.raw;
      if (!origins || origins.length !== rawLines.length) return marked.lexer(fragmentSource);
      const insertedOrigins: ContinuationLineOrigin[] = origins.slice();
      insertedOrigins.splice(insertLine, 0, null);
      return lexFragment(marked, fragmentSource, insertedOrigins);
    },
    restoreRaw(raw: string, token: Token, field: "raw" | "text" = "raw"): string {
      if (recordCount === 0 || !raw) return raw;
      return restoreWithOrigins(raw, locations.get(token)?.[field]);
    },
  };
}
