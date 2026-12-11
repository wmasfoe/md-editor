/**
 * @file literal-records.ts
 * @description WYSIWYG 结构命令 / 硬换行 / 段落分隔行共用的「字面块」记录种类。
 *
 * 这些记录由投影层或插件接管（代码、表格、HTML、MDX、指令、Frontmatter、数学、兜底源码、
 * 脚注、引用定义）：它们的字节是内容，Enter 不得切开、空行不是段落分隔、粘贴也不得把
 * 换行改写成硬换行。集中一处避免三份集合各自漂移。
 */

/** 字面块 / 专有块的 range-index 记录种类。 */
export const LITERAL_BLOCK_RECORD_KINDS: ReadonlySet<string> = new Set([
  "frontmatter",
  "deferred-code",
  "code",
  "deferred-table",
  "table",
  "deferred-html",
  "html",
  "mdx-jsx",
  "directive",
  "block-math",
  "raw-fallback",
  "footnote",
  "reference-definition",
]);

/** 结构 Enter 必须让位的记录种类（分隔线也不可被切成两段）。 */
export const ENTER_PROTECTED_RECORD_KINDS: ReadonlySet<string> = new Set([
  ...LITERAL_BLOCK_RECORD_KINDS,
  "thematic-break",
]);
