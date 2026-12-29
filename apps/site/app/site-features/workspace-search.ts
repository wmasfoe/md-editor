/**
 * 示例工作区的真实文本搜索：按行匹配、大小写不敏感、返回可定位的行列与上下文。
 */

export interface WorkspaceSearchDoc {
  readonly id: string;
  readonly filename: string;
  readonly markdown: string;
}

export interface WorkspaceSearchMatch {
  readonly id: string;
  readonly docId: string;
  readonly filename: string;
  /** 1-based line number */
  readonly line: number;
  /** 0-based column in the line */
  readonly column: number;
  readonly lineText: string;
  readonly matchStart: number;
  readonly matchEnd: number;
  readonly prefix: string;
  readonly hit: string;
  readonly suffix: string;
}

export interface WorkspaceSearchGroup {
  readonly docId: string;
  readonly filename: string;
  readonly matches: readonly WorkspaceSearchMatch[];
}

export interface WorkspaceSearchResult {
  readonly groups: readonly WorkspaceSearchGroup[];
  readonly total: number;
  readonly flat: readonly WorkspaceSearchMatch[];
}

export function findLineMatches(line: string, rawQuery: string): { start: number; end: number }[] {
  const query = rawQuery.trim();
  if (!query) return [];
  // Match against the original string so Unicode case folding preserves source offsets.
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return Array.from(line.matchAll(new RegExp(escaped, "giu")), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

export function searchWorkspace(
  docs: readonly WorkspaceSearchDoc[],
  rawQuery: string,
): WorkspaceSearchResult {
  const query = rawQuery.trim();
  if (!query) {
    return { groups: [], total: 0, flat: [] };
  }

  const groups: WorkspaceSearchGroup[] = [];
  const flat: WorkspaceSearchMatch[] = [];

  for (const doc of docs) {
    const lines = doc.markdown.split(/\r?\n/);
    const matches: WorkspaceSearchMatch[] = [];

    lines.forEach((lineText, lineIndex) => {
      for (const range of findLineMatches(lineText, query)) {
        const match: WorkspaceSearchMatch = {
          id: `${doc.id}:${lineIndex + 1}:${range.start}`,
          docId: doc.id,
          filename: doc.filename,
          line: lineIndex + 1,
          column: range.start,
          lineText,
          matchStart: range.start,
          matchEnd: range.end,
          prefix: lineText.slice(0, range.start),
          hit: lineText.slice(range.start, range.end),
          suffix: lineText.slice(range.end),
        };
        matches.push(match);
        flat.push(match);
      }
    });

    if (matches.length > 0) {
      groups.push({ docId: doc.id, filename: doc.filename, matches });
    }
  }

  return { groups, total: flat.length, flat };
}

export function getDocLines(markdown: string): string[] {
  return markdown.split(/\r?\n/);
}
