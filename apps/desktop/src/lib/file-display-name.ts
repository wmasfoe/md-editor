/**
 * @file 文件名展示拆分（标题栏省略策略的纯函数部分）
 * @module apps/desktop/lib/file-display-name
 *
 * 标题栏的可用宽度由侧栏、窗口宽度和控制区共同决定，长文件名必须省略（省略号）。
 * 但「省略掉 .md」会让用户分不清同名的 `.md` / `.mdx`，也无法从标题判断文档类型，
 * 因此把文件名拆成「主名 + 保留扩展名」两段交给渲染层：
 * 主名参与 CSS 省略，扩展名两者都不参与（`shrink-0`）。
 *
 * 这里只负责「拆哪一段」，不做测量、不做截断 —— 省略交给 `text-overflow: ellipsis`，
 * 避免在 JS 里按像素宽度硬算，宽度变化（拖侧栏、缩放）时不需要重新计算。
 */

/** 需要优先保留的常用扩展名（不区分大小写），按长度降序匹配以避免相互包含。 */
const PRESERVED_EXTENSIONS = [".markdown", ".mdx", ".md", ".txt"] as const;

export interface FileDisplayNameParts {
  /** 允许被省略的主名 */
  readonly base: string;
  /** 始终完整显示的部分：保留扩展名（含点）或空字符串 */
  readonly extension: string;
}

/**
 * 把文件名拆成「可省略的主名」与「保留的扩展名」。
 *
 * - `demo.md` → `{ base: "demo", extension: ".md" }`
 * - `a.b.mdx` → `{ base: "a.b", extension: ".mdx" }`
 * - `.env`（无主名的点文件）→ 整体作为主名，`extension` 为空
 * - `notes.png`（非保留扩展名）→ 整体作为主名，省略时可以和扩展名一起被截断
 */
export function splitFileDisplayName(fileName: string): FileDisplayNameParts {
  const lowerCaseName = fileName.toLowerCase();
  for (const extension of PRESERVED_EXTENSIONS) {
    // `length >` 而非 `>=`：`.md` 这种整名就是扩展名的输入不能拆出空主名。
    if (lowerCaseName.length > extension.length && lowerCaseName.endsWith(extension)) {
      return {
        base: fileName.slice(0, fileName.length - extension.length),
        extension: fileName.slice(fileName.length - extension.length),
      };
    }
  }
  return { base: fileName, extension: "" };
}
