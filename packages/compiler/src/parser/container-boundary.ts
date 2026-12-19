/**
 * 容器终止边界识别（blockquote / list 的 marked raw 行扫描）。
 *
 * marked 在块引用与列表里会把缺少必要容器前缀的行当作 lazy 续行吞入，
 * 即使前一行已经结束段落（空引用行）或处在/刚结束围栏代码行：
 * 正文因此丢失或被吸进更深的容器。这里只按原始行边界找出第一个
 * 「不应再属于该容器」的行索引；调用方据此截断 raw 并把后缀交回父层。
 *
 * 判断规则：
 * - 行首符合该容器的必要前缀（引用 `>` / 列表项标记或内容缩进）→ 属于容器；
 * - 否则是 lazy 候选：仅当前一行仍可处于段落内时保留；
 *   空引用行（任意嵌套深度的 `>` 后无内容）或围栏行（开/闭/围栏内容）之后
 *   出现的缺前缀行即视为终止边界；
 * - 容器内正常段落行会重置该状态，因此合法 lazy 续行、紧列表与硬换行续行不受影响。
 */
function stripMarkers(line: string): { residual: string; sawQuote: boolean } {
  let index = 0;
  let sawQuote = false;
  while (index < line.length) {
    let end = index;
    while (end < line.length && (line[end] === " " || line[end] === "\t")) end += 1;
    index = end;
    if (line[index] === ">") {
      sawQuote = true;
      index += line[index + 1] === " " || line[index + 1] === "\t" ? 2 : 1;
      continue;
    }
    const marker = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(line.slice(index));
    if (marker) {
      index += marker[0].length;
      continue;
    }
    break;
  }
  return { residual: line.slice(index), sawQuote };
}

function isListPrefixed(line: string, contentIndent: number): boolean {
  const leading = /^[ \t]*/.exec(line)![0].length;
  if (leading >= contentIndent) return true;
  return /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(line);
}

interface FenceState {
  readonly char: string;
  readonly length: number;
}

function openFence(residual: string): FenceState | null {
  const match = /^(`{3,}|~{3,})/.exec(residual);
  if (!match) return null;
  // 反引号围栏的 info 串不允许再含反引号
  if (match[1]![0] === "`" && residual.slice(match[1]!.length).includes("`")) return null;
  return { char: match[1]![0] as string, length: match[1]!.length };
}

function closesFence(residual: string, fence: FenceState): boolean {
  let count = 0;
  while (residual[count] === fence.char) count += 1;
  return count >= fence.length && residual.slice(count).trim() === "";
}

/**
 * 返回容器 raw 行中第一个应移出该容器的行索引（从 0 起）；没有则返回 -1。
 * `kind` 决定必要前缀：blockquote 需要 `>`，list 需要列表标记或内容缩进。
 */
export function findContainerLeakLine(raw: string, kind: "blockquote" | "list"): number {
  const lines = raw.split("\n");
  if (lines.length < 2) return -1;

  let contentIndent = 0;
  if (kind === "list") {
    const firstMarker = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(lines[0] as string);
    contentIndent = firstMarker ? firstMarker[0].length : 0;
    if (contentIndent === 0) return -1;
  }

  let barrier = false;
  let fence: FenceState | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string;
    if (line === "") continue;
    const prefixed =
      kind === "blockquote" ? /^ {0,3}>/.test(line) : isListPrefixed(line, contentIndent);
    if (!prefixed) {
      // 缺必要容器前缀：仅当仍可惰性续接段落时保留（首行不是候选边界）
      if (index > 0 && (barrier || fence)) return index;
      continue;
    }

    const { residual, sawQuote } = stripMarkers(line);
    const trimmed = residual.trim();
    if (fence) {
      if (closesFence(trimmed, fence)) fence = null;
      barrier = true;
      continue;
    }
    const opened = openFence(trimmed);
    if (opened) {
      fence = opened;
      barrier = true;
      continue;
    }
    if (trimmed === "" && sawQuote) {
      barrier = true;
      continue;
    }
    // 正常容器内容行（段落 / 列表项文本等）允许后续 lazy 续行
    barrier = false;
  }
  return -1;
}

function isTopLevelParagraphLeak(line: string): boolean {
  if (!line || line.startsWith(" ") || line.startsWith("\t")) return false;
  if (line.startsWith(">")) return false;
  if (/^(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(line)) return false;
  if (/^#{1,6}(?:[ \t]|$)/.test(line)) return false;
  if (/^(?:`{3,}|~{3,})/.test(line)) return false;
  if (line.startsWith("<")) return false;
  return true;
}

function looksLikeContainerLine(line: string): boolean {
  return /^ {0,3}>/.test(line) || /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(line);
}

const TOP_BLOCK_TAGS =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";

function topHtmlBlockStart(line: string): { end: RegExp | null; endsBlank: boolean } | null {
  const text = line.replace(/^ {0,3}/, "");
  if (!text.startsWith("<")) return null;
  if (text.startsWith("<!--")) return { end: /-->/, endsBlank: false };
  if (text.startsWith("<?")) return { end: /\?>/, endsBlank: false };
  if (text.startsWith("<![CDATA[")) return { end: /\]\]>/, endsBlank: false };
  if (/^<![A-Z]/.test(text)) return { end: />/, endsBlank: false };
  const special = /^<(script|pre|style|textarea)(?:\s|>|$)/i.exec(text);
  if (special) {
    return { end: new RegExp(`</${special[1]}>`, "i"), endsBlank: false };
  }
  if (new RegExp(`^</?(?:${TOP_BLOCK_TAGS})(?:[ \t>]|/?>)`, "i").test(text)) {
    return { end: null, endsBlank: true };
  }
  if (
    /^<[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?\/?>\s*$/.test(text) ||
    /^<\/[A-Za-z][A-Za-z0-9-]*\s*>\s*$/.test(text)
  ) {
    return { end: null, endsBlank: true };
  }
  return null;
}

/**
 * 扫描（连续前缀归一化后的）原文行，返回需要在前面插入空行的行索引。
 *
 * 仅针对容器内出现空引用行或围栏行后、下一行完全不缺任何容器前缀（顶格普通文本）
 * 的情形：在它前面补一个空行可让 marked 正确结束容器而不吞掉正文。
 * 顶格围栏/代码块/缩进代码行不参与状态判定，避免改动代码正文。
 */
export function findTopLevelBoundaryLines(lines: readonly string[]): number[] {
  const result: number[] = [];
  let barrier = false;
  let fence: FenceState | null = null;
  let topFence: FenceState | null = null;
  let htmlEnd: RegExp | null = null;
  let htmlEndsBlank = false;
  let inMath = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string;
    if (topFence) {
      if (closesFence(line.replace(/^ {0,3}/, ""), topFence)) topFence = null;
      continue;
    }
    if (htmlEnd !== null || htmlEndsBlank) {
      if ((htmlEnd && htmlEnd.test(line)) || (htmlEndsBlank && line.trim() === "")) {
        htmlEnd = null;
        htmlEndsBlank = false;
      }
      continue;
    }
    if (inMath) {
      if (/^\s*\$\$\s*$/.test(line)) inMath = false;
      continue;
    }
    const topFenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (topFenceMatch && !(topFenceMatch[1]![0] === "`" && topFenceMatch[2]!.includes("`"))) {
      topFence = { char: topFenceMatch[1]![0] as string, length: topFenceMatch[1]!.length };
      continue;
    }
    const html = topHtmlBlockStart(line);
    if (html) {
      htmlEnd = html.end;
      htmlEndsBlank = html.endsBlank;
      if (htmlEnd && htmlEnd.test(line)) htmlEnd = null;
      if (htmlEndsBlank && line.trim() === "") htmlEndsBlank = false;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      inMath = true;
      continue;
    }
    if (isTopLevelParagraphLeak(line)) {
      if (barrier || fence) {
        result.push(index);
        barrier = false;
        fence = null;
      }
      continue;
    }
    if (line.trim() === "") {
      barrier = false;
      fence = null;
      continue;
    }
    if (!looksLikeContainerLine(line)) {
      barrier = false;
      continue;
    }
    const { residual, sawQuote } = stripMarkers(line);
    const trimmed = residual.trim();
    if (fence) {
      if (closesFence(trimmed, fence)) fence = null;
      barrier = true;
      continue;
    }
    const opened = openFence(trimmed);
    if (opened) {
      fence = opened;
      barrier = true;
      continue;
    }
    if (trimmed === "" && sawQuote) {
      barrier = true;
      continue;
    }
    barrier = false;
  }
  return result;
}

/**
 * 在 blockquote raw 中查找嵌套一层的终止边界：逐行剥掉一层外层引用前缀后，
 * 对内部内容同时按引用与列表判断是否存在缺前缀的泄漏行。返回该行索引（无则 -1）。
 */
export function findNestedBlockquoteLeak(raw: string): number {
  const lines = raw.split("\n");
  if (lines.length < 2) return -1;
  const innerLines = lines.map((line) => line.replace(/^ {0,3}>[ \t]?/, ""));
  const first = innerLines.find((line) => line.trim() !== "") ?? "";
  const inner = innerLines.join("\n");
  if (/^ {0,3}>/.test(first)) {
    const quoteLeak = findContainerLeakLine(inner, "blockquote");
    if (quoteLeak > 0) return quoteLeak;
  }
  if (/^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(first)) {
    const listLeak = findContainerLeakLine(inner, "list");
    if (listLeak > 0) return listLeak;
  }
  return -1;
}

/** 在 raw 的指定行前插入一行仅含外层引用前缀的空行，用于终止内层容器。 */
export function insertOuterBlockquoteBlank(raw: string, lineIndex: number): string {
  const lines = raw.split("\n");
  const prefix = /^ {0,3}>[ \t]?/.exec(lines[0] ?? "")?.[0] ?? ">";
  lines.splice(lineIndex, 0, prefix);
  return lines.join("\n");
}
