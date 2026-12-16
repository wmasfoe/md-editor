# 文档引用关系一期进度

用途：记录「文档引用关系」（主编辑区图谱：工作区总览 + 局部图）的实施进度、已完成契约和剩余步骤。方案与门禁见 `.omx/plans/prd-doc-reference-graph.md`，交互契约见 [DESIGN.md](../../../DESIGN.md)。

## 已完成

### 步骤 0 / 1 · 引用契约（提交 `33e83c5f`）

- 新增 `@md-editor/editor` 主入口导出 `extractMarkdownReferences`（默认 `M1_MARKDOWN_EXTENSIONS`，宿主可注入插件扩展），跳过围栏/缩进代码/行内代码，引用式链接必须匹配有效定义。类型契约在 `packages/editor/src/markdown/reference-types.ts`。
- 目标解析唯一实现在 `@md-editor/file-system` 的 `src/link/target.ts`：`parseReferenceTarget` / `resolveReferencePath` / `resolveReferenceTarget`，逐段百分号解码且保留 `%2F`，query 一律剥离，`/...` 优先按工作区根解析、缺失时回退文件系统绝对路径。
- 桌面端 `apps/desktop/src/lib/link-target.ts` 已删除，调用方改为从 `@md-editor/file-system` 导入（不留 re-export）；点击打开改为先解析再调 Rust 新增的 `inspect_resolved_path`（不再截断 `?/#`、不再二次解码）。
- `validateMarkdownRelativeLinks` 新增可选 `references` 与 `workspaceRoot`：注入时按宿主抽取结果校验，未注入时退回内联扫描，两条路径共用同一套目标解析；`?lang=zh` 差异已修。

### 步骤 2 · 工作区引用索引（提交 `981e2579`）

- `MarkdownFileTreeNode` 增加可选 `mtimeMs`/`size` 变更令牌；`tree.rs` 填充令牌、跳过符号链接目录、深度上限 32（Rust 用例覆盖）。
- `app/references/reference-index.ts`：正向/反向索引、附件引用（含源内范围）、未解析目标、按对合并计数。
- `app/references/reference-scanner.ts`：端口注入、并发 6、>2 MiB 跳过、缓存只留 `{mtimeMs,size,version,references}`、根目录切换取消并丢弃晚到结果、2 s mtime 窗口、无版本每轮重读。
- `app/stores/reference-index-store.ts`：惰性启动、目录事件差量重扫、文档事件失效单文件、打开文档覆盖（`source="buffer"`）。

### 步骤 3 · 侧栏关系模式（提交 `9ebbea5c`）

- 现状：`SidebarMode` 为 `files | outline` 两态；`AppSidebar` 顶栏为 44 px（`h-11`），右侧是「文件 / 大纲」两个 28 px 无边框图标钮、分隔线与搜索开关三个独立按钮（各自带 `aria-pressed`），不是提交 `9ebbea5c` 时的 `files | outline | graph` 三态与 40 px 工具行上的 3 × 28 px 分段控件。图谱已从侧栏迁到主编辑区：`graphOpen` 时在文档画布渲染 `ReferenceGraphSurface`（详见下文「PR #329 第五轮 · 主编辑区图谱」）。
- 桌面专有 `createDesktopSidebarFeature()` 注册 `view.showGraph`（默认 `Mod-Alt-G`），进 `S1_REGISTERED_COMMAND_IDS`，不进共享 `HOST_COMMANDS`。
- 四语言补齐 `sidebar.graph*`、`graph.*`、`commands.titles.view.showGraph`。

### 步骤 4 / 5 · 局部图与工作区总览（提交 `3a3d5de8`）

- `lib/reference-graph-view.ts`：`overview` 含全部 Markdown（含孤立节点）、`local` 中心 + 一跳 + 展开集合；环与重复展开复用节点；边按 `(from,to)` 合并 count 与位置；自引用不画边但计入计数。
- `lib/reference-graph-layout.ts`：确定性径向布局（环半径 96、同环按 path 排序），画布尺寸自适应，无随机数。
- `ReferenceGraphPanel` 拆为 panel / canvas / node / edge-list / states；SVG 节点与箭头、count 标签、引用位置浮层；`role="list"`/`listitem` roving tabindex、方向键邻接移动、Enter 展开、`Mod+Enter` 打开、`Escape` 回中心、`aria-live` 播报、`motion-reduce` 关位移。
- `AppSidebar` 接线真实索引：状态映射见 `AppSidebar/graph-status.ts`；overview 单击 → 进入局部图，local 单击 → 展开，双击或独立按钮 → 打开正文（复用 `openDocumentFromTree`）。

### 步骤 6 · 无障碍与主题

- 与步骤 4/5 同批落地：列表语义、焦点模型、双语种播报、`prefers-reduced-motion`、仅 `--theme-*` 令牌与 heroicons。

### 步骤 7 · 验证

- 单测：桌面 748 项（含视图/布局/面板/store/状态映射）、`file-system` 120 项、`editor` 1253 项、Rust 140 项。
- 性能基线 `tests/app/references/reference-scanner.perf.test.ts`：300 篇 × 500 行首次扫描约 233 ms，差量重扫约 4 ms，IPC 读取 301 次（首次 300 + 变更 1）。
- 门禁：`pnpm lint`（oxlint + prettier + structure + rust fmt/clippy）、`pnpm test`、`pnpm typecheck`、`pnpm test:rust`、`pnpm test:bundle`（boot 692 945 / 700 641，余量 3%）。

## PR #329 评审修复

- **工作区外读取**：新增 Rust `read_workspace_markdown_file`（校验真实路径在工作区内、不授予 asset 目录），扫描端口把根目录传给宿主；`readWorkspaceMarkdownFile?` 进 `FileServiceAdapter` 可选契约，Web/uTools 不受影响。
- **中心失效自愈**：`AppSidebar/graph-center-recovery.ts` 判定后自动退回工作区总览，切换工作区不再卡在空局部图。
- **绝对路径候选链**：索引/校验/点击共用「工作区根优先、缺失回退文件系统」；`export-controller` 也注入 `workspaceRoot`。
- **总览重叠**：环半径按节点数取 `max(depth × 96, 节点数 × 132 / 2π)`，12 节点中心距 > 100 px。
- **引用位置可定位**：`ReferenceLocation` 增加 `line`（扫描器与覆盖层各算一次，缓存放行号不放正文），列表按行号区分并可跳到该行。
- **键盘可达**：总览方向键在邻居无匹配时回退到全图，孤立节点不再困住焦点。
- **解码**：`decodeSegment` 按码点遍历，`./a%20📄.md` 不再被代理对切坏。
- **嵌套图片**：`[![封面](./cover.png)](./b.md)` 内外两个目标都记录。
- **扩展语义**：`extensions` 改为**追加**，传 `[]` 不会丢掉脚注等默认语法。
- **提取性能**：去掉「为每个节点线性搜索代码范围」的全表扫描，1.74 MB / 24k 链接的合成文档从约 3.4 s 降到约 1.6 s（剩余成本是 Lezer 解析本身）。

## PR #329 第二轮复核修复

- **缓存按根隔离**：扫描器在根目录变化时清空缓存，切到嵌套/相邻工作区不再复用旧根的抽取结果。
- **绝对路径三处一致**：`referenceCandidatePaths` 成为唯一候选链（工作区根优先、回退文件系统），校验器逐条候选探测、索引用「磁盘存在或已是索引文档」判定，`/work/docs/B.md` 这类完整绝对地址也能连边。
- **点击框不再重叠**：环半径按弦长 ≥ 节点对角线（132 px）计算，并保证相邻环径向间距 ≥ 72 px；大图用 `viewBox` 等比缩进视口，300 节点首屏可见。
- **行号不再过期**：浮层只记边身份、每次从当前视图取位置；CR-only 文档按 `\r` / `\r\n` 计行。
- **大文档不阻塞输入**：覆盖层 >256 KB 时改为 400 ms 空闲重建，输入路径不再同步跑完整抽取。
- **引用式外链包图片**：引用式写法也继续遍历子树；图片替代文本里的链接不再算正文引用。
- **原生读取移到阻塞线程池**：`read_workspace_markdown_file` 改为 async + `spawn_blocking`。
- **引用位置跳转**：跨文档失败会提示（`graph.openSourceFailed`），并在滚动前确认前台文档仍是目标。

## PR #329 第三轮复核修复

- **后台读取边界**：`read_workspace_markdown_file` 改为「真实拼写比较 + 打开后复核 + 从句柄读取」：不再做 ASCII 大小写折叠，目录并发变化时拒绝读取，校验与读取针对同一个已打开文件；补符号链接指入/指出工作区的 Rust 用例。
- **晚到打开不再覆盖新草稿**：跳转前记录前台文档与正文，读取完成后两者任一变化就放弃替换（未保存的 C 不会被 B 覆盖）。
- **目标选择与点击一致**：校验器只看「是否存在」决定目标，首选存在但读不了时报该目标的 access-error，不再悄悄换备用文件通过。
- **根外候选不再探测**：索引与校验都只探测工作区内候选，避免一句链接触发根外读取与标题提取。
- **跨环不再相交**：环间距提升到节点框对角线（140 px），补 4+4 跨环矩形相交用例。
- **缩放与按钮同坐标系**：改用 CSS transform 作用于整个内容层（含 HTML「打开文档」按钮），并加 1×/60%/35% 档位、布局变化后自动居中；大图不再出现「按钮跑到画布外」。
- **跳转行号按当前正文重算**：位置记录带字符偏移，跳转时若目标就是前台文档，用当前缓冲区重算行号，覆盖层延迟重建期间也不会跳到旧行。
- **大文档阈值按字符**：64 K 字符以上走空闲重建（600 ms），512 K 字符以上拉到 2 s，CJK 文档不再因按字节判断而漏掉。

已知限制（本轮未改）：`ensure_path_inside_root` 在 Windows 上按 ASCII 忽略大小写比较组件，属 2026-09-14 既有实现（`path_utils.rs:139`）；启用目录级大小写敏感时可能把不同目录当成同一个根，需单独评审文件系统身份判定。

## PR #329 第四轮复核修复

- 后台正文读取、存在性检查和标题探针共用 `WorkspaceAccess`。检查工作区目录和实际打开的文件句柄，正文和标题都从通过校验的句柄读取。原生用例覆盖根目录移位、打不开的路径以及工作区内外的符号链接。Windows 用例覆盖 UNC 共享名和目录大小写边界。
- 链接校验跳过工作区内没有候选的链接。只有前一个候选缺失才尝试备用候选，访问错误使用对应候选的绝对路径。
- 跳转先确认当前文档的真实身份，再在保存确认之后记录文档版本。用当前正文中的引用位置定位，保留索引中的原始磁盘范围。跳转途中更换文档或继续编辑会作废在途请求。
- 大文档的扫描和缓冲区引用抽取使用 Worker。重扫复用现有覆盖层与待处理任务，切换根目录或卸载时取消旧任务。总览首屏定位到第一个键盘可达的节点，缩放控件位于滚动区域外。
- `apps/desktop/e2e/codemirror-reference-graph.spec.ts` 覆盖 A–E 总览与多跳展开、CRLF 与编辑后的真实光标位置、未命名草稿保存并继续，以及 300 篇文档的首屏、滚动后缩放和键盘导航。

## PR #329 第五轮 · 主编辑区图谱（属主选定）

属主在三种布局中选定「主编辑区图谱」，并要求成品与草图视觉一致。图谱从侧栏迁到文档画布，侧栏回到文件 / 大纲两态。

- **入口与返回**：通过标题栏「更多操作」菜单里的「关系」进入；进入后标题变为「文档关系」，只保留「← 返回正文」，`view.showGraph` / `Mod-Alt-G` 切换同一界面。打开图谱里的文档（双击、悬停按钮、左下角「打开 <文档名>」、`Mod+Enter`）成功后回到编辑器。
- **状态保留**：索引 store 由 App 持有（`useWorkspaceReferenceIndex`），关闭图谱只卸载画布；视图模式、中心与展开集合留在 `reference-graph-store`。编辑器在浮层下保持挂载，返回时滚动位置与选区不变。
- **排布**：总览改为**文件夹圆环聚类**（父圆包子圆、子文件夹虚线小圆、圆上标文件夹名，节点按 `path` 在圆内网格排布）；局部图改为**方向分层**（入链在左、出链在右，整块居中）。方向键改为「先方向、后距离」：同一方向优先最近节点。
- **标题栏**：关系、导出、历史、侧栏收进「更多操作」菜单；AI 不设菜单项，只在后台工作时显示动态指示灯；固定图标只留更多、大纲、词数。更新与 AI 活动是动态图标，无固定槽位，先触发者在右；AI 指示灯仅在 AI 启用且有异步任务时呼吸闪烁（减少动效时静态）。AI 服务用代理统一计数，改完仍通过标题栏 16 个浏览器用例。
- **AI 活动代理**：按对象/属性缓存包装函数（`service.fn === service.fn`），`Reflect.get` 不传 receiver，避免未来带 `#private` 的 getter 在标题栏路径上抛错。
- **缩放**：`Cmd/Ctrl+滚轮` 与触控板捏合连续缩放（20%–200%），锚定光标；预设按钮锚定视口中心。缩放不再把视口拽回入口节点（原实现每次缩放都重新居中）。
- **文件夹圆**：根圆实线 + 淡填充，子文件夹虚线 + 淡填充，标签改为 12 px 中等字重，嵌套层级与归属更明显。
- **默认视图**：打开图谱时，当前文档已在索引里就以它为中心进入局部图；无打开文档或文档未进索引时保留上一次视图。
- **按需加载**：图谱界面走 `React.lazy` 动态导入；静态引入会让启动 chunk 从 690 KB 涨到 701 KB，顶破 700,641 字节预算。
- **视口操作**：图谱隐藏滚动条，空白处按住拖拽即可平移（指针捕获，移出画布也不断）；节点与连线上起手不触发平移。滚轮与键盘滚动保留。
- **层叠与平台**：编辑器包在 `relative z-0` 的层叠上下文里，CodeMirror 自带的 `z-index: 16` 不会把正文压到图谱上；没有自绘标题栏的平台（Windows / Linux）由图谱自带的顶栏承载「返回正文」。
- **视觉（对齐草图）**：节点改为文件名胶囊（26 px、1 px 边框、12 px 文本），只有中心节点用主色底与主色边框；连线是 1 px 细线 + 小箭头，不再常驻引用次数；「工作区总览 / 局部图」浮在左上角、缩放在右上角、中心文档的「打开」动作在左下角。
- **代码**：新增 `app/references/use-reference-index.ts`、`components/ReferenceGraphPanel/ReferenceGraphSurface.tsx` 与 `GraphTitleBarActions.tsx`；`graph-status` / `graph-center-recovery` 移到 `app/references/`；侧栏删除图谱模式与相关 store 接线。
- **测试夹具**：浏览器用例的大文档用 1200 行普通正文补到 64K 字符以上（覆盖 Worker 抽取与过期偏移），不再用 1 MB 的整篇替换——后者在 CI 的慢机器上会让编辑器视口停在空白区，把「跳转是否滚动」的断言变成对渲染器的压力测试。
- **测试**：新增 `tests/components/reference-graph-surface.test.ts`（惰性索引、总览/局部交互、卸载重进保留视图、退出路径）；重写命令装配测试；浏览器用例改为从标题栏进入，覆盖返回后选区/滚动不变、CRLF 与插行后的真实跳转、保存并继续、300 篇文档的缩放与键盘导航。

## 剩余与风险

- bundle 预算余量仅 3%：后续 UI 增量若超限，必须用 `pnpm test:bundle:update` 并说明理由，不得关判据。
- 大目录总览的可读性仍受画布内布局密度影响；图谱已占满主编辑区。
- 二期（移动/改名预览并更新链接）复用同一索引，未开始。
