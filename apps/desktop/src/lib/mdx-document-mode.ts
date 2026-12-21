import type { MdxModePolicy } from "@md-editor/editor";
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

/**
 * 按文档路径决定 MDX 模式策略（不扫描正文）：
 * - `.mdx` 与未命名草稿：显式开启 `true`；
 * - `.md` 等其它路径：交给编辑器 `"auto"`，复用其增量候选状态决定是否启用 MDX。
 */
export function resolveMdxDocumentModePolicy(filePath: string | null): MdxModePolicy {
  if (!filePath || filePath.endsWith(".mdx")) {
    return true;
  }
  return "auto";
}

export function resolveMdxDocumentMode(filePath: string | null, markdown: string): boolean {
  const policy = resolveMdxDocumentModePolicy(filePath);
  if (policy === true) {
    return true;
  }

  return policy === "auto" && markdownHasMdxComponentCandidate(markdown);
}
