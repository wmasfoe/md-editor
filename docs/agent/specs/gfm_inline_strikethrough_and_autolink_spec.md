# GFM 删除线与扩展自动链接规范（§6.5 删除线 / §6.9 自动链接扩展）

用途：记录 GFM 0.29-gfm 行内规范在本仓库两个引擎（lezer 语法树 / marked 静态渲染）上的落点、
不可变量与已知分歧。**改动删除线定界符解析、裸 `mailto:` / `xmpp:` 自动链接或自动链接投影前先读本文件。**

规范来源：<https://github.github.com/gfm/#strikethrough-extension->（#491–493）、
<https://github.github.com/gfm/#autolinks-extension->（#622–635）。

---

## 1. 删除线（GFM §6.5）

| 规则 | 规范样例 | 约定 |
| --- | --- | --- |
| 一或两个波浪号的**匹配**配对 | #491 | `~there~` 与 `~~Hi~~` 都转 `<del>`；长度必须相等（`~a~~b~` 不是一对） |
| 段落边界 | #492 | 跨段不解析 |
| 三个及以上波浪号 | #493 | 整段保持字面文本（`~~~not~~~` 不产生删除线） |

参考实现：cmark-gfm `extensions/strikethrough.c`（`delims == 1 || delims == 2` 才 push 定界符；
`insert()` 校验 opener / closer 长度相等）。

### 1.1 两个引擎的落点

| 引擎 | 落点 | 实现要点 |
| --- | --- | --- |
| lezer（编辑器） | `packages/plugin-sdk/src/cjk-flanking.ts` → `cjkFriendlyStrikethroughMarkdownExtension` | 按名替换 GFM `Strikethrough` 解析器；只在波浪号 run 起点判定、run 长度 ≥3 直接 `-1`；**单 / 双波浪号用两个不同的 `DelimiterType` 对象**（lezer 的 `resolveMarkers` 只按类型身份配对，不看长度） |
| marked（导出 / 移动端阅读器 / QuickLook） | `packages/compiler/src/parser/tokenizer.ts` 的 `marked-cjk-friendly` `del` 覆盖 | 上游已同时支持 `~` 与 `~~` 且比较长度；本仓库只补 **HTML marker 回显**（见下） |
| 静态 HTML marker | `packages/compiler/src/emitter/html-emitter.ts` | `cm-md-marker--strikethrough` 的文本取 `token.raw` 开头真实波浪号 run（`~` 或 `~~`），不得写死 `~~` |

保留项（不得回归）：CJK 双波浪号邻接（`中~~「删除」~~文`）、中文标点 flanking 放宽、
`_` / `__` 词内限制、`~~~` 围栏代码块语义。这些属 [CJK 友好强调规范](./cjk_friendly_emphasis_spec.md)。

> 顺带修复（同一解析器）：lezer 内置 `Strikethrough` 在逐字符重试下会把 `~~~not~~~`
> 的中间两个 `~` 配成 `~~not~~`。只在 run 起点判定 + 拒绝 ≥3 run 后该缺陷消失。

## 2. 扩展自动链接（GFM §6.9）

### 2.1 裸 `mailto:` / `xmpp:`（样例 #633–635）

| 规则 | 约定 |
| --- | --- |
| 协议 | 仅小写 `mailto:` 与 `xmpp:`（`xmpp:` 可带 `/resource`） |
| 邮箱 | local `[A-Za-z0-9._+-]+` + `@` + domain（`[A-Za-z0-9_-]`，`.` 分隔，**至少一个句点**） |
| 末尾边界 | 末尾 `.` 不计入；末尾 `-` / `_` 整段不成立（#633）；`mailto:…/` 的 `/` 在链接外 |
| xmpp 资源段 | `/` + `[A-Za-z0-9@.]+`（#634）；再出现 `/` 即止（#635 `xmpp:…/txt/bin` 只链到 `/txt`） |
| 目的地 | 链接文本本身（协议前缀已是完整 scheme，**不再**补 `mailto:`；不得从 `@` 截断成裸邮箱） |

落点：`packages/compiler/src/parser/gfm-autolink.ts`（`gfmProtocolAutolinkExtension`，marked inline
extension，独立于 marked 自带的 `url` tokenizer），在 `tokenizer.ts` 的 `createMarkedLexer()` 里
`marked.use(...)` 挂载。

编辑器侧由 `@lezer/markdown` 的 GFM `Autolink` 提供（`M1_MARKDOWN_EXTENSIONS` 的 `GFM` 里），
同一批样例的范围与 marked 一致；**未改动 lezer 内置 Autolink**。

### 2.1.1 目的地补全（编辑器投影）

编辑器语法树里裸自动链接只留下链接**文本**（没有 scheme）。`linkDestinationFromRecord`
对 `kind: "autolink"` 的记录按 GFM §6.9 补全目的地：

| 链接文本形态 | 目的地 |
| --- | --- |
| `www.…` | `http://` + 原文本（规范：The scheme http will be inserted automatically） |
| 裸邮箱（含 `@` 且无 scheme） | `mailto:` + 原文本 |
| 已有 scheme（`http(s):` / `mailto:` / `xmpp:`） | 原文本 |
| 显式链接 `[label](dest)` | 原样（**不**补全） |

不补全的话，`<a href="www.commonmark.org">` 与 `window.open("www.commonmark.org")` 会被浏览器按
**当前站点的相对路径**解析，与静态导出的 `http://…` 不一致（浏览器断言见
`apps/desktop/e2e/codemirror-gfm-inline-conformance.spec.ts`）。

### 2.1.2 末尾连续 `.`（统一规则）

GFM / cmark-gfm `autolink_delim` 口径：自动链接末尾连续的 `.` **全部**不计入链接。
- 导出（marked）：邮箱与协议候选由 `gfm-autolink.ts` 裁剪；xmpp 资源段末尾的 `.` 同样裁剪。
- 编辑器：`@lezer/markdown` 的邮箱分支只裁一个结尾点（`mailto:a@b.c..` 的 URL 节点落在
  `mailto:a@b.c.`）。`resolveRecordFullRange()` 对裸 `URL` 节点的**记录范围**补齐同一规则，
  并由 `clampRangeTo()` 把 `contentRange` 与 `segments` 一并收敛到记录范围内（记录不变量
  `contentRange ⊆ fullRange`）—— 否则链接标签会多带一个尾点（`contentRange.to > fullRange.to`）。
  语法树节点层仍会多含一个点（第三方核心缺口，见 §4）。

**xmpp 资源段只剩尾点**（`xmpp:foo@bar.baz/.`）：按 cmark 的扫描顺序，`/` 已算进邮箱文本，
`autolink_delim` 只裁尾部 `.` ⇒ 链接停在 `xmpp:foo@bar.baz/`（`/` 在链接**内**）。
而没有资源字符的 `xmpp:foo@bar.baz/` 的 `/` 在链接**外**。两者与编辑区 lezer 一致，
用例锁定在 `packages/compiler/tests/gfm-inline-conformance.test.ts` 最后一组。

### 2.2 不二次 linkify

- 显式链接 / 图片文本（`[mailto:…](url)`、`![…](url)`）：marked 扩展的 tokenizer 必须检查
  `this.lexer.state.inLink`（与 marked 自带 `url` 同口径），否则产出嵌套 `<a>`。
- 行内代码 / 围栏代码：解析器层面本就隔离。
- 转义：`mailto\:foo@bar.baz` 的 `\:` 吃掉协议冒号，只剩裸邮箱自动链接；
  `\mailto:foo@bar.baz` 里 `\m` 不是转义（`m` 非 ASCII 标点），仍是协议自动链接。
- **无效协议候选必须整段吃掉**：`mailto:user@host.com-` / `xmpp:user@host.name_` /
  `mailto:a@b.c._` 按 #632/#633 整段不成立，但若扩展直接返回 `undefined`，marked 内置 `url` 的
  邮箱分支会从 `@` 二次匹配并回溯，把 `user@host.com-` 截成 `user@host.co`（甚至给 `xmpp:`
  配上 `mailto:` 目的地）。所以 `gfm-autolink.ts` 对「协议 + 邮箱形状但不合法收尾」的候选
  产出等长的 `text` token（与编辑区 lezer 对这些输入不产生 URL 节点一致）。

### 2.3 与可点击安全策略的边界（不合并）

语法/投影只决定**范围与目的地**；「能不能点开」由宿主协议白名单单独决定
（`isSafeLinkTarget`：仅 `http` / `https` / `mailto` 与相对路径，见
[编辑器交互契约规范](./editor_interaction_tab_and_links_spec.md)）。

因此 `xmpp:` 在编辑器里是可识别的 autolink 记录（有 `.cm-md-link`），但**没有 `<a href>`、不可直接打开**；
**不得**为了「能点」而给白名单加协议。`mailto:` 在本白名单内，编辑器会渲染 `<a href="mailto:…">`。

### 2.4 删除线格式化命令

`toggleStrikethrough` 仍需识别并解包单波浪号写法：`toggleInlineMarkup("~~", { alternateDelimiters: ["~"] })`。
否则选中 `~text~` 再按一次会被包成 `~~~text~~~`（#493 三个以上不转换，删除线直接消失）。
包裹时仍输出主写法 `~~`；检测时长的定界符优先（`~~` 先于 `~`）。

移动端原生工具栏（`apps/mobile/core/src/lib/strikethrough-toggle.ts`）复用**同一套语义**：
选中全文或仅选中内部文本时解包 `~…~` / `~~…~~`，否则用 `~~` 包裹；空选区保持原命令行为（插入 `~~~~`）。

### 2.5 删除线的转义与 run 起点

波浪号 run 的「起点」判定必须排除**被转义的** `~`：`\~~~a~~` 里第一个 `~` 属于 `\~` 转义，
后面的 `~~a~~` 是独立合法 run（同理 `\~~a~` → `~a~`）。判定按反斜杠奇偶（奇数 ⇒ 已转义），
不得只看前一个字符是不是 `~`。

## 3. 验证矩阵（改这块必须重跑）

1. `packages/editor/tests/markdown/gfm-inline-conformance.test.ts` —— lezer 侧的 #491–493、#622–635
   与不二次 linkify。
2. `packages/compiler/tests/gfm-inline-conformance.test.ts` —— marked 侧同一批样例的语义 HTML
   （`includeMarkers: false`）与 `compileToTokens` 的 `{ raw, href }` token 覆盖。
3. 已有回归：`packages/editor/tests/markdown/cjk-friendly-emphasis.test.ts`、
   `packages/compiler/tests/cjk-emphasis.test.ts`、`packages/compiler/tests/render-html.test.ts`。
4. 浏览器实测（Playwright，Chromium + WebKit）：编辑器内 `.cm-md-strikethrough` 的 `line-through`
   范围、`~~~not~~~` 不被划掉、`a[href]` 与目的地。

## 4. 已知分歧与限制（记录，不掩盖）

| 项 | 现状 | 原因 |
| --- | --- | --- |
| 协议前置边界 | 编辑器按 `prev !== \w` 判定；marked 自带 `www.` / `http(s)://` 的 `url` 无边界检查（`xwww.a.com` 在导出里仍会链） | 既有实现差异，本次只让**裸协议**自动链接按 `prev !== \w` 与编辑器对齐 |
| 末尾连续多个 `.`（语法树节点） | 记录 / href / 可视范围与静态导出已统一（全部裁剪）；但 `@lezer/markdown` 的 `URL` 节点本身仍只少一个点（`mailto:a@b.c..` 的节点是 `mailto:a@b.c.`） | `@lezer/markdown` 的 `autolinkEmailEnd` 只裁一个点；要改节点层必须替换内置 `Autolink`（第三方 parser 核心），待定 |
| 裸邮箱（无协议）末尾 `-` / `_` | 导出 marked 内置 `url` 会回溯截断（`foo@bar.com-` → `foo@bar.co`）；编辑区不链 | 既有 marked 邮箱正则行为，本次只封掉裸协议候选的回退，未改裸邮箱 |
| `~a~~b~` / `~~a~b~~` 等混合长度 | 两引擎一致（外层配对、内层字面），但与 cmark-gfm 的 `goto done` 路径未必逐一相同 | 规范只给 #491–493，未定义混合长度；以两引擎一致优先 |

> 最小实测（提供给协调人决断是否改第三方 parser 核心）：
> `mailto:a@b.c..` 在编辑器的 `URL` 节点文本为 `mailto:a@b.c.`（`urlSpans()` 用例锁定），
> 而 `autolinkRecordTexts()` 与静态导出均为 `mailto:a@b.c`；同一差异也存在于裸邮箱
> `foo@bar.com..`（节点 `foo@bar.com.`，记录/导出 `foo@bar.com`）。
