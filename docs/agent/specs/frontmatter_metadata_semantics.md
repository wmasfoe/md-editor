# Frontmatter 语义判定与编辑器 / 导出契约

## 背景

CommonMark 0.31.2 示例 96 的 `---` 开头是**分隔线 + Setext 标题**，不是 YAML 元数据：

```markdown
---
Foo
---
Bar
---
Baz
```

旧实现两层都只按围栏判断：`markdown-fidelity` 返回 raw range（不校验 YAML），`compiler` 用本地正则把文首任意 `---\n…\n---\n` 整块吞掉，导致编辑器显示 Frontmatter 面板、导出只剩 `Bar`/`Baz` 标题，后续 Markdown 也被屏蔽。

## 分层契约

1. **原始围栏范围（不变）**：`@md-editor/markdown-fidelity` 主入口的 `findFrontmatterSourceRange` / `splitFrontmatter` 仍只按行结构返回 `closed` / `unterminated` 的精确 `opening / content / closing / full` 范围，**不解析、不校验、不重排 YAML**。已有调用方与范围契约保持不变。
2. **语义判定（新增专用子入口）**：`@md-editor/markdown-fidelity/frontmatter` 导出 `resolveFrontmatterMetadata` / `isFrontmatterMetadata` / `analyzeFrontmatterYamlContent` / `getFrontmatterDecisionRange`，与编辑器诊断共用同一份 `@lezer/yaml` 解析逻辑。主入口不引用该解析器，避免拖累只用范围/大纲等纯文本能力的消费者。

## 状态判定

| 状态 | 条件 | 编辑器 | 导出 / 渲染 |
| --- | --- | --- | --- |
| `metadata` | `closed` + YAML 无语法错误 + 顶层是 `BlockMapping` / `FlowMapping` 且至少一个**非空键**的 `Pair`（必须有 `:` 分隔符） | 折叠面板，YAML 正文仍可编辑，围栏隐藏 | 作为静态元数据剥离，`frontmatterRaw` 保留原文换行写法 |
| `invalid` | `closed` + 存在显式键证据 + YAML 语法错误 | 保留既有「YAML error」诊断、错误标记与可编辑源码 | 不剥离，按 Markdown 原文渲染 |
| `unterminated` | 缺关闭围栏 + 存在显式键证据（YAML 元数据意图） | 保留既有「Unterminated YAML」诊断与源码 | 不剥离，按 Markdown 原文渲染 |
| `not-metadata` | 有文首 `---` 围栏候选，但为标量 / 序列 / 注释 / 空键映射 / 空块 / 无键的未闭合正文等 | **不产出 frontmatter 记录**，按普通 Markdown 投影（HR / Setext / 标题等） | 按普通 Markdown 渲染 |
| `none` | 文档不以 `---` 围栏候选开头 | 同上 | 按普通 Markdown 渲染 |

- 「显式键证据」= 树中存在带 `Key` 子节点且 key 文本去引号后非空、并且该 `Pair` 含 `:` 分隔符的 `Pair`。`[unclosed` 这类错误恢复产生的伪 `Pair(Key, ⚠)` 没有 `:`，不算证据。
- 空键（`:` / `""`）不算非空键；`title: [unclosed` 有显式键且有错误 → `invalid`。
- **文首映射起始筛查（有界）**：跳过前导空行与 YAML 注释行后，第一条有效行必须是带非空键的映射起始行 —— `key:` / `key: value`（允许键内含冒号，如 `og:image`、`dc:title`）、复杂键 `? key`（后续含 `:`）或流式映射 `{...}`（含 `:`）。URL 行（`https://…` 冒号后是 `/`）、普通正文、序列项 `- key: value`、空键不算起点。命中后才进入 YAML 解析；闭合块由 `@lezer/yaml` 给出权威映射 / 错误诊断。
- **未闭合候选不解析整篇 YAML**：文首命中映射起始即判 `unterminated`（显式键保留编辑器「Unterminated YAML」诊断），普通正文即使后续出现 `Key: value` 也按 Markdown 处理且不跑 YAML。
- 关闭围栏在 EOF（`---\ntitle: End\n---` 无尾随换行）与 CRLF 输入均合法；语义范围坐标基于归一化换行，compiler 剥离时按原文行数重新定位围栏行，`frontmatterRaw` 不被改写。

## 编辑器增量索引

- range-index 只在 `metadata` / `invalid` / `unterminated` 时创建 `frontmatter` 记录并跳过其下的 Lezer Markdown 节点；`not-metadata` 不再屏蔽 HR / Setext / 标题记录。
- `expandFrontmatterPriorityRanges` 使用语义记录态（`closed` / `unterminated` / `null`）比较：
  - 普通 Markdown ↔ 元数据切换时，即使编辑没有落在旧的 4 字符判断区，也会扩展旧/新脏区间，保证旧 Markdown 记录被丢弃、新记录与全量重建一致；
  - 仅当旧/新任一侧是已识别的 `unterminated` frontmatter 时才扩到全文，普通 `---` 开头的 Markdown 继续按局部增量重建，避免整篇重解析。
- `analyzeFrontmatterYaml` 保持编辑器 API（绝对偏移、`frontmatter-unterminated` 诊断、冻结结果），内部只做相对 → 绝对偏移换算，解析与错误钳制/去重/高亮 token 均来自共享子入口。

## 性能约束（每次按键的增量路径）

语义判定引入 `@lezer/yaml` 后，不能把整篇 YAML 解析带进每次按键：

- `resolveFrontmatterMetadata` 只做状态判定：闭合块才解析一次树并计算映射 / 显式 key /
  错误诊断，**不收集也不排序高亮 token**；高亮 token 只在编辑器 `analyzeFrontmatterYaml`
  适配层需要时由 `analyzeFrontmatterYamlContent` 收集。
- 有界文首筛查见上节：`---\nFoo\n---`、`---\n# Heading`、URL / 普通正文即使后续出现
  `Key: value` 都直接判 `not-metadata`，不跑 YAML；未闭合候选完全不解析整篇 YAML。
- `expandFrontmatterPriorityRanges` 不解析旧文档：旧记录态直接取上一次索引的 `frontmatter`
  记录；编辑未触达 `getFrontmatterDecisionRange(oldSource)` 且围栏状态未变时复用上次判定：
  闭合 / 无候选直接 `preserveFrontmatterRecord`（`mapRecord` 复用旧记录、build 跳过解析），
  未闭合候选按上次 kind 构造等价轻量判定（build 只重建覆盖全文的记录，不扩整篇脏区间）。
- 其余增量场景只解析一次新文档，并把 `newResolution` 传给同一次 `buildMarkdownRangeIndex`
  复用，不再二次解析。
- **顺序约束**：`expandFrontmatterPriorityRanges` 必须在 `oldDirty → newDirty` 映射**之前**
  调用 —— 文首插入空格使围栏失效、Undo 恢复时，expand 扩出的旧坐标脏区间必须再映射进
  newDirty，否则新坐标下的 Markdown 记录会漏重建。

## 已知分歧（历史原始围栏 API，未在本契约内迁移）

以下历史公开 API 仍保持原始围栏口径（不解析 YAML），与本语义判定不同；它们当前在仓库内
没有生产调用方，仅保留原合同以免破坏外部兼容：

- `@md-editor/markdown-fidelity` 的 `rewriteRawBlocksForPreview` 仍用原始 `---` 围栏正则把
  文首块改写为托管 yaml 围栏；
- `@md-editor/core` 的 `collectRawFragments` 仍按原始 `---` 围栏收集 frontmatter 切片。

新的渲染 / 预览 / 导出路径必须使用 `@md-editor/markdown-fidelity/frontmatter` 的语义判定，
不要调用这两条历史路径来判断 frontmatter。

## 验证点

- `packages/markdown-fidelity/tests/frontmatter-metadata.test.ts`：raw 合同不变、状态矩阵、CRLF / EOF、`og:image` / `dc:title` 等含冒号键与错误诊断、URL / 普通正文不误判、文首 decision range、相对 token 与诊断、伪 key。
- `packages/editor/tests/markdown/range-index.test.ts`：语义记录、关闭围栏 EOF、无效 / 未闭合记录、普通 Markdown ↔ 元数据 ↔ 普通 Markdown 增量与全量一致、元数据 ↔ 无效往返、文首插空格 / 恢复与真实 metadata 转换增量等于全量、普通 Markdown → 未闭合 keyed YAML、未闭合 keyed YAML 补关闭围栏后恢复后续 Markdown 记录、闭合块尾部编辑复用旧记录、失焦事务（清 `typedBoundary`）不改记录。
- `packages/editor/tests/wysiwyg/frontmatter-projection.test.ts`：`--- / Foo / ---` 无 frontmatter 装饰、输入编辑 + 失焦后面板保持。
- `packages/compiler/tests/commonmark-block-export.test.ts`：CM #96 完整 HTML、有效元数据（LF / CRLF / EOF）剥离、无效 / 未闭合 / 标量 / 序列留下原文。
