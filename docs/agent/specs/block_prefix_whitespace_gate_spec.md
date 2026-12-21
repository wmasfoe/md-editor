# 块级前缀空白门控与分割线离开行渲染规范

> 状态：2026-11 起生效。改动 `list-projection.ts` / `inline-heading.ts` / `link-projection.ts` /
> `block-marker-backspace.ts` 或任何块级 marker 的投影、受保护范围、退格命令之前必读。

## 为什么需要这份规范

CommonMark 会把**行尾无空格的裸符号**也解析成容器节点：

| 源码 | Lezer 节点 | 用户真实意图 |
| --- | --- | --- |
| `-` / `+` / `*` | `ListItem`（空项） | 正在敲列表符号，还没敲空格 |
| `1.` / `1)` | `ListItem`（空项） | 同上（有序） |
| `>` | `Blockquote`（空引用） | 正在敲引用符号 |
| `#` / `##` | `ATXHeading` | 正在敲标题前缀 |

旧实现只要看到节点就投影，导致三类实测缺陷：

1. 刚敲 `-` 立刻变成 `•`，再敲 `123` 变成 `-123` 又失去列表渲染（视觉反复横跳）；
2. `@codemirror/lang-markdown` 的 `deleteMarkupBackward` 内部正则要求 marker 后至少一个
   ASCII 空格才接管，裸符号落回默认 Backspace，又被 `wysiwygChangeProtection` 拒绝
   ⇒ **彻底删不掉**；
3. 敲 `#` 整行瞬间放大，再敲 `#tag` 又缩回。

**结论：投影的前提是「marker 后紧跟空格/Tab」**，而不是「解析器认出了容器节点」。

## 1. 列表与引用（`projections/list-projection.ts`）

统一判定函数 `isProjectedBlockMarker`，由 `buildBlockLayoutDecorations`、
`buildBlockAtomicRanges`、`getBlockProtectedRanges` **共同调用**——视觉、原子范围、
受保护范围必须 100% 一致，任何一处漏用都会重新制造「看得见删不掉」。

- 无序/有序列表（`-` `+` `*` `1.` `1)`）：严格保持空白门控——仅当 `marker.to < lineEnd`
  且 `marker.to` 处是空格/Tab 时投影；裸 `-` / `1.` 仍是普通可编辑文本。
- 引用（`>`，CommonMark 0.31.2 例 229 / GFM 例 207）：
  - 已有文档、导入、粘贴的原始 Markdown 中，**已解析且真实有效**的 quote marker
    即使没有尾随空格（`>123`、`>中文`、`>>nested`、`- >123` 等）也按其结构投影
    （隐藏 `>` marker、挂 `cm-md-block-line--quote`、进 atomic / protected range）。
    投影是只读展示：加载、切模式、仅移动光标、保存或编辑无关行都不改写源码；
    编辑已有引用中的文字也不自动格式化旧前缀。
  - 单行裸 `>`（record 无可见正文）仍不投影，保留占位裸标记约定；
    转义 `\>123`、普通正文 `5>3`、代码/行内代码/缩进代码、HTML 等按原解析处理。
  - 多行引用中 `>` 后只剩空白的纯空分隔行仍隐藏（如 `> 第一段\n>\n> 第二段`）。
  - CommonMark 合法省略 `>` marker（全部或部分）的 lazy continuation（如 `> alpha\nbeta`、
    `> > alpha\n> beta`）以 `range-index` 已解析 quote 容器归属与深度为准，投影在同一引用
    左边线上（`cm-md-block-line--quote`），**只补行级装饰、不改写原始字节**；嵌套取当前层
    实际引用前缀。引用内嵌列表以更内层列表结构为准，不拦有序/任务列表继续。
  - 引用行末与行中的普通 Enter 统一交给 `blockquote-enter.ts` 的引用分段规划，续行（显式
    续行或 lazy continuation）不再由普通续行命令抢先只续一行：按当前解析深度前缀插入
    「空引用分隔行 + 新引用段前缀」（`> alpha\nbeta` / `> alpha\n> beta` 在 beta 末尾
    Enter 都得到原前两行 + `>` 分隔行 + `> ` 新段，嵌套用 `> >`）；lazy 续行行首拆行复用
    原换行、不额外制造空行；选区替换与 Undo/Backspace、空行退出、源码模式与 IME 守卫沿用
    既有契约，硬换行边界 Enter 同口径分段，旧文档无空格引用保留原 marker 形状。
  - Enter 的归属按**最内层实际编辑容器**决定：列表项内嵌引用（`- > alpha`、`1. > alpha`、
    列表续行显式 `> beta` 或省略前缀 lazy 续行、嵌套列表/外嵌引用链）统一使用引用分段规划，
    前缀取完整容器链（列表正文缩进 + 当前引用深度 marker，如 `- > alpha` →
    `- > alpha\n  >\n  > `、`10. > alpha` → 四空格缩进、`> - > alpha` → `>   >`），
    在选区/行中/行末都产生同列表项、同引用内的新段（HTML 为单个 `<li>` 内单个
    `<blockquote>` 的两个 `<p>`）；最内层为列表时（`> - alpha`、列表内更深列表等）仍保留
    既有列表同级续项/退出，不被引用分段拦截。
  - 用户在 WYSIWYG 普通可编辑文本中**本次直接键入**、尚未按 Enter 提交的引用前缀由
    `editing/quote-prefix-input.ts` 的 `pendingQuotePrefixField` 记录：未提交前无空格行
    （`>123`、`>中文`、`>>nested`）保持不投影的待输入手感；按 `> ` 加空格仍即时投影。
    按 Enter 提交时由 `blockquote-enter.ts` 的 `handlePendingQuoteEnter` 在**同一事务**给
    每个新无空格 marker 补一个 ASCII 空格（`>123` → `> 123`，`>>nested` → `> > nested`，
    不扁平化、保留已有空格/Tab/缩进），随后执行既有非空引用 Enter（`\n>\n> `）；
    撤销精确恢复原 marker 与光标。裸 `>` 加 Enter 保持原门控（`>\n\n`）；源码模式保留
    原输；从磁盘、替换文档、粘贴、切模式、撤销重做得到的 marker 不会建立 pending 记录。
- 任务列表（`task`）：保持既有逻辑（外层列表项已通过门控，checkbox 自身始终投影）。
- GFM Alert（`> [!NOTE]`）：首行警示框标题投影不变；后续行按上述引用规则处理，
  没有显式 marker 的懒续行仍属于警示框正文（保留行装饰）。

## 2. ATX 标题（`projections/inline-heading.ts`）

`buildHeadingLayoutDecorations(record, active, compositionGuardRanges, state?)`：

- 传入 `state` 时，`heading-atx` 要求 `markerRanges[0]` 后紧跟空格/Tab，否则返回 `[]`
  （不套 `.cm-md-heading--level-N`、不隐藏前缀）。
- `state` 可选是为了不破坏既有单测调用；`state/decorations.ts` 始终传入 `state`。
- `heading-setext` 不受此门控影响。

## 3. 分割线（`projections/link-projection.ts` + `state/projection-field.ts`）

属主口径：敲满 `---` / `***` / `___` 时**不抢跑**成 `<hr>`。

- 折叠光标落在 `record.lineRange`（整行，含行首缩进与行尾空格）内且**未**处于整块
  原子选中态 ⇒ 显示普通源码，不产出 widget 装饰，也不建 `thematic-break-atomic`
  （`isThematicBreakSourceShown`，layout 与 atomic 两侧共用）。
- 光标离开该行 ⇒ 立即渲染 `<hr>` 并恢复 atomic range。
- 整块原子选中（`selectedAtomIds.includes(record.id)`）⇒ 继续渲染选中态 `<hr>`
  （`.cm-md-thematic-break-widget--selected`），一次 Backspace/Delete 整条删除。
- **增量重算契约**：`lineRange` 比 `fullRange` 宽，光标落在缩进区时记录不在
  `index.overlapping()` 候选里，`activeSyntaxIds` 不会翻转。因此
  `collectThematicBreakWindowDeltaIds`（`state/ranges.ts`）在**选区事务**里比较光标
  前后是否处于同一分割线的源码窗口，把翻转的记录并入 `changedIds`。文档变更路径由
  记录 id 变化自然重建装饰（不要在这里加全量扫描）。

## 4. 已渲染 marker 的 Backspace 兜底（`editing/block-marker-backspace.ts`）

`deleteListMarkupBackward` 在缩进降级之后调用
`deleteProjectedBlockMarkerBackward(target, runOfficial)`，三态返回：

| 结果 | 含义 | 调用方行为 |
| --- | --- | --- |
| `handled` | 已删除 | 返回 `true` |
| `abort` | 多光标里只有部分命中 | 返回 `false`（不做部分删除） |
| `pass` | 未命中 | 继续走官方 `deleteMarkupBackward` |

判定依据是**投影层实际渲染的受保护范围**（`getBlockProtectedRanges`），因此与视觉、
原子范围共用同一事实来源。删除策略：

- 空格分隔 ⇒ 优先交官方命令（首项直接删空，多列表第 2 项退为续行缩进
  `"  "`，与 Typora/CM6 习惯一致，既有断言保持不变）；
- Tab 分隔（`-\t`、`1.\t`、`>\t`）或官方返回 `false` ⇒ 在
  `authorizeWysiwygProtectedChange` 事务里一次性删除 marker 替换范围，光标落在
  `marker.from`。**绝不允许落回默认 Backspace**，否则会被保护层拒绝而卡死。

## 验收清单

- 裸 `-` `+` `*` `1.` `1)` `>` `#` `##`：无 layout/atomic 装饰、
  `protectedRanges` 为空、Backspace 正常删字。
- 既有 `>123` / `>中文` / `>>nested` / `- >123`：按引用投影且保存字节不变；
  本次新键入 `>123` 在 Enter 前不投影，Enter 后保存为 `> 123\n>\n> `。
- 敲出空格/Tab 后立即投影，且 `protectedRanges` 非空。
- 多行引用 `> a\n>\n> b` 的中间空 `>` 行仍隐藏。
- 合法 lazy continuation `> alpha\nbeta` / `> > alpha\n> beta`：续行有同一引用左边线且源码
  字节不变；行末真实 Enter 生成解析深度前缀的分隔行与新段（嵌套 `> >`），保存重开后
  DOM 边线保持，HTML 为一个 `<blockquote>` 内两个 `<p>`；引用内有序/任务列表正常继续。
- 列表项内嵌引用 `- > alpha`、`1. > alpha`、`10. > alpha`、`- > alpha\nbeta`、
  `- parent\n  - > alpha`：真实 Enter 在列表正文缩进下生成空引用标记与新引用段，保存重开
  与 HTML 归属保持同一列表项内同一引用两个 `<p>`；最内层为列表的 `> -`/更深列表继续按
  列表路径执行。
- `---` / `***` / `___`：光标在该行内为源码（可继续敲 `----`、Enter、Backspace），
  移出后立即 `<hr>`，原子选中态仍为选中态 `<hr>`，缩进区内同样算「在该行」。
- 回归测试：`packages/editor/tests/wysiwyg/block-prefix-gate.test.ts`。
