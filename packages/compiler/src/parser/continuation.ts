import { findTopLevelBoundaryLines } from "./container-boundary.ts";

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
  /** 把 marked 的容器 raw（list / list_item / blockquote）还原为原始源片段 */
  restoreRaw(raw: string): string;
}

interface LineRecord {
  readonly viewLine: string;
  readonly origLine: string;
  /** 插入点在原行中的偏移 */
  readonly at: number;
  readonly inserted: string;
}

const LIST_MARKER = /^([-+*]|\d{1,9}[.)])([ \t]+|$)/;
const BLOCK_HTML =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?: +|\n|\/?>)|<(?:script|pre|style|textarea|!--)/i;
const FENCE = /^(`{3,}|~{3,})/;
/** 省略前缀续行到显式恢复前缀之间的有界扫描行数（防止长段扫描） */
const MAX_LAZY_RESUME_LINES = 64;

interface ParsedLine {
  readonly prefix: string;
  readonly content: string;
  readonly hasMarker: boolean;
  readonly hasQuote: boolean;
  readonly hasList: boolean;
}

/** 拆出行首容器前缀（引用/列表）与正文；列表标记折算为等宽空格作为续行缩进 */
function parseLine(line: string): ParsedLine {
  let index = 0;
  let prefix = "";
  let hasMarker = false;
  let hasQuote = false;
  let hasList = false;
  while (index < line.length) {
    let end = index;
    while (end < line.length && (line[end] === " " || line[end] === "\t")) end += 1;
    if (end > index) {
      prefix += line.slice(index, end);
      index = end;
      if (index >= line.length) break;
    }
    if (line[index] === ">") {
      prefix += line[index + 1] === " " || line[index + 1] === "\t" ? "> " : ">";
      index += line[index + 1] === " " || line[index + 1] === "\t" ? 2 : 1;
      hasMarker = true;
      hasQuote = true;
      continue;
    }
    const marker = LIST_MARKER.exec(line.slice(index));
    if (marker) {
      prefix += " ".repeat(marker[0].length);
      index += marker[0].length;
      hasMarker = true;
      hasList = true;
      continue;
    }
    break;
  }
  return { prefix, content: line.slice(index), hasMarker, hasQuote, hasList };
}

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
  if (FENCE.test(trimmed)) return false;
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

/** 在等价视图中把 marked 产出的某一行容器 raw 映射回原始源行 */
function mapViewSlice(record: LineRecord, start: number, end: number): string {
  const { at, inserted, origLine } = record;
  const insEnd = at + inserted.length;
  const map = (pos: number): number => {
    if (pos <= at) return pos;
    if (pos <= insEnd) return at;
    return pos - inserted.length;
  };
  return origLine.slice(map(start), map(end));
}

export function buildContinuationView(markdown: string): ContinuationView {
  const rawLines = markdown.split("\n");
  const lines = rawLines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const out = lines.slice();
  const records = new Map<number, LineRecord>();

  let fence: { char: string; length: number } | null = null;
  let htmlKind: number | null = null;
  let inMath = false;
  let pendingPrefix: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] as string;
    let parsed = parseLine(line);
    let contentTrim = parsed.content.replace(/^[ \t]+/, "");

    if (fence) {
      const m = FENCE.exec(contentTrim);
      if (
        m &&
        m[1]![0] === fence.char &&
        m[1]!.length >= fence.length &&
        contentTrim.slice(m[1]!.length).trim() === ""
      ) {
        fence = null;
      }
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
        parsed = parseLine(line);
        contentTrim = parsed.content.replace(/^[ \t]+/, "");
      }
    }

    // 引用 + 列表项内一段普通正文续行省略了前缀，随后又显式恢复到同一允许前缀：
    // 有界扫描这段省略行，仅在其间全部是合法普通正文续写时补齐前缀，使后续显式
    // 续行仍留在同一列表项；不满足（空行/块起始/Setext/纯引用等）则原样不动。
    if (!insideMath && parsed.hasQuote && parsed.hasList && isLegalContinuation(parsed.content)) {
      const resumePrefix = parsed.prefix;
      const limit = Math.min(lines.length, index + 1 + MAX_LAZY_RESUME_LINES);
      let resumeAt = -1;
      for (let cursor = index + 1; cursor < limit; cursor += 1) {
        const candidate = lines[cursor] as string;
        const candidateParsed = parseLine(candidate);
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

    const fenceMatch = FENCE.exec(contentTrim);
    if (fenceMatch) {
      fence = { char: fenceMatch[1]![0] as string, length: fenceMatch[1]!.length };
      continue;
    }
    const blockKind = htmlBlockKind(parsed.content);
    if (blockKind !== null) {
      htmlKind = blockKind;
      continue;
    }
    if (
      parsed.hasMarker &&
      hasHardBreakAtEnd(parsed.content) &&
      isLegalContinuation(parsed.content)
    ) {
      pendingPrefix = parsed.prefix;
    }
  }

  const recordList = [...records.values()];
  const viewLineToRecord = new Map(recordList.map((record) => [record.viewLine, record]));

  const restoreLine = (line: string): string => {
    const exact = viewLineToRecord.get(line);
    if (exact) return exact.origLine;
    const matches: { record: LineRecord; start: number }[] = [];
    for (const record of recordList) {
      const start = record.viewLine.length - line.length;
      if (start >= 0 && record.viewLine.endsWith(line)) matches.push({ record, start });
      else if (record.viewLine.startsWith(line)) matches.push({ record, start: 0 });
    }
    if (matches.length === 0) return line;
    const restored = new Set(
      matches.map(({ record, start }) => mapViewSlice(record, start, start + line.length)),
    );
    return restored.size === 1 ? [...restored][0]! : line;
  };

  const boundaryLines = findTopLevelBoundaryLines(out);
  const lineEntries: { line: string; cr: boolean }[] = [];
  let boundaryCursor = 0;
  for (let index = 0; index < out.length; index += 1) {
    while (boundaryLines[boundaryCursor] === index) {
      lineEntries.push({ line: "", cr: false });
      boundaryCursor += 1;
    }
    lineEntries.push({ line: out[index] as string, cr: rawLines[index]?.endsWith("\r") ?? false });
  }
  const source = lineEntries.map(({ line, cr }) => (cr ? `${line}\r` : line)).join("\n");

  return {
    source,
    restoreRaw(raw: string): string {
      if (recordList.length === 0 || !raw) return raw;
      return raw.split("\n").map(restoreLine).join("\n");
    },
  };
}
