# WYSIWYG Enter / Shift+Enter 块级语义规范

> 状态：生效。实现：`packages/editor/src/wysiwyg/editing/enter-semantics.ts`，键位接线在
> `packages/editor/src/wysiwyg/editing/markdown-commands.ts`，表格单元格在
> `packages/editor/src/wysiwyg/widgets/table/{table-widget,dom,commit}.ts`。
>
> 改动这条链之前先读本规范；验收命令与证据见文末。

## 用途

把「正文 / 引用 / 列表 / 任务 / 标题 / 表格 / 代码 / 专有块」的 Enter 与 Shift+Enter 收敛成**一套**
可验证的源码语义：每一次按键产生的 Markdown 必须能被 CommonMark / GFM 解析成用户看到的结构，
并且**一次按键一个事务**（一次撤销整体回退）。

统一前的状态（基线 `49dd5610`）有三类偏差：

1. 段落行末 Enter 只写一个换行 ⇒ 仍是同一段落（软换行），源码与所见不符；
2. 引用空段退出后直接键入正文，会被 CommonMark 当作引用的 **lazy continuation**，第三次 Enter
   又写出 `>`（原排查点：`handleBlockquoteEnter` + `virtual-trailing-line.ts` 的物化）；
3. 列表续行只支持行末，且新项插在当前行后 ⇒ 原项的子列表会被挪给新的空项。

## 一、语义总表

| 场景 | Enter | Shift+Enter |
| --- | --- | --- |
| 普通正文（非空段） | 两个段落：`甲` / 空行 / `乙` | 同段软换行：`甲` / `乙`（**不追加** `<br>`、行尾空格） |
| 普通正文（空行 / 文档末尾） | 增加一个空行，光标落到新空行 | 同 Enter（空行上软换行 = 新增空行） |
| 引用内非空段 | 同引用新段：`> 甲` / `>` / `> 乙` | 同引用同段软换行：`> 甲` / `> 乙` |
| 引用内空行（引用末尾） | 退出一层（见 §二.2） | 同 Enter |
| 引用内空行（引用中部） | 再补一行引用空行 | 同 Enter |
| 列表 / 任务项（非空） | 同级新项（插在该项**子树之后**） | 同一项内软换行（缩进到真正内容起始列） |
| 空列表项 | 退出一级（见 §二.3） | 同一项内软换行 |
| ATX 标题 | 结束标题，进入正文（`# 甲` / `乙`） | 同 Enter（ATX 不能承载物理换行；不写 `<br>`） |
| Setext 标题（内容行内） | 尾文本移到下划线之后成为正文段 | 标题内容行的软换行（`甲` / `乙` / `====`） |
| Setext 标题（末行末尾） | 结束标题，光标落到正文行（文末时直接补齐分隔空行） | 同 Enter |
| 围栏 / 缩进代码 | 字面换行（交给 `code-block-commands.ts`，保留自动缩进） | 字面换行 |
| 表格单元格 | 同列下一已有单元格；末行退出表格并新建段落（既有行为） | 单元格内联 `<br>`（源码保持一条物理行） |
| HTML / MDX / Frontmatter / 脚注 / 分隔线 | 不接管（保护既有专用键与源码展开态） | 同 Enter |
| 源码模式 | 原生字面换行 | 原生字面换行 |
| IME 组合中 | 不接管（输入法优先） | 不接管 |

不可分段 / 由专有命令接管的块由 range-index 记录判定：
`frontmatter`、`deferred-code`、`table`/`deferred-table`、`html`、`mdx-jsx`、`directive`、
`block-math`、`thematic-break`、`raw-fallback`、`footnote`。

## 二、关键结构契约（源码必须合法）

### 1. 正文段落：一个空行 = 两次换行

`甲` 行末 Enter ⇒ `甲\n\n`（光标在新行）。这不是「多写一个空行」，而是 CommonMark
`paragraph` 的块分隔：单换行会被解析成同一段落的 soft line break（CommonMark 0.31.2
[#paragraphs](https://spec.commonmark.org/0.31.2/#paragraphs)）。Shift+Enter 才是软换行
（[#soft-line-breaks](https://spec.commonmark.org/0.31.2/#soft-line-breaks)），源码只写一个 `\n`，
不写行尾双空格 / `<br>`（Typora 默认同样是「编辑视图保留、导出忽略」）。

### 2. 退出引用：按需留出前后分隔

- `> 甲` 后写 `乙` 会被解析成同一引用段落（lazy continuation）；退出到顶层时必须至少留一条空行。
- **文末退出**：`> 甲` + Enter + Enter ⇒ `> 甲\n\n`，光标在文末空行；键入 `乙` ⇒ `> 甲\n\n乙`。
- **两段之间退出**（引用后已有正文）：例如 `开头段落\n\n> 引用文字\n\n后续正文。\n`，退出后是
  `> 引用文字\n\n\n\n后续正文。`（上方新增一条分隔 + 光标行 + 原有分隔被复用为下方分隔），
  键入 `乙` ⇒ `> 引用文字\n\n乙\n\n后续正文。`：`乙` 与 `后续正文` 是两个独立段落
  （测试用 mdast 解析根级 children 双重断言），随后 Enter + `丙` 也是独立段。
  这是 Q3 的契约：**光标行前后都按实际解析留必要分隔**；旧分隔被复用、旧正文字节保持原样，
  不叠出无内容的第二条分隔。
- **只回收本次生成的空引用行**：退出时向前清理的是「本行正在退出的空段 + 状态字段里标记为
  本次 Enter 生成的分隔行」；用户手写的 `>` 空行、旧文档里本来就有的空行一律保留
  （不按 `>` 形状猜）。
- 外层仍是引用时只退一层：`> > 甲` / Enter / Enter ⇒ `> > 甲\n>\n> `（gap 行属于外层引用，
  gap 行与 `> ` 行都带外层竖线；再 Enter 才退出外层）。
- **外层引用内还有后续正文时**（同层 `>` 不能当顶层新引用）：优先保留下面已有的 marker-only
  分隔行**完整原行**，只在光标行上方缺分隔时补一条 `>`；光标行下方按**外层上下文**探测
  （`外层 prefix + x\n + 紧邻后文最多三行`，看包含 x 的 Paragraph/Setext 是否延展）决定是否
  再补一条 `>`。例：`> > 甲\n>\n> 后续。` 与 `> > 甲\n> 后续。` 在甲后 Enter×2 + 乙 都得到
  `> > 甲\n>\n> 乙\n>\n> 后续。`（外层 Blockquote 内依次是 Paragraph、Paragraph）；后文是
  ATX 标题 / 列表 / 围栏 / 内层引用时它们自带结构，不再补下方分隔。不得把外层前缀拼到已有
  `>` 上，也不得用裸空行拆断外层引用。
- 引用中部（后面还有同引用内容行）的空行 Enter 只再加一行引用空行，不退出（否则会把引用切成两段）。
- 整篇只有一行空引用段（`> `）时撤销不写换行：结果为空文档、光标回到 0
  （`> \n` 这类已有换行则保留该换行）。

### 3. 空列表项退出

- 嵌套项：退到**父级列表**的空项（有序按父项编号 +1），保留外层前缀：
  `- 甲\n  - 乙\n  - ` ⇒ `- 甲\n  - 乙\n- `。
- 顶层项：删掉 marker，留必要空行，避免随后正文被解析为列表延续：
  `- 甲\n- ` ⇒ `- 甲\n\n`；键入 `乙` ⇒ `- 甲\n\n乙`。
- 行尾已有空行时：复用该空行的换行，光标另起一行，不叠分隔。
- 紧跟普通正文段（无 marker）时：光标行下面再留一条分隔，避免键入的正文与后续段落合并；
  紧跟列表 / 引用 / 标题 / 围栏 / 表格等自带结构的块时只留上方分隔（不一律加多行）。
- 全文只有一行空项（`- `）时删成空文档、光标 0，不额外写换行。
- 引用内列表：`> - 甲\n> - ` ⇒ `> - 甲\n>\n> `（`>` 空行隔开列表与后续引用段）。

### 4. 项内软换行按「真正内容起始列」缩进

续行缩进由容器内容节点在语法树里的位置换算成**视觉列**（tab 展开到 4 列栅格），
不是按 marker 字符数猜。覆盖：

| 源 | Shift+Enter 后 |
| --- | --- |
| `- 甲` | `- 甲\n  乙` |
| `9. 甲` | `9. 甲\n   乙` |
| `10. 甲` | `10. 甲\n    乙` |
| `- [ ] 甲` | `- [ ] 甲\n      乙` |
| `-\t甲` | `-\t甲\n    乙`（tab 占 4 列） |
| `> - 甲` | `> - 甲\n>   乙` |
| `- > 甲` | `- > 甲\n  > 乙` |

### 5. 新同级项的插入位置与编号

- 新项插在**该项子树的末尾**：`- 甲\n  - 子` 行末 Enter ⇒ `- 甲\n  - 子\n- `，
  子列表仍属于原项。
- 行中 Enter 拆分：尾文本（当前行残文 + 同段落后续续行）移到新项，并重新缩进到新项内容列。
- 无序 marker 保留 `-` / `+` / `*`；有序保留分隔符 `.` / `)` 与起始编号；任务新项未勾选。
- 有序列表**仅在原编号严格连续时**把后续同级编号 +1（与上游 `renumberList` 同语义），
  非连续编号不重排。
- 编号跨标记宽度（`9.` → `10.`、`10.` → `11.`）时，被改号 item 的**显式续行与子块整体右移
  一列**（含多行文本、嵌套列表、引用、tab 缩进；混合 quote/list 时只在引用前缀之后平移，
  不会把 `>` 推到行首或推出 item）。例：`8. 一\n9. 二\n   - 子` 在第一项 Enter + `新`
  ⇒ `8. 一\n9. 新\n10. 二\n    - 子`（`子` 仍在第二项的嵌套列表里，用仓库解析器断言 parent 链）。
- 子块含**字面块**（围栏/缩进代码、HTML 块）时无法无损平移缩进：放弃本次重编号、保留原 marker，
  不脱层、不重排无关行（在交付报告中单独列出）。
- 行中拆分 + 子块：新项插在该项子树末尾；光标位置按实际 `ChangeSet` 把旧 `itemEnd` 映射到
  新文档（先删尾文本、再插新项的两处变化不能直接用旧坐标），光标落在新项前缀之后、被移动
  文本之前。
- **行首 / marker 内的 Enter**：光标在内容列之前（行首缩进、列表 marker 内）时，非引用的
  普通正文/列表交回原生换行（保留子项 marker 与归属，不把 marker 当尾文本搬走）；但若该
  列表处于已识别的引用内（`> - 甲`、`> 8. 一\n> 9. 二`），裸原生换行会丢掉外层 `>`，
  因此在该行**行首**插入一条外层引用空行（`>` / `> >`），保留原项与引用前缀，不复制列表
  marker。在子项内容真正起点按下才做明确分段。

### 6. 标题

- ATX：Enter / Shift+Enter 都结束标题。ATX 标题是单物理行，软换行无法表达；这里**不写 `<br>`**，
  避免把一个不可见的行内 HTML 标记塞进正文（本编辑器正文行不渲染行内 `<br>`）。
- Setext：内容行内 Shift+Enter 写软换行，并带**实际容器续行前缀**（引用内是 `> `、列表内是对齐
  内容列的缩进），`X\nY\n====` 是合法的多行 Setext 标题；外层 quote/list 拓扑保持。
  内容行末尾 Shift+Enter 等同 Enter（下划线之前不能有空的软换行行）。
- Setext 末尾 Enter：尾文本（若有）移到下划线之后成为正文段；标题在文档末尾时直接补齐
  「分隔空行 + 新段落行」，保证键入首字时**光标 y 不变**。

### 7. 表格单元格的 Shift+Enter（只保证新键位生成的换行符合 GFM）

GFM 表格单元格不支持 `\n`（[GFM tables](https://github.github.com/gfm/#tables-extension-)），
唯一合法的单元格内换行是**内联 `<br>`**（与 Typora 2.x 文档「Line break in a cell」一致）。

- 只有**无修饰的 Shift+Enter** 插入单元格内换行；Cell 内 `Ctrl/Cmd/Alt+Enter`、`Ctrl+Shift+Enter`
  沿用既有行为（等同 Enter），不改既有快捷键。
- 换行识别按 Markdown 语义，不是全字符串正则：反引号代码跨度里的 `<br>`、以及被反斜杠转义的
  `\<br>` 是**字面文本**，不渲染为换行、回写时保持原字节。
- 编辑区里的真实换行用带 `data-md-cell-line-break` 的 `<br>` 表示；浏览器补的 filler `<br>`
  不写入源码。光标锚点用专用元素承载（其内零宽空格抽取时剔除），用户自己输入的零宽空格保留。
- 粘贴只取 `text/plain` 并把换行压成空格；块级 DOM（富文本回退路径）之间补一个分隔空格，
  不把多块拼成一段。
- 提交时若抽取文本与最近写入的源码**归一化后相同**（只差 `<br />` 拼写）则不回写：
  Escape、空提交、保存、模式切换都不改旧字节。范围内复制 TSV 使用同一抽取语义，
  单元格内部换行替换为一个空格（不额外占 TSV 行、不泄漏锚点）。表格源码始终**一条物理行**。

### 8. 结构分隔行的显示（只装饰本次 Enter 新生成的那一条）

- 只有结构命令在事务里用 `markEnterSeparatorsEffect` 显式声明的行才被装饰；不按文档形状猜。
  旧文档、复用/已有空行、用户手按出来的额外空行都保持整行显示。
- 普通段落边界 → `data-md-enter-separator="paragraph"`；同一引用内新段落的 `>` 分隔行 →
  `data-md-enter-separator="quote"`（保留引用行既有的竖线/底色，上下连续笔直）；从引用/列表
  完全退出到正文的分隔行是 `paragraph`，不带引用竖线、不延长已退出的引用线。
- 样式只用既有 token：`line-height: var(--theme-editor-paragraph-spacing, var(--theme-editor-line-height, 1.62))`。
  Desk/Web/uTools 默认 `1.02em`；宿主未提供时回落到正文行高（与旧显示一致）。`em` 按该行
  继承的正文字号解析。不新增 token、视觉数值、主题/CSS 全局规则、过渡或动画。
- 列表 / 标题 / 代码 / 表格 / Frontmatter 有专用几何，不附加该装饰；在容器边界落进专用行时跳过。
- 生命周期：`StateField` 保存每条标记的**稳定身份（Symbol）+ 精确的新文档行首位置**。
  正常编辑由 `ChangeSet.mapPos(position, 1)` 跟踪（在上一段行末键入时，分隔行随真实行起点
  右移），身份不随坐标变化；**remove 只携带身份、不定义位置映射**（空/短全文替换时
  `transactionExtender` 会以新文档长度的空 changeset 映射 effects，带坐标会越界抛
  RangeError），字段先按身份移除、再映射其余标记。`invertedEffects` 的反演：add 的逆 =
  按身份 remove；remove 的逆 = 从 `transaction.startState` 的字段按身份取回原 mark
  （其坐标正是逆事务的目标文档坐标）再 add。add effect 的映射若遇到比恢复坐标更短的文档
  （宿主 non-history 替换后的历史重映射）则**丢弃这一条临时显示标记**（不夹取、不映射到
  错误行），文档历史本身完整保留。
- 由此：撤销退出恢复旧的引用分隔装饰、重做恢复退出后的普通分隔装饰；在分隔行键入后撤销
  恢复旧装饰；撤销 Enter 后标记已从字段移除，手工输入外观相同的空行不会凭形状复活；
  空/单字符全文替换、用户全选替换、双标记全选删除的 undo/redo 与宿主 non-history 替换
  都不抛异常。普通编辑命中该行（写入内容 / 删行 / 粘贴覆盖）时由 `transactionExtender`
  在同事务补可逆 remove；非邻接的粘贴/输入只映射位置（不全局清空、不重装整页）。源码模式
  不显示装饰（真实行照常）；标记不持久化，重开即无。
- 分隔行与被键入的新空段落是两件事：命令把「新空段落（光标行）」和「语法分隔行」分开，
  装饰只落在分隔行；光标行保持正文行高，键入首字前后光标 y 差为 0。两段之间退出时只装饰
  光标行**上方**本次生成的分隔行；下方为后续正文预留的分隔保持既有显示、不加装饰。

## 三、不变量

1. **单事务**：分隔行、新 marker、被移动的尾文本、选区都在同一个 transaction 里；
   一次撤销整体回退（`enter-semantics.test.ts` / E2E 均断言）。
2. **按真正内容列缩进**：所有前缀由容器层合成（`composePrefix`），marker 宽度变化（`9.`→`10.`）
   时后续层按差值平移。
3. **不改写无关行**：只触碰光标所在叶子块与本次新生成的容器行；既有 lazy continuation 文档
   不会被「顺手规范化」。
4. **源码模式与 IME 不介入**：`editorModeField === "source"`、`view.composing`、
   `compositionGuardRanges` 非空时返回 false。
5. **专有块不被切开**：代码 / 表格 / HTML / MDX / 指令 / frontmatter / 分隔线 / 脚注由既有命令与
   专用键处理，本命令返回 false。
6. **显示只作用于本次生成的分隔行**：旧文档 / 已有空行按旧显示；仅 `paragraph` / `quote` 两种
   标记行使用既有段落间距 token，且不改主题、边框、布局（见 §二.8）。
7. **多光标让位**：Shift+Enter 在多选区时返回 false，交回原生换行（所有选区各自插入），
   不被主光标吞掉；Enter 的多选区仍走上游原子续行。
8. **虚拟末行分流**：只有「光标在合成文末行、VTL 已激活、唯一空光标、最后一行未物化」时
   交回 VTL 命令；真实尾随空行、普通正文末尾、手动置真的标志、引用/列表真实文本行都走正常
   结构语义，不新增全局 EOF no-op。
9. **字面定义不切开**：`reference-definition`（`[ref]: URL`）与脚注一样属于不可分段记录，
   行中 Enter 交既有保护逻辑（文档保持原字节）。
10. **解析边界**：Enter 不强制长同步解析 —— range-index 每次文档变化已推进解析上下文；
    `ensureSyntaxTree(..., 0)` 只做「已完成即复用」，未解析（慢文档/冷启动）立即交回原生换行。
    单元测试断言「长文计划非空 + 解析上下文已就绪」而不挂靠固定毫秒（CI 负载会误伤）；
    4000 段实测耗时（本机 < 50ms）作为独立复验记录，不作为单元断言。

## 四、已知决策与边界（复看清单）

| 项 | 现状 | 理由 |
| --- | --- | --- |
| ATX 标题 Shift+Enter | 等同 Enter（结束标题） | ATX 不能有物理换行；不写 `<br>` 以免正文出现字面标记 |
| Setext 标题文档末尾 Enter | 写 `\n\n`（分隔空行 + 新段落行） | 保证键入首字时行顶坐标不变；与正文段落一致 |
| Setext 标题后紧跟正文（无空行） | Enter 插一行，键入内容与后续正文同段 | 不改写后续无关行；把后续正文整体下移需要改无关行，未做 |
| 表格末行 Enter | 退出表格并新建段落（既有行为） | Typora 2.x 文档只写「Cell below」；「Add Row Below」是 Ctrl+Enter。显式增行入口保留在行手柄/行菜单 |
| HTML / MDX / frontmatter 块内 Enter | 字面换行，不做「智能退出块」 | 块的可编辑位置由各自的源码展开 / 面板命令持有；改动会触碰专用键契约 |
| 脚注定义 Enter | 字面换行 | 一行脚注是 M1 的既有边界（见 `markdown/extensions.ts`） |
| 多光标 Enter | 仍走上游 `insertNewlineContinueMarkup` | 分段语义只定义单光标；多光标保持原子续行 |
| 外层引用内退出内层（同层 `>` 后有正文） | 保留既有 `>` 分隔原行 + 按外层上下文补下方 `>` | 同层 `>` 不是顶层新引用；裸空行会拆断外层引用 |
| 行末 1 字符容差 | 已移除（严格按光标位置拆分） | 旧容差是 macOS 投影映射的兜底；现在会阻止「拆分最后一个字符」 |
| 嵌套列表行首 / marker 内 Enter | 交回原生换行（保留 marker 与归属） | 结构不确定，不把 marker 当尾文本搬走 |
| 多光标 Shift+Enter | 交回原生换行（全部选区各自插入） | 结构命令只定义单光标；不让主光标吞掉其他选区 |
| `reference-definition` 行中 Enter | 交既有保护逻辑（原字节不变） | 与脚注同级，属不可分段记录 |
| 表格单元格修饰键 Enter | 沿用既有行为（等同 Enter） | 无证据不改既有快捷键；只有无修饰 Shift+Enter 插入 `<br>` |
| 编号宽度平移遇字面块 | 放弃本次重编号、保留原 marker（源码可能短暂出现重复编号） | 无法无损平移缩进；不脱层、不重排，也不改写代码块内容（取舍已写入验收文档） |
| 分隔行显示（undo/redo） | 撤销隐藏、重做恢复 | 标记存稳定 Symbol 身份 + 精确新文档行首位置；remove 只带身份；add 映射越界时丢弃临时显示标记 |
| WKWebView 富文本粘贴 / filler `<br>` | 只取 text/plain + 忽略无标记 `<br>` | 不依赖 `plaintext-only`；真机行为仍需独立复测 |

## 五、验收入口

单元 / 集成（真实 keydown，jsdom）：

```bash
pnpm --filter @md-editor/editor exec vitest run \
  tests/wysiwyg/enter-semantics.test.ts \
  tests/wysiwyg/table-cell-line-break.test.ts \
  tests/wysiwyg/markdown-commands.test.ts \
  tests/wysiwyg/virtual-trailing-line.test.ts \
  tests/wysiwyg/table-editing.test.ts
```

桌面 e2e 壳（Chromium，真实键盘 + DOM 行高 / y 坐标断言）：

```bash
cd apps/desktop
pnpm exec playwright test --config playwright.config.ts -g "Enter / Shift\+Enter"
```

Web 壳（草稿持久化 + 源码模式）：

```bash
cd apps/web
pnpm exec playwright test --config playwright.diagram.config.ts tests/components/enter-semantics.spec.ts
```

相关既有回归（Enter / 列表 / 表格 / 文末虚拟行 / 模式切换）：

```bash
cd apps/desktop
pnpm exec playwright test --config playwright.config.ts -g \
  "VTL-|E03:|CodeMirror M2 code-block editing|CodeMirror M3 table|mode switch"
```

> 本地并行跑多个 worktree 时注意端口：默认配置用 4173，若被其它 worktree 的 dev server 占用，
> 用 `--config` 指向一份临时配置（改 `baseURL`/端口）即可，不要把临时端口配置提交进仓库。

## 六、未覆盖 / 需要继续确认

1. **原生 WKWebView（macOS Tauri）**：未在本轮执行。Tauri dev 与日常 Inkpoint 共用 app identifier
   与数据目录，无法保证独立测试实例，按任务约束未运行；Chromium 与 Web 壳已覆盖输入路径。
   富文本粘贴 / filler `<br>` 的 WKWebView 行为是推论，需独立浏览器实例确认，未把 Chromium 当原生。
2. **真实输入法**：E2E 用 `setCompositionActive` 的合成组合态验证「结构命令让位」；真机
   候选窗 Enter 未在自动化里覆盖。
3. **分隔行显示的浏览器差异**：Chromium 已用 DOM 行高 / PNG 字节证据覆盖；WKWebView 下
   `var()` 与行高解析未单独测量。
4. **uTools 共享路径**：仅跑该 app 的构建/既有测试，Enter 语义由共享的 `@md-editor/editor` 覆盖。
