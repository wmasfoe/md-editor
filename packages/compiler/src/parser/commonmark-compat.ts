import { Tokenizer, type Links, type MarkedExtension, type Token } from "marked";
import { normalizeIdentifier } from "micromark-util-normalize-identifier";

/**
 * CommonMark 对 marked 上游行为的最小适配层。
 *
 * 仅收敛「已确认的 marked 18 与 CommonMark 0.31.2 / GFM 0.29 偏差」的小补丁与纯函数，
 * 便于单独回归与审阅；不改变 marked 的其它行为，也不做覆盖全源码的预处理。
 */

/**
 * 围栏代码块正文缩进补偿（CommonMark §4.5）。
 *
 * marked 18 的 `indentCodeCompensation` 有两处与规范不符：
 * 1. 行首缩进少于围栏自身缩进时整行原样保留，而规范要求「最多剥离 N 个空格」
 *    —— 缩进不足时把已有缩进全剥掉（CM #133）；
 * 2. 正则只认反引号开围栏，缩进的 `~~~` 围栏完全不剥离。
 * 这里直接按开围栏行的实际缩进重算：每行剥掉 min(行首空格数, N)。
 */
function stripFenceIndent(raw: string, text: string): string {
  const opening = raw.split("\n", 1)[0] ?? "";
  const indent = /^ */.exec(opening)?.[0].length ?? 0;
  if (indent === 0 || text.length === 0) return text;
  return text
    .split("\n")
    .map((line) => {
      const leading = /^ */.exec(line)?.[0].length ?? 0;
      return line.slice(Math.min(leading, indent));
    })
    .join("\n");
}

/**
 * 围栏代码块缩进补偿修正（替换 marked 的 `fences`）。
 */
export function createFenceIndentTokenizerExtension(): MarkedExtension {
  return {
    tokenizer: {
      fences(src: string) {
        const cap = this.rules.block.fences.exec(src);
        if (!cap) return undefined;
        const raw = cap[0];
        const lang = cap[2]
          ? cap[2].trim().replace(this.rules.inline.anyPunctuation, "$1")
          : cap[2];
        return {
          type: "code",
          raw,
          lang,
          text: stripFenceIndent(raw, cap[3] || ""),
        };
      },
    },
  };
}

/**
 * CommonMark §4.5：围栏后的 info string 只有**第一个词**是语言标识，其余为元数据。
 */
export function normalizeCodeLang(info: string | undefined): string | undefined {
  const lang = info?.trim().split(/\s+/)[0];
  return lang ? lang : undefined;
}

/**
 * 引用标签的字典键：`micromark-util-normalize-identifier` 的规范化结果再转小写。
 *
 * 小写化只是沿用 marked `links` 表的既有键形态 —— marked 自己的行内遮蔽与
 * 「链接不得包含链接」检查（`Lexer.inlineTokens` / `Lexer.linkInText`）直接用**源标签**
 * 去 `Object.hasOwn(links, 源标签)` 查表，键保持小写才能不改变这些既有判定；
 * 大小写折叠本身完全由 `normalizeIdentifier`（先小写再大写的规范形）承担。
 */
function canonicalReferenceKey(label: string): string {
  return normalizeIdentifier(label).toLowerCase();
}

/** marked 默认的块级 `def`：复用 href/title/raw 解析，仅改写标签规范化。 */
const defaultDef = Tokenizer.prototype.def;
/** marked 默认的 `reflink`：复用 `outputLink` 的 token 构造与状态管理。 */
const defaultReflink = Tokenizer.prototype.reflink;

/**
 * CommonMark §4.7 链接引用标签匹配：定义与查询两端统一使用
 * `micromark-util-normalize-identifier`（折叠 Markdown 空白、去首尾空白、做 Unicode
 * 大小写规范化，与 micromark / mdast 参考实现同一函数），而不是 marked 的
 * `toLowerCase()`：后者无法让 `[ẞ]` 匹配 `[SS]: /url`（CM #540），也不能让折叠等价的
 * 不同写法共享「全文首个定义胜出」。
 *
 * 两端都是**确定性规范化查询**（O(1) 字典命中），不做「默认查询失败后扫全表」兜底：
 * - `def`：将登记键 `tag` 设为规范化标识（空白与大小写一次到位）；
 * - `reflink`：用同一函数规范化查询键；命中后把目标别名交给 marked 原实现构造 token
 *   （`outputLink` 负责嵌套链接拒绝、图片/链接分支与 `inlineTokens` 语义）。
 *
 * 首个定义胜出由 marked 的 `blockTokens`（`!this.tokens.links[token.tag]`）按规范化键
 * 天然保持。
 */
export function createReferenceIdentifierTokenizerExtension(): MarkedExtension {
  return {
    tokenizer: {
      def(src: string) {
        const token = defaultDef.call(this, src);
        if (!token) return undefined;
        const cap = this.rules.block.def.exec(src);
        if (!cap) return token;
        return { ...token, tag: canonicalReferenceKey(cap[1] ?? "") };
      },
      reflink(src: string, links: Links) {
        const cap = this.rules.inline.reflink.exec(src) ?? this.rules.inline.nolink.exec(src);
        if (!cap) return undefined;
        const label = cap[2] || cap[1] || "";
        const target = links[canonicalReferenceKey(label)];
        if (!target) return defaultReflink.call(this, src, links);
        // marked 原实现按「折叠空白 + 小写」作查询键；给本次查询一个只含命中项的
        // 作用域字典，避免污染文档级 links，也不依赖原实现的命中路径。
        const linkString = label.replace(this.rules.other.multipleSpaceGlobal, " ");
        const scopedLinks: Links = Object.create(null);
        scopedLinks[linkString.toLowerCase()] = target;
        return defaultReflink.call(this, src, scopedLinks);
      },
    },
  };
}

/**
 * 图片描述（`alt`）的纯文本：按结构化内联 token 递归收集可见文字。
 *
 * CommonMark §6.4：`alt` 是图片描述的纯文本内容 —— 强调 / 删除线 / 链接 / 嵌套图片
 * 只贡献它们的文字，标记符不得进入属性。marked 18 自带的 `TextRenderer.strong/em`
 * 返回的是 `token.text`（内层源写法），嵌套强调会漏出 `*`（实测
 * `![**foo *bar***](/x)` → `alt="foo *bar*"`），所以这里逐层展开结构化 token，
 * 而不是直接取 `image.text`（那是未解析的源写法）。
 */
export function inlineTokensToPlainText(tokens: Token[] | undefined, fallback: string): string {
  if (!tokens || tokens.length === 0) return fallback;
  let text = "";
  for (const token of tokens) {
    switch (token.type) {
      case "br":
      case "checkbox":
        // 换行 / 任务复选框不贡献可见文字（与 marked 的 TextRenderer 一致）。
        break;
      case "strong":
      case "em":
      case "del":
      case "highlight":
      case "link":
      case "image": {
        const nested = token as { tokens?: Token[]; text?: string };
        text += inlineTokensToPlainText(nested.tokens, nested.text ?? "");
        break;
      }
      default:
        text += (token as { text?: string }).text ?? token.raw;
        break;
    }
  }
  return text;
}
