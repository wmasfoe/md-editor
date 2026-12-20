import { matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";

/**
 * Detect uppercase tag candidates that require MDX component parsing.
 * Legal line-break <br> tags are ignored via the shared internals matcher.
 */
export function markdownHasMdxComponentCandidate(markdown: string): boolean {
  let cursor = 0;
  while (cursor < markdown.length) {
    const angle = markdown.indexOf("<", cursor);
    if (angle < 0) {
      return false;
    }
    let nameStart = angle + 1;
    const closing = markdown.charCodeAt(nameStart) === 47;
    if (closing) {
      nameStart += 1;
    }
    // 正向验证 ASCII 大写（A-Z）。`charCodeAt` 越界返回 NaN，而 `NaN < 65` 与
    // `NaN > 90` 都是 false，用区间取反会把「<」或「</」的末尾误判成组件候选；
    // 这里只接受明确的 65..90。
    const first = markdown.charCodeAt(nameStart);
    if (!(first >= 65 && first <= 90)) {
      cursor = angle + 1;
      continue;
    }
    if (!closing && markdown.charCodeAt(angle + 1) === 66) {
      const rawTag = matchLineBreakHtmlTagPrefix(markdown.slice(angle));
      if (rawTag !== null) {
        cursor = angle + rawTag.length;
        continue;
      }
    }
    return true;
  }
  return false;
}

export function resolveMdxDocumentMode(filePath: string | null, markdown: string): boolean {
  if (!filePath || filePath.endsWith(".mdx")) {
    return true;
  }

  return markdownHasMdxComponentCandidate(markdown);
}
