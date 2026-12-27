import { normalizeLineEndings } from "@md-editor/shared";
import type { WorkspaceTextMatch } from "./workspace-search-types";

const CONTEXT_MARGIN = 64;
const CONTEXT_MAX_LENGTH = 240;
const MATCHES_BEFORE_YIELD_CHECK = 2048;

export function literalSearchPattern(query: string, caseSensitive: boolean): RegExp {
  // Escape every operator so users always search literal text. Unicode case folding
  // compares the original string directly and preserves its UTF-16 offsets.
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(escaped, caseSensitive ? "gu" : "giu");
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
  pattern: RegExp,
  previewLimit: number,
  signal: AbortSignal,
  yieldWhenBusy: () => Promise<void> | undefined,
): Promise<{ matches: WorkspaceTextMatch[]; totalMatches: number }> {
  const markdown = normalizeLineEndings(rawMarkdown);
  // Each concurrent document gets its own cursor through String.matchAll.
  const matches: WorkspaceTextMatch[] = [];
  let totalMatches = 0;
  let line = 1;
  let lineStart = 0;
  let nextLine = markdown.indexOf("\n");
  for (const found of markdown.matchAll(pattern)) {
    if (totalMatches < previewLimit) {
      const from = found.index;
      const to = from + found[0].length;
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
      if (signal.aborted) break;
    }
  }
  return { matches, totalMatches };
}
