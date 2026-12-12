# WYSIWYG 正文 Shift+Enter 硬换行规范

用途：修改 `packages/editor/src/wysiwyg/editing/prose-hard-break.ts`、
`packages/editor/src/wysiwyg/projections/hard-break-projection.ts`，或调整「正文换行 / 硬换行 /
行尾反斜杠」相关交互时必读。本文只记录不可变量与已实证的引擎行为，实现细节以代码注释为准。

相关代码：

- `packages/editor/src/wysiwyg/editing/prose-hard-break.ts`（语义：待处理边界、追踪标记、事务过滤、`Shift-Enter` 键位）
- `packages/editor/src/markdown/prose-hard-break-syntax.ts`（纯语法判据：段落定位、三个硬换行判据；
  抽出来是为了把上面那个文件压在 800 行结构硬约束以内）
- `packages/editor/src/wysiwyg/projections/hard-break-projection.ts`（呈现：零宽替换 + 原子范围 + 落点规范化）
- `packages/editor/tests/wysiwyg/prose-hard-break.test.ts`（单测，含 CodeMirror 引擎契约实验）
- `apps/desktop/e2e/prose-hard-break.spec.ts`（真实键盘 Chromium / WebKit）

## 1. 源码形态：只写 CommonMark 显式换行

正文 `Shift+Enter` 写出的是 CommonMark 0.31.2 §6.7 的**反斜杠硬换行**（行尾 `\` + 换行），
不是行尾双空格写法。理由：

- 双空格的标记是空白，用户看不见却会在保存时被「去掉行尾空格」类操作吃掉；
- 反斜杠是显式字符，导出稳定得到 `<br />`（编译器侧见 PR #361）。

反斜杠是**标记**而非可见内容：WYSIWYG 里**完全不显示**，且**光标在同一行也不披露**（与
`state/visible-marks.ts` 的行内标记语义相反）。源码模式照常显示真实字节。

## 2. 「先裸换行、后补反斜杠」不可换序

段末 `Shift+Enter` 时无法预知用户下一步：直接写 `\` 会在「随后按 Enter / 另起标题 / 切源码 /
保存」时留下字面反斜杠；先写裸换行又无法把 `\` 补进**已提交**的历史事务。因此分两步，各自
是完整事务：

1. **段末**（光标之后没有同段内容）：一次事务只写裸换行，登记「待处理边界」。此刻文档与
   「普通软换行」逐字节一致 —— 保存 / 导出 / 切源码**不可能**出现多余字面反斜杠。
2. **续行第一次落字**：在**同一次事务**里把 `\` 插到前一条换行之前，并登记追踪标记。

段中 `Shift+Enter`（光标之后还有同段内容）不需要待处理状态：`\` 当场就是真硬换行。

不可变量（改动时必须逐条成立）：

- 文档里**不存在**「本编辑器写出、却不是真硬换行」的反斜杠。待处理边界要么被确认成硬换行，
  要么在同一个事务里被清掉意图，绝不写标记。
- 保存 / 导出路径**不猜 marker 来源**、不改写文档。悬空反斜杠从来没有机会存在，所以没有
  「持久化前回收」这一步。
- 用户手写的行尾反斜杠（`路径 D:\`、正则 `末尾是 \`、行内 `a\b`）**一个字节都不动**：既不隐藏、
  也不删除、也不当成硬换行跨过。

## 3. 引擎契约（单测里逐条固化，别凭直觉改）

| 契约 | 后果 |
| --- | --- |
| `transactionFilter` 的返回值是**整条事务的新 spec**（从零解析） | 返回 `null` 会把整条事务清空；要「不改」必须原样返回 `transaction` |
| 追加 changes 要用 `[transaction, {...}]` 数组形态 | 单个 spec 会**替换**掉原事务；数组形态下追加项的坐标是**原文档坐标**，原 changes / 选区 / 滚动会被自动映射 |
| 过滤器追加的 changes + effects 属于**同一个历史事件** | 一次撤销同时撤回反斜杠与首字 |
| 撤销 / 重做事务带 `filter: false` | 它们**不经过** `transactionFilter`，撤销恢复的反斜杠不会被「判据失效回收」再删一次 |
| `invertedEffects` 必须**双向** | 只写 `mark → unmark` 会让重做后的标记集合为空，自愈失效 |
| `transactionExtender` 只能加 annotations / effects | 不能用来改文档；切源码时的「丢弃待处理边界」放在这里 |
| `EditorView.update` 在插件 `update` 期间禁止调用 | 组字结束的补提交必须推到微任务（`queueMicrotask`）里再 dispatch，并重新读当前 state |
| `input.type.compose` 的事件**永远**并进上一条历史事件 | 组字上屏 + 补提交的反斜杠仍然是一次撤销 |
| 历史反演能把「被清掉的待处理边界」还回来 | 撤销续写首字（或撤销「取消意图」那一步）后应重新出现裸换行意图；但反演值只在**结果文档又变回待处理形态**（顶层段落末行 + 空续行）时接受，否则外部整篇替换后再撤销会把意图带进别的文档 |
| 键入 / 粘贴 / 提交的 IME 都走 `transactionFilter` | `inputHandler` 只覆盖键入，粘贴与 IME 上屏不会经过它 |

## 4. 边界失效判据：用解析结构，不用第二份块级正则

待处理边界与追踪标记共用 `pendingBoundaryBecomesHardBreak` / `trackedMarkerStillFormsHardBreak`：
取「该段落起点 → 续行结尾」这一小段源码，拼成 `...\` + 换行 + 续行，交给**文档自己的 Markdown
解析器**（`state.facet(language).parser`），要求解析器在该反斜杠位置产出 `HardBreak` 节点。

**段中写入用同一判据的变体**（`interiorSplitFormsHardBreak`）。段中 `Shift+Enter` 会把光标之后的
同段内容整体推到新行行首，那段文字可能恰好是块级起点（`# Heading` / `- item` / `> q` / 围栏 /
HTML / 分隔线 / Setext 下划线）；一旦如此，段落会在反斜杠处提前结束、反斜杠退化成**字面字符**。
所以段中分支必须先验证**切分之后**的片段（`段落头 + \` + 换行 + 段落剩余源码`）真的在该位置产出
`HardBreak`；不成立时**保守回退成裸换行**（与默认入口逐字节一致，不写标记、不登记待处理边界）。
续行取段落剩余的全部源码而不是当前行：光标停在段内某行行尾时，当前行剩余部分是空串，只看它
会把「段落还在下一行继续」误判成「没有可续的行」。

实测（`lezer` markdown，单测固定）：

| 续行内容 | 片段解析 | 判定 |
| --- | --- | --- |
| `B` | 单个 `Paragraph`，有 `HardBreak` | 补反斜杠 |
| `    code`（缩进代码不能打断段落） | 单个 `Paragraph`，有 `HardBreak` | 补反斜杠 |
| `*`（空列表项不能打断段落） | 单个 `Paragraph`，有 `HardBreak` | 补反斜杠 |
| `# B` / `- B` / `> B` / ```` ``` ```` / `<div>` / `***` | 段落 + 新块，无 `HardBreak` | 不补 |
| `---` / `===` | 变成 Setext 标题，无 `HardBreak` | 不补 |
| 空行 | 段落末行孤立反斜杠（字面字符），无 `HardBreak` | 不补 |

因此「续行变成标题 / 列表」不需要枚举语法，也不会留下悬空 `<br />`。

⚠️ 已知时间差：判据只在**续行第一次落字**时决定补不补。为避免「先落 `*`（仍是段落）、再落
` x`（变成列表）」留下悬空标记，追踪标记在**触及该标记所在两行**的事务里重跑判据，并在**同一个
事务**里删掉失效的反斜杠 —— 撤销一次就同时恢复。别把它改成「保存前统一回收」。

## 5. 交互契约

| 场景 | 结果 |
| --- | --- |
| 段末 `Shift+Enter` | `A` → `A\n`，光标在新行；**没有**反斜杠 |
| 接着键入/粘贴/IME 上屏首字 | `A\n` → `A\` + 换行 + `B`（一次事务、一次撤销） |
| 空新行再按 `Shift+Enter` 或 普通 `Enter` | 留下普通分段空行 `A\n\n`，清待处理意图；继续键入 → `A\n\nB` |
| 续行内容会变成新块（标题 / 列表 / 引用 / 围栏 / HTML / 分隔线 / Setext） | 意图失效，**不补**反斜杠 |
| 未填行行首一次 `Backspace` | 删掉那条裸换行（原生行为）→ `A` |
| `End` / `Cmd+→`（落在隐藏标记之后）再 `Shift+Enter` | 落点先归一到反斜杠之前；结果是**两条**真硬换行（`A\\` + 换行 + `\\` + 换行 + `B`），不是字面反斜杠 |
| `End` / `Cmd+→` 之后 `Delete` | 删掉换行，受追踪的反斜杠在同一事务里被回收 → 两行合并（`AB`），不留可见反斜杠 |
| 一次事务删掉「换行 + 续行」（反斜杠落到文档末位） | 不抛异常：判据退化成单行窗口 → 回收反斜杠；撤销可精确恢复 |
| 已确认硬换行后的行首一次 `Backspace` | 删掉换行 + 反斜杠 → 两行合并，光标停在接缝（同一事务） |
| 段中 `Shift+Enter` | 立刻写 `\` + 换行 |
| 多光标 / 非空选区 / 组字中 / 源码模式 / 空文档 / 无法确认分类 | **不接管**，交回既有入口 |
| 引用 / 列表 / 表格 / 代码块 / 标题（含 Setext 内容行）/ MDX / HTML | **不接管**（第一版范围限顶层正文段落） |

## 6. 已知边界（改动前请先确认是否仍在范围内）

1. **行内代码 / 段首位置**：`` `a` `` 这类「整段只有行内代码」的段落仍按正文处理（它确实是一个
   `Paragraph`），段末 `Shift+Enter` 会写裸换行 —— 与普通段落一致。
2. **段中回退的保守性**：段中 `Shift+Enter` 只有在「切分后仍能证明形成硬换行」时才写反斜杠。
   三类情况会回退成裸换行（与默认入口一致）：① 后半段会变成新块；② 光标停在段内**非末行**的
   行尾（`\` + 换行会插在已有换行之前，中间多出空行，反斜杠必成字面字符）；③ 光标紧跟在一条
   反斜杠之后（新反斜杠会与它拼成 `\\` 转义）。②、③ 若要保住硬换行意图需要「只插反斜杠、
   不插换行」这类新的编写策略，属未纳入本轮的扩展。
3. **手写硬换行的 Delete**：`Delete` 只回收**本编辑器写入**（被追踪）的反斜杠；用户手写的
   行尾反斜杠是内容，删掉换行后会变成转义字符（与改动前一致）。
4. **待处理意图的撤销恢复**：撤销「补反斜杠」那次事务后，文档精确回到 `A\n`，**并且**裸换行
   意图被 `invertedEffects` 恢复 —— 继续键入仍会写出 `\` + 换行。恢复只接受**结果文档确实又变回
   待处理形态**的那些逆转（顶层段落末行 + 空续行 + 非源码模式）：撤销「补反斜杠」与撤销
   「首字让意图失效」都满足，redo 回到带标记的文档、外部整篇替换后再撤销、以及两步输入被合并进
   同一条历史事件的撤销（一并回到 `A`，裸换行也不在了）都不满足，因此不会把意图带进别的文档。
5. **解析树滞后一帧**：零宽替换只读**快照树**（`syntaxTree`），解析推进由 `markdownRangeIndexField`
   单点负责（每个事务后推进到 `doc.length`），装饰插件只在树身份变化时重建。极大文档里解析未覆盖
   到该处时反斜杠可能闪一帧再隐藏（与其它行内标记同一机制）。
   ⚠️ 不要在这个装饰插件里调 `ensureSyntaxTree`：它会临时改写 `ParseContext.viewport` 再复原，
   对**嵌套代码块语言**（promise 支撑的 skipping parser）是多余的 viewport 抖动 —— 实测会让
   `codemirror-m2-language-loading` 在 CI 上拿不到 `tok-*` 装饰。
   键位命令里的段落解析同样是 0 预算；拿不到新树时最坏只会把「段末」判成「段中」，待处理边界
   机制会自纠。
6. **IME 是仿真**：组字期间过滤器**不改文档**（`compositionGuardRanges` 非空即跳过提交与回收，
   装饰只 map 不重建），待处理边界推迟到 guard 由「非空 → 空」的那一帧由
   `proseHardBreakCompositionCommitPlugin` 补提交。e2e 用
   `compositionstart → DOM 插入预编辑文本 → compositionend` 仿真（CodeMirror 由此发出
   `input.type.compose` 事务），**没有跑真实系统输入法**；真实输入法下「组字期间不写文档」
   的取向以保守为先，但仍建议合入前用 macOS 拼音真机过一遍（重点：待处理边界在组字期间
   连打多个候选词）。

## 7. 复现与验证

```bash
pnpm --filter @md-editor/editor test -- prose-hard-break          # 单测（含引擎契约实验）
pnpm --filter @md-editor/editor exec tsc -p tsconfig.json --noEmit
pnpm --filter @md-editor/desktop exec playwright test prose-hard-break                       # Chromium 真实键盘
PLAYWRIGHT_WEBKIT=1 pnpm --filter @md-editor/desktop exec playwright test prose-hard-break   # WebKit 真实键盘
```

WebKit 项目由 `PLAYWRIGHT_WEBKIT=1` 门控（CI 只安装 chromium），且 `testMatch` 只锁定本专项
spec，不会把既有 chromium-only spec 拉进 WebKit。
