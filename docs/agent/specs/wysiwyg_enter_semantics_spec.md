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

### 2. 退出引用：必须留一个空行

- `> 甲` 后写 `乙` 会被解析成同一引用段落（lazy continuation）；
- 因此空引用段退出到顶层时，源码是 `> 甲\n>\n\n` + 光标在最后一行的空行；键入 `乙` ⇒
  `> 甲\n>\n\n乙`（引用段 + 顶层段）。
- 外层仍是引用时只退一层，空行写成外层的 `>`：`> > 甲` / `>` / `> `（`>` 空引用行把内外层分开，
  不会把引用一分为二）。
- 引用中部（后面还有同引用内容行）的空行 Enter 只再加一行引用空行，不退出（否则会把引用切成两段）。

### 3. 空列表项退出

- 嵌套项：退到**父级列表**的空项（有序按父项编号 +1），保留外层前缀：
  `- 甲\n  - 乙\n  - ` ⇒ `- 甲\n  - 乙\n- `。
- 顶层项：删掉 marker，留必要空行，避免随后正文被解析为列表延续：
  `- 甲\n- ` ⇒ `- 甲\n\n`；键入 `乙` ⇒ `- 甲\n\n乙`。
- 行尾已有换行时不额外插行（只删 marker，光标落到下一行），避免多出一整行空行。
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

### 6. 标题

- ATX：Enter / Shift+Enter 都结束标题。ATX 标题是单物理行，软换行无法表达；这里**不写 `<br>`**，
  避免把一个不可见的行内 HTML 标记塞进正文（本编辑器正文行不渲染行内 `<br>`）。
- Setext：内容行内 Shift+Enter 写软换行（`X\nY\n====` 是合法的多行 Setext 标题）。
  内容行末尾 Shift+Enter 等同 Enter（下划线之前不能有空的软换行行）。
- Setext 末尾 Enter：尾文本（若有）移到下划线之后成为正文段；标题在文档末尾时直接补齐
  「分隔空行 + 新段落行」，保证键入首字时**光标 y 不变**。

### 7. 表格单元格的 Shift+Enter

GFM 表格单元格不支持 `\n`（[GFM tables](https://github.github.com/gfm/#tables-extension-)），
唯一合法的单元格内换行是**内联 `<br>`**（与 Typora 2.x 文档「Line break in a cell」一致）。
单元格编辑区把源码中的 `<br>` / `<br/>` / `<br />` 渲染成真实换行；提交时 DOM 换行回收为 `<br>`，
粘贴 / 输入法带入的换行压成空格，表格源码始终**一条物理行**。零宽空格只作光标锚点，抽取时剔除。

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
6. **既有显示不变**：本次改动不新增 CSS、不修改段间距 / 行高 / 空行渲染。语法分隔空行仍按
   现有整行高度显示；「Enter 新生成的分隔行是否做显示层压缩」仍需 UI Designer 决定（见文末）。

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
| 行末 1 字符容差 | 已移除（严格按光标位置拆分） | 旧容差是 macOS 投影映射的兜底；现在会阻止「拆分最后一个字符」 |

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
2. **真实输入法**：E2E 用 `setCompositionActive` 的合成组合态验证「结构命令让位」；真机
   候选窗 Enter 未在自动化里覆盖。
3. **「Enter 新生成的分隔行」显示层压缩**：需要新 CSS / 改变既有空行渲染，按 UI Designer 约束
   暂停；当前保留既有整行高度显示，等待确认（见交付报告）。
4. **uTools 共享路径**：仅跑该 app 的构建/既有测试，Enter 语义由共享的 `@md-editor/editor` 覆盖。
