/**
 * 行内 HTML 换行标签（`<br>`）的源码判定。
 *
 * 供编译器、表格投影与编辑器节点/范围策略共用，保证「文件所见 = 导出所得」。
 * 本模块是纯字符串判定：不依赖 marked、DOM 或任何运行时环境，也不做文档级扫描。
 * 调用方必须只在 token 上下文中传入**单个**已识别标签的 `raw`（或已去除首尾空白的单行文本），
 * 绝不能对整段文档做全局正则替换，否则会误伤代码、转义文本与属性值。
 *
 * 接受的写法：
 * - 大小写不敏感（`<br>` / `<BR>` / `<Br>`）；
 * - 允许自闭合与空白（`<br/>` / `<br />` / `<br  />` / `<br\t/>`）；
 * - 允许任意合法属性（值可含 `>` 或 `/`，如 `<br title="a>b">`、`<br a=b/c>`），
 *   属性本身由调用方丢弃、不透传、不执行。
 *
 * 拒绝的写法：
 * - `</br>` 这类闭合标签、`<brx>` 这类更长标签名；
 * - `<br/ class="x">`、`<br / >`、`<br =x>`、`<br/x>`、`<br <...>` 等畸形组合。
 *
 * 属性名按 CommonMark 6.6 / HTML 语法收窄：首字符为 ASCII 字母、`_` 或 `:`，
 * 其余字符为 ASCII 字母数字、`:`、`.`、`_` 或 `-`。未加引号属性值不含空白、
 * `"`、`'`、`=`、`<`、`>`、`` ` ``。各分支首字符互斥且 `>` 不参与属性体匹配，
 * 因此对任意长度输入都是线性判定，不存在嵌套量词回溯。
 */
const ATTRIBUTE_NAME = "[A-Za-z_:][A-Za-z0-9:._-]*";
const UNQUOTED_ATTRIBUTE_VALUE = "[^\\s\"'=<>`]+";
const ATTRIBUTE = `${ATTRIBUTE_NAME}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|${UNQUOTED_ATTRIBUTE_VALUE}))?`;

/**
 * 换行标签的**唯一**正则来源（不含首尾锚点），由下面两个入口共用。
 * 修改标签语法只能改这里，避免两套定义漂移。
 */
const LINE_BREAK_HTML_TAG_BODY = `<br(?:\\s+${ATTRIBUTE})*\\s*/?>`;

/** 全串匹配：`isLineBreakHtmlTag` 的精确契约 */
const LINE_BREAK_HTML_TAG = new RegExp(`^${LINE_BREAK_HTML_TAG_BODY}$`, "i");

/** 前缀匹配：`matchLineBreakHtmlTagPrefix` 只要求从索引 0 起是一个完整标签 */
const LINE_BREAK_HTML_TAG_PREFIX = new RegExp(`^${LINE_BREAK_HTML_TAG_BODY}`, "i");

/**
 * 判断一段源码是否恰好是一个合法的 HTML 换行标签 `<br>`。
 *
 * 精确全串契约：标签之外出现任何字符（`<br>foo`、`甲<br>乙`）都返回 `false`。
 * @internal 仅供仓库内编辑器与编译器经 `@md-editor/shared/internals` 共用。
 */
export function isLineBreakHtmlTag(raw: string): boolean {
  return LINE_BREAK_HTML_TAG.test(raw);
}

/**
 * 从索引 0 起读出**第一个完整合法**的换行标签原文，允许后面跟着正文。
 *
 * 用于编译器把「`<br title="x">\n字`」这类被 marked 整体当作 HTML 块的输入拆出前导标签；
 * 编辑器侧需要按源码范围替换换行时也复用同一判定。
 *
 * - 返回值为**原样切片**：大小写、空白、属性名与值、引号内的 `>`、斜杠都保持源码写法；
 * - 只读第一个标签：`<br><br>甲` 返回 `"<br>"`，不会吞掉后面的标签或正文；
 * - 非法写法返回 `null`，且**不会**退而求其次地截断吞掉后文
 *   （`</br>甲`、`<brx>甲`、`<br / >甲`、未闭合的 `<br a="x` 都是 `null`）；
 * - 与 `isLineBreakHtmlTag` 共用 `LINE_BREAK_HTML_TAG_BODY`，两者不会出现语法漂移。
 * @internal 仅供仓库内编辑器与编译器经 `@md-editor/shared/internals` 共用。
 */
export function matchLineBreakHtmlTagPrefix(raw: string): string | null {
  return LINE_BREAK_HTML_TAG_PREFIX.exec(raw)?.[0] ?? null;
}
