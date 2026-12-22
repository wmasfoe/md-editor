import type { Token, Tokens } from "marked";
import { decodeCharacterReferences } from "./character-references.ts";

/**
 * 判断 marked 的 link token 是否来自自动链接（而非显式/引用链接）。
 *
 * marked 的自动链接形态：尖括号 `<...>`、裸 `http(s)://` / `ftp://`、`www.`
 * 与裸 email；它们的 raw 是源码地址本身（或 `www.` / email 原文），href 可能
 * 被 marked 补上 `http://` / `mailto:` 前缀，不能仅靠 raw === href 判断。
 * 显式与引用链接语法（`[text](dest)` / `[text][ref]` / `[text]`）的 raw 必以 `[` 开头。
 */
export function isAutolinkToken(link: Tokens.Link): boolean {
  return !link.raw.startsWith("[");
}

/**
 * 把行内 token 树折叠为纯文本（用于图片 alt）。
 *
 * CommonMark 要求 alt 是「图片描述的文字内容」：强调、链接、嵌套图片等标记不进 alt，
 * 只保留它们内部的文本（示例 573–591）。
 *
 * 字符引用在**各自的 token 语义**里处理：普通文本节点解码（`&amp;` → `&`），
 * 代码跨度与反斜杠转义是字面量，保留原文（`` `&amp;` `` 与 `\&amp;` 不得变成 `&`）。
 */
export function toPlainText(tokens?: Token[]): string {
  if (!tokens || tokens.length === 0) return "";
  let out = "";
  for (const t of tokens) {
    switch (t.type) {
      case "text":
        out += decodeCharacterReferences((t as Tokens.Text).text);
        break;
      case "codespan":
        // 代码跨度是字面量：不解码字符引用
        out += (t as Tokens.Codespan).text;
        break;
      case "escape":
        // 显式转义是字面量：不解码字符引用
        out += (t as { text?: string }).text ?? "";
        break;
      case "br":
        out += " ";
        break;
      case "link":
        out += toPlainText((t as Tokens.Link).tokens);
        break;
      case "image": {
        const image = t as Tokens.Image;
        out += toPlainText(image.tokens) || image.text;
        break;
      }
      default:
        out +=
          toPlainText((t as { tokens?: Token[] }).tokens) ||
          decodeCharacterReferences((t as { text?: string }).text ?? "");
        break;
    }
  }
  return out;
}
