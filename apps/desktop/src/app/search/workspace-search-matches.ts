import { normalizeLineEndings } from "@md-editor/shared";
import type { WorkspaceTextMatch } from "./workspace-search-types";

const CONTEXT_MARGIN = 64;
const CONTEXT_MAX_LENGTH = 240;
const MATCHES_BEFORE_YIELD_CHECK = 2048;
const SEARCH_CHUNK_LENGTH = 16 * 1024;

export function literalSearchPattern(query: string, caseSensitive: boolean) {
  // Escape every operator so users always search literal text. Unicode case folding
  // compares the original string directly and preserves its UTF-16 offsets.
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return {
    expression: new RegExp(escaped, caseSensitive ? "gu" : "giu"),
    overlap: 2 * query.length,
  };
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  const left = text.charCodeAt(offset - 1);
  const right = text.charCodeAt(offset);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

function getContext(
  markdown: string,
  lineStart: number,
  nextLine: number,
  from: number,
  to: number,
) {
  if (nextLine !== -1 && nextLine < to) nextLine = markdown.indexOf("\n", to);
  const lineEnd = nextLine === -1 ? markdown.length : nextLine;
  let start = Math.max(lineStart, from - CONTEXT_MARGIN);
  let end = Math.min(lineEnd, to + CONTEXT_MARGIN, start + CONTEXT_MAX_LENGTH);
  if (splitsSurrogatePair(markdown, start)) start += 1;
  if (splitsSurrogatePair(markdown, end)) end -= 1;
  // Copy the preview so engines that keep sliced strings do not retain the backing document.
  const text = Array.from(markdown.slice(start, end)).join("");
  return { text, from: start, leadingClipped: start > lineStart, trailingClipped: end < lineEnd };
}

export async function findWorkspaceMatches(
  rawMarkdown: string,
  pattern: ReturnType<typeof literalSearchPattern>,
  previewLimit: number,
  signal: AbortSignal,
  yieldWhenBusy: () => Promise<void> | undefined,
): Promise<{ matches: WorkspaceTextMatch[]; totalMatches: number }> {
  const markdown = normalizeLineEndings(rawMarkdown);
  const matches: WorkspaceTextMatch[] = [];
  let totalMatches = 0;
  let line = 1;
  let lineStart = 0;
  let nextLine = markdown.indexOf("\n");
  const expression = new RegExp(pattern.expression);
  let lastMatchEnd = 0;
  for (let start = 0; start < markdown.length;) {
    let boundary = Math.min(markdown.length, start + SEARCH_CHUNK_LENGTH);
    if (splitsSurrogatePair(markdown, boundary)) boundary += 1;
    let end = Math.min(markdown.length, boundary + pattern.overlap);
    if (splitsSurrogatePair(markdown, end)) end += 1;
    // Own the match by starting offset and retain enough lookahead for a query
    // spanning the boundary. Preserve non-overlap when the previous match spans it.
    const chunk = markdown.slice(start, end);
    expression.lastIndex = Math.max(lastMatchEnd - start, 0);
    for (
      let found = expression.exec(chunk);
      found && found.index < boundary - start;
      found = expression.exec(chunk)
    ) {
      const from = start + found.index;
      const to = from + found[0].length;
      lastMatchEnd = to;
      if (totalMatches < previewLimit) {
        while (nextLine !== -1 && nextLine < from) {
          line += 1;
          lineStart = nextLine + 1;
          nextLine = markdown.indexOf("\n", lineStart);
          if (line % MATCHES_BEFORE_YIELD_CHECK === 0) {
            const pause = yieldWhenBusy();
            if (pause) await pause;
            if (signal.aborted) return { matches, totalMatches };
          }
        }
        matches.push({
          from,
          to,
          line,
          context: getContext(markdown, lineStart, nextLine, from, to),
        });
      }
      totalMatches += 1;
      if (totalMatches % MATCHES_BEFORE_YIELD_CHECK === 0) {
        const pause = yieldWhenBusy();
        if (pause) await pause;
        if (signal.aborted) return { matches, totalMatches };
      }
    }
    const pause = yieldWhenBusy();
    if (pause) await pause;
    if (signal.aborted) break;
    start = boundary;
  }
  return { matches, totalMatches };
}
