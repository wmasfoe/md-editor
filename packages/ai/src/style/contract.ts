/** 落盘文档版本，与 Rust `style_learning::store` 校验的版本一致 */
export const STYLE_DOCUMENT_VERSION = 1;

/** 排除文件或目录本身及其后代，与 Rust 扫描规则一致。 */
export function isUserStyleExcluded(relPath: string, excluded: readonly string[]): boolean {
  return excluded.some((entry) => {
    const normalized = entry.replace(/\/+$/u, "");
    return relPath === normalized || relPath.startsWith(`${normalized}/`);
  });
}
