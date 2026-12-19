/**
 * 行内 HTML 换行标签（`<br>`）的源码判定。
 *
 * 供编译器的行内词法转换与编辑器的节点/范围策略共用，保证「文件所见 = 导出所得」。
 * 本模块是纯字符串判定：不依赖 marked、DOM 或任何运行时环境，也不做文档级扫描。
 * 调用方必须只在 token 上下文中传入**单个**已识别标签的 `raw`（或已去除首尾空白的单行文本），
 * 绝不能对整段文档做全局正则替换，否则会误伤代码、转义文本与属性值。
 *
 * 只接受「整个字符串恰好是一个合法 `<br>` 标签」：
 * - 大小写不敏感（`<br>` / `<BR>` / `<Br>`）；
 * - 允许自闭合与空白（`<br/>` / `<br />` / `<br  />` / `<br\t/>`）；
 * - 允许任意合法属性（值可含 `>` 或 `/`，如 `<br title="a>b">`、`<br a=b/c>`），
 *   属性本身由调用方丢弃、不透传、不执行；
 * - 拒绝 `</br>` 这类闭合标签、`<brx>` 这类更长标签名，以及 `<br/ class="x">`、
 *   `<br / >`、`<br =x>`、`<br/x>`、`<br <...>` 等非法写法；
 * - 不接受标签以外的前后内容（`<br>foo`、`foo<br>`、`甲<br>乙`）。
 *
 * 属性名按 CommonMark 6.6 / HTML 语法收窄：首字符为 ASCII 字母、`_` 或 `:`，
 * 其余字符为 ASCII 字母数字、`:`、`.`、`_` 或 `-`。未加引号属性值不含空白、
 * `"`、`'`、`=`、`<`、`>`、`` ` ``。各分支首字符互斥且 `>` 不参与属性体匹配，
 * 因此对任意长度输入都是线性判定，不存在嵌套量词回溯。
 */
const ATTRIBUTE_NAME = "[A-Za-z_:][A-Za-z0-9:._-]*";
const UNQUOTED_ATTRIBUTE_VALUE = "[^\\s\"'=<>`]+";
const ATTRIBUTE = `${ATTRIBUTE_NAME}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|${UNQUOTED_ATTRIBUTE_VALUE}))?`;

const LINE_BREAK_HTML_TAG = new RegExp(`^<br(?:\\s+${ATTRIBUTE})*\\s*/?>$`, "i");

/**
 * 判断一段源码是否恰好是一个合法的 HTML 换行标签 `<br>`。
 */
export function isLineBreakHtmlTag(raw: string): boolean {
  return LINE_BREAK_HTML_TAG.test(raw);
}
