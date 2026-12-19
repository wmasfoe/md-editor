/**
 * @file internals.ts
 * @internal 本文件导出的全部符号**不承诺稳定**：名字、签名与存在性都可能在任何版本改变。
 *
 * 这里的每个条目都在 `docs/agent/architecture/public_api_extensibility_matrix.md`
 * 的白名单里有登记，说明它"为什么还不是正式 API"。
 * 当前仅供本仓库的编辑器与编译器共用行内 HTML 换行标签判定，避免各自复刻正则。
 */
export { isLineBreakHtmlTag, matchLineBreakHtmlTagPrefix } from "./line-break.ts";
