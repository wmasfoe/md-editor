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
2. **语义判定（新增专用子入口）**：`@md-editor/markdown-fidelity/frontmatter` 导出 `resolveFrontmatterMetadata` / `isFrontmatterMetadata` / `analyzeFrontmatterYamlContent`，与编辑器诊断共用同一份 `@lezer/yaml` 解析逻辑。主入口不引用该解析器，避免拖累只用范围/大纲等纯文本能力的消费者。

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
- 关闭围栏在 EOF（`---\ntitle: End\n---` 无尾随换行）与 CRLF 输入均合法；语义范围坐标基于归一化换行，compiler 剥离时按原文行数重新定位围栏行，`frontmatterRaw` 不被改写。

## 编辑器增量索引

- range-index 只在 `metadata` / `invalid` / `unterminated` 时创建 `frontmatter` 记录并跳过其下的 Lezer Markdown 节点；`not-metadata` 不再屏蔽 HR / Setext / 标题记录。
- `expandFrontmatterPriorityRanges` 使用语义记录态（`closed` / `unterminated` / `null`）比较：
  - 普通 Markdown ↔ 元数据切换时，即使编辑没有落在旧的 4 字符判断区，也会扩展旧/新脏区间，保证旧 Markdown 记录被丢弃、新记录与全量重建一致；
  - 仅当旧/新任一侧是已识别的 `unterminated` frontmatter 时才扩到全文，普通 `---` 开头的 Markdown 继续按局部增量重建，避免整篇重解析。
- `analyzeFrontmatterYaml` 保持编辑器 API（绝对偏移、`frontmatter-unterminated` 诊断、冻结结果），内部只做相对 → 绝对偏移换算，解析与错误钳制/去重/高亮 token 均来自共享子入口。

## 验证点

- `packages/markdown-fidelity/tests/frontmatter-metadata.test.ts`：raw 合同不变、状态矩阵、CRLF / EOF、相对 token 与诊断、伪 key、预览改写门禁。
- `packages/editor/tests/markdown/range-index.test.ts`：语义记录、关闭围栏 EOF、无效 / 未闭合记录、普通 Markdown ↔ 元数据 ↔ 普通 Markdown 增量与全量一致、元数据 ↔ 无效往返、失焦事务（清 `typedBoundary`）不改记录。
- `packages/editor/tests/wysiwyg/frontmatter-projection.test.ts`：`--- / Foo / ---` 无 frontmatter 装饰、输入编辑 + 失焦后面板保持。
- `packages/compiler/tests/commonmark-block-export.test.ts`：CM #96 完整 HTML、有效元数据（LF / CRLF / EOF）剥离、无效 / 未闭合 / 标量 / 序列留下原文。
