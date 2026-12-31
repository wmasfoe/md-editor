# Markdown 语法扩展插件体系与容器指令方案

用途：记录基于 CodeMirror 6 与 Lezer AST 的 Markdown 插件扩展规范（`MarkdownSyntaxPlugin`）、独立子包 `@md-editor/syntax-plugins`，以及官方插件 `containerDirectivePlugin`、`mathPlugin`（KaTeX）和 `mermaidPlugin`（Mermaid.js）的实现契约与设计决策。

公共语法契约现位于 `@md-editor/plugin-sdk/syntax`；`@md-editor/plugin-host` 负责外部插件生命周期与贡献注册，渲染器负责编辑器语义和动态重配。GitHub 发布、安装和试用协议见 [GitHub 外部插件](./github_external_plugins.md)。

---

## 1. 架构分层与子包解耦原则

根据架构能力边界原则，Markdown 核心渲染器不应耦合具体的扩展语法或在核心状态机中硬编码具体插件逻辑。

```
+-------------------------------------------------------------+
|                  消费端 (apps/desktop, apps/web)             |
|  - 自主在外部按需导入并组装插件                                   |
|  - 例如: plugins={[containerDirectivePlugin, mathPlugin]}         |
+-------------------------------------------------------------+
                              |
       +----------------------+----------------------+
       |                                             |
       v                                             v
+-----------------------------+       +-----------------------------+
|@md-editor/editor|       | @md-editor/syntax-plugins   |
|  - SyntaxPluginRegistry     |       | (独立语法插件子包)            |
|  - 消费 SDK 的语法契约       |       | - containerDirectivePlugin  |
|  - 链式 .use(...) 方法       |       | - mathPlugin (KaTeX)        |
|  - 动态 Compartment 重配机制 |       | - mermaidPlugin (Mermaid.js)|
|  - 0% 具体语法硬编码分支       |       | - Lezer 解析扩展与装饰器     |
+-----------------------------+       +-----------------------------+
```

### 1.1 核心渲染器纯净性
- `@md-editor/editor` 核心源码（`node-policy.ts`、`range-index.ts`、`projection-state.ts`）内**严禁出现任何特定插件的硬编码节点名称或分支逻辑**（例如无 `ContainerDirective`、无 `InlineMath`、无 `MermaidBlock` 硬编码分支）。
- 所有扩展节点的解析策略、元数据提取和所见即所得装饰均由 `SyntaxPluginRegistry` 委派给已注册的插件。

### 1.2 独立插件子包 `@md-editor/syntax-plugins`
- 存放各种非标准或特定语法的插件（如 Generic Directive、LaTeX 数学公式、Mermaid 图表等）。
- 提供 Lezer parser 扩展、节点策略（`nodePolicies`）、元数据提取器（`extractMetadata`）、装饰构建器（`buildDecorations`）。
- 拥有独立的单元测试（覆盖代码块隔离、嵌套防踩坑、属性解析、WYSIWYG 激活与非激活渲染等）。

---

## 2. 插件契约与注册接口

### 2.1 `MarkdownSyntaxPlugin` 契约
每个语法插件遵循 `@md-editor/plugin-sdk/syntax` 导出的标准契约对象：

```ts
export interface MarkdownSyntaxPlugin {
  readonly id: string;
  readonly name: string;
  readonly markdownExtension?: Extension | readonly Extension[];
  readonly nodePolicies?: Readonly<Record<string, MarkdownNodePolicy>>;
  readonly extractMetadata?: (
    nodeName: string,
    node: SyntaxNode,
    docText: string,
    markers: readonly SourceRange[],
  ) => Record<string, unknown> | undefined;
  readonly resolveContentRange?: (
    nodeName: string,
    node: SyntaxNode,
    docText: string,
    markers: readonly SourceRange[],
  ) => SourceRange | undefined;
  readonly buildDecorations?: (
    record: MarkdownRangeRecord,
    state: EditorState,
  ) => readonly Range<Decoration>[];
}
```

### 2.2 注册入口（声明式 / 命令式）
`renderer` 上的链式 `use()` 入口已删除（无对称卸载、destroyed 后静默成功）。现在的入口是：

```ts
// 构造选项传入
const renderer = createCodeMirrorRenderer({
  parent,
  initialSnapshot,
  plugins: [containerDirectivePlugin],
});

// 运行时全量替换（声明式命名空间）
ports.setSyntaxPlugins([containerDirectivePlugin, anotherPlugin]);

// 增量安装 + 可卸载句柄（命令式命名空间，全量替换不会清掉它）
const handle = ports.addSyntaxPlugin(anotherPlugin);
```

#### 动态 Compartment 重配机制
注册新插件时，渲染器会：
1. 对重复 id 抛错（单一 id 空间；同一数组实例重放才是 no-op）；
2. 重新合成 `markdownExtension`，并通过 `Compartment.reconfigure` 实时重载 Lezer 语法扩展；
3. 更新 `syntaxPluginRegistryFacet` Compartment；
4. 调度 `refreshWysiwygProjectionEffect.of(null)` 触发当前视口所见即所得装饰即时重绘。

---

## 3. 核心设计契约（以 containerDirectivePlugin 为例）

### 3.1 纯增量与零报错隔离（Graceful Fallback）
- 编辑器核心保持标准 CommonMark/GFM 语义；
- 扩展语法（如 `:::info ... :::` 容器指令）作为可选插件接入；
- **未安装/未启用插件时**：Lezer 将语法文本安全解析为普通段落（Paragraph），零报错、零崩溃；
- **启用插件时**：动态注册 Lezer block parser 扩展与所见即所得投影规则。

### 3.2 状态机解析（摒弃多行正则）
- 严禁使用多行正则表达式匹配嵌套代码块；
- 基于 Lezer `parseBlock` 状态机逐行扫描，严格处理嵌套代码块（\`\`\` 与 ~~~），杜绝内嵌代码包含 `:::` 导致的提前闭合。

### 3.3 矢量 SVG 图标（严禁原生 Emoji）
- 遵守现代设计系统，不采用系统原生 Unicode Emoji；
- 内置 16px Heroicons 风格矢量 SVG 轮廓路径（`info`, `tip`, `warning`, `danger`）；
- 使用 CSS `currentColor` 与主题语义变量无缝适配暗黑/明亮模式。

### 3.4 所见即所得就地编辑
- 非激活状态：替换首行为 Admonition 标题栏，整块渲染左边框与背景色；
- 光标激活状态：光标移入首行立即暴露原始 Markdown 标记供原位编辑。

---

## 4. GFM Alerts 与 Callout 规范 (`> [!NOTE]`)

### 4.1 官方规范依据
- 遵循 GitHub Flavored Markdown (GFM) 官方 Alerts 规范与 Obsidian 事实标准；
- 支持 5 个标准级别：`NOTE`（蓝色信息）、`TIP`（绿色技巧）、`IMPORTANT`（紫色核心）、`WARNING`（黄色警示）、`CAUTION`（红色危险）。

### 4.2 第一性原理与 Blockquote 继承
- AST 同一性：底层保持标准 `Blockquote` 节点，无需单独侵入语法解析树；
- Range Index 扫描首行 `^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+([^\r\n]*))?$` 提取 `alert` 元数据；
- 视觉与交互复用：与 `containerDirectivePlugin` 共享 CSS 变量、16px 矢量 SVG 图标库及 `CalloutHeaderWidget`，光标移入首行原位展开源码，破坏标记时平滑退化为普通引用块。

---

## 5. LaTeX 数学公式插件规范 (`mathPlugin`)

### 5.1 语法范畴与防误触定界符规则
- **行内公式**：`$math$`，遵循 remark-math 经典防误触策略（左定界符后不可紧贴空白字符，右定界符前不可紧贴空白字符，且右定界符后不能为数字，杜绝 `$100 and $200` 货币符号被误判为公式）；
- **块级公式**：`$$math$$`（支持单行或跨行独立公式块）；
- **AST 纯净度**：通过 Lezer `parseInline` 与 `parseBlock` 独立扩展注入 `InlineMath`、`BlockMath` 与 `MathMark`。未安装插件时自然降级为纯文本与普通段落，核心渲染器零硬编码。

### 5.2 异步加载与 LRU 缓存
- **按需打包与尽早预加载**：KaTeX 运行时以动态 `import("katex")` 形式拆为独立 chunk（不进入主包），但**在浏览器环境于模块初始化时尽早预加载**（`math-loader.ts` 的模块作用域预加载块）。这是刻意取舍：首次公式若走「占位符（原始 LaTeX 文本）→ 排版结果」替换，会产生可见的视觉跳变与一次高度重测，其代价高于首屏多一次 chunk 请求的代价。
- **渲染缓存**：使用容量为 500 的 LRU 缓存结构（`mathCache`），对相同 LaTeX 表达式与 displayMode 组合命中缓存，极大减少视图滚动与重排时的解析与 DOM 创建开销；
- **样式装配**：官方样式由各接入端在入口全局引入 `@import "katex/dist/katex.min.css"`（`apps/desktop` / `apps/web` / `apps/utools` / `apps/mobile/core` / `apps/site`），确保离线与打包自包含；**引入样式的应用必须同时声明 `katex` 依赖**（均已声明），否则该样式仅能靠 pnpm 隐式提升解析，属幽灵依赖。`@md-editor/syntax-plugins` 自身不引入官方样式，避免与接入端重复投放。回归门禁见 `packages/syntax-plugins/tests/katex-stylesheet-contract.test.ts`。

### 5.3 所见即所得就地编辑契约
- **非激活状态**：
  - 行内公式：由 `MathInlineWidget` 替换渲染为排版数学公式；
  - 块级公式：由 `MathBlockWidget` 替换整个公式块居中渲染，保留数学排版边距；
- **激活状态**：光标移入公式范围时，立即原位恢复完整的 LaTeX 源码与 `$` / `$$` 标记，供用户高速输入编辑；光标移出后即时重渲染。

### 5.4 容错降级（Graceful Fallback）
- 公式语法错误时捕获 KaTeX 异常，在行内或块级原位高亮错误片段并提供清晰的报错信息提示，防止渲染中断。

---

## 6. Mermaid 图表插件规范 (`mermaidPlugin`)

图形编辑入口通过 `openGraphicalCodeBlockEditor({ providerId, target })` 精确选择当前已注册的 provider。`target` 为 `{ kind: "record", recordId }`、`{ kind: "selection", language? }` 或 `{ kind: "create", diagramType, infoString }`；创建模板由指定 provider 提供，围栏 info string 由调用方提供。返回 `false` 表示请求无法启动，异步检查不支持的源码在会话内说明原因。provider 卸载或被替换后，现有会话不能再提交，即使同一对象随后重新注册。宿主应映射自己的命令 ID；Mermaid 创建请求由 `createMermaidGraphicalEditorRequest` 提供。插件声明 `graphicalEditorShortcut.language` 后参与图形编辑快捷键。编辑器核验当前围栏后，以 info 第一词忽略大小写匹配。仅匹配一个插件且其 provider ID 在所有插件中唯一时才打开，未声明的插件仍可显式调用。

内置图片及默认插件查看器使用原生模态，`takeFocus: false` 由浏览器在模态内选择初始焦点。显式 `backgroundRoot` 优先，缺省沿 host 祖先链查找 body 直属容器，保留原有 inert 状态。建议替换的原文无障碍标签复用 `translateEditorMessage` 的 `editor.suggestion.originalTextAria`，宿主切换语言时同步更新 `language`。

**翻译迁移 / Translation migration**

插件原先若从 `syntaxPluginHostPortsFacet` 读取 `translateEditorMessage`，请改为从
`@md-editor/plugin-sdk/syntax` 导入 `syntaxPluginTranslatorFacet`。有效译者按当前宿主端口、
编辑器顶层译者的优先级解析。插件仍提供自己的默认文案。媒体查看等可选能力继续从原端口 facet 读取，
并以宿主对象为接收者调用。React 替换端口对象后，现有视图的端口 facet 会读到新引用。

If a plugin used `syntaxPluginHostPortsFacet` to read `translateEditorMessage`, import
`syntaxPluginTranslatorFacet` from `@md-editor/plugin-sdk/syntax` for message lookup. The editor
uses the current host translator first and the editor-level translator second. Keep the plugin's
own default copy for editors without a translator. Use the raw host facet for optional capabilities
such as the media viewer, and call those methods on their host object. A React port replacement
updates the raw facet in the existing view.

```ts
import type { EditorState } from "@codemirror/state";
import { syntaxPluginTranslatorFacet } from "@md-editor/plugin-sdk/syntax";

export function diagramLabel(state: EditorState): string {
  const fallback = "流程图 / Flowchart";
  return state.facet(syntaxPluginTranslatorFacet)?.("myPlugin.diagramLabel", fallback) ?? fallback;
}
```

### 6.1 语法契约与 AST 拦截
- **语法范畴**：标准 Fenced Code Block 代码块，以 ` ```mermaid ` 作为开头定界符；
- **Lezer Block 拦截**：在 `before: "FencedCode"` 位置挂载解析器，仅当代码块 info 标签以 `mermaid` 开头时提升为 `MermaidBlock` 语法树节点；未加载插件或破坏标记时天然保持为普通代码块（`FencedCode`），零破坏、零丢失。

### 6.2 异步渲染与错误隔离
- **按需加载**：Mermaid.js 体积较大（约 2.2MB - 2.5MB），采用 `loadMermaid()` 动态 `import("mermaid")` 异步加载，杜绝阻断主渲染线程；
- **异步占位**：在模块加载与 SVG 编译期间，由 `MermaidBlockWidget` 呈现优雅的骨架/Loading 占位态，加载完成后平滑淡入展示；
- **多主题无缝适配**：初始化时检测应用暗黑模式（`.dark` / `data-theme="dark"`），动态注入 `dark` 或 `neutral` 主题变量；
- **错误卡片隔离**：捕获 Mermaid 解析与渲染过程中的所有语法异常，就地渲染友好的错误诊断卡片（包含错误行号与提示），严禁未捕获异常冒泡至全局。

### 6.3 所见即所得交互与未来架构兼容性

查看交互、SVG 隔离、视口和浏览器门禁的编号见[查看器验收契约](../specs/mermaid_media_viewer_acceptance.md)。
- **鼠标/键盘有意分离（v7 契约）**：
  - **鼠标单击块体 = 只读查看**：打开共享媒体查看器（默认整图可见 + 滚轮缩放 + 拖拽平移 + 双击复位），**不修改选区、不展开源码**；打开动作在 `click` 阶段判定（`detail === 1` 且指针位移 < 4px 且目标非工具栏按钮）；
  - **鼠标拖拽**不触发打开（位移阈值），避免“想拖选区却弹出浮层”；
  - **键盘仍按 Typora 习惯**：光标/方向键进入块（含块**边界**）即原位暴露源码——块边界也生效是因为激活判定对空选区走闭区间包含（`markdown/range-types.ts::sourceRangeContains`）；
  - **编辑入口**：块内工具栏提供「查看」与「编辑」，图形编辑按当前记录显式发起。键盘路径由编辑器的 `editor.editGraphicalCodeBlock` 统一路由，插件按钮不写死 `aria-keyshortcuts`。源码编辑通过源码模式进入，普通 `Enter` 行为保持不变。
- **`ignoreEvent` 返回 `true`**：块体不把指针事件交给 CM6（否则点击会按坐标把光标放到块边界 → 触发激活态）；真正阻止“单击即源码”的是**删除 dispatch**（主因）与 `ignoreEvent` 门控 selectionchange 回读（第二道防线）。
- **加载/失败态**：SVG 未就绪时「放大查看」禁用且单击不打开；渲染失败卡片单击 = 进入源码编辑（无图可看时编辑是唯一有意义动作，卡片文案“点击卡片进入源码编辑”保持自洽）。
- **媒体查看能力不在本插件内实现**：浮层、缩放平移、id 隔离、样式与生命周期均由 `@md-editor/editor` 的 `media-viewer` 模块提供（图片与图表共用），插件只做内容注入与事件接线。
- **浮层样式为运行期注入的无前缀常量**（非典型决策，故意登记）：
  - 浮层挂在 `document.body`，而宿主样式表规则统一带 `.code-mirror-editor-host` 前缀（只挂在 React 宿主 div 上）⇒ 带前缀的规则**永不匹配**（这是仓库历史上的真实缺陷，曾导致图片浮层长期“全裸”）；
  - `EditorView.baseTheme` 同样不行：它把不含 `&` 的选择器编译为 `.<baseThemeID> <sel>`（要求目标是 `.cm-editor` 的**后代**）；
  - 因此样式常量放在 `media-viewer/styles.ts` 并在打开时幂等注入 `document.head`，选择器**一律无祖先前缀**（`.cm-md-media-viewer*`）；`app-ui` 不得再放带前缀的浮层规则，`tests/media-viewer/styles.test.ts` 会把它钉成可失败断言。
  - **SVG 必须有实心主题底色**：Mermaid 的 `<svg>` 根节点本身没有背景；只给浮层加遮罩时，遮罩下的文档文字会从图表内部透出来（深色遮罩下与图表标签互相干扰）。`.cm-md-media-viewer__media--svg` 用 `var(--theme-surface)` 卡片化（圆角 + 阴影），深浅主题各自继承，测试钉住该声明。
- **键盘归属**：`Escape` **只关浮层**（document 捕获相 + `preventDefault`）；`Mod+K` **互斥**——先关浮层且不消费事件，让桌面命令面板（window 冒泡相、不检查 `defaultPrevented`）照常打开（命令面板 `z-[70]` 低于浮层 `1000`，因此“面板盖在浮层上”不可能成立）。
  - **防腐约束（除文件隐式契约）**：桌面命令面板的 `Mod+K` 处理器**不得新增 `defaultPrevented` 早退**，否则互斥语义在非本平台键上会出现“面板不开、浮层也关了”的噪声。
  - **已知偏差（已登记）**：浮层不做平台判定，同时接受 Meta 与 Ctrl——非本平台键会“关浮层但不打开面板”，属无害噪声；宁可保持跨平台宽松，也不引入平台检测这一新的注入面。
- **嵌套模态与回焦**由 `media-viewer/modal.ts` 管理。Tab 和 Shift+Tab 跳过无法聚焦的控件，无可用控件时回到查看器本身。正常关闭顶层查看器时优先回到打开它的控件，最后一层可用 `restoreFocus` 指定回焦。销毁部件时调用 `closeMediaViewerFor(host)`，跳过回焦。若焦点丢失，剩余查看器可在下一次 Tab、Shift+Tab 或 Escape 时恢复处理，位于上方的宿主原生对话框优先。
- **浮层控件的可键盘达性 vs 文档内控件约定（不得混淆）**：
  - 浮层是**宿主级 UI**：挂在 `document.body` 上、不在 `.cm-content` 内，因此**不适用**“文档内可聚焦控件必须 `tabIndex=-1`”的约定（那个约定是为了不让文档内容参与浏览器 Tab 链）；
  - 恰恰相反：一个声称 `aria-modal="true"` 的 dialog 内**必须有可 Tab 达的控件**（关闭 / 编辑源码），否则键盘用户无法抵达入口，`aria-modal` 就只是断言而非事实；
  - 因此 `focusable-controls-convention` 的扫描根**只含** `src/wysiwyg` 与 `packages/syntax-plugins/src`，**不包含** `src/media-viewer`——把后者纳入会反向逼着模态按钮取 `tabIndex=-1`（历史上曾误这么做过，见[焦点护栏 AC12](../specs/mermaid_media_viewer_acceptance.md#焦点护栏-ac12)）。
- **几何不变量（e2e 才能守）**：
  1. `--zoom-pan` 下舞台必须与浮层根**重合**（`position:absolute; inset:0`）：媒体盒的绝对定位包含块必须是 `position:fixed; inset:0` 的根，其 padding-box 原点即视口 (0,0)；若舞台保持 `position:relative`，媒体移出流后舞台收缩为 0×0、被根居中 ⇒ 包含块原点变成视口中心，图形被整体偏移半个视口（曾实测 `left=500, top=250` @1000×500）。
  2. mermaid 的 SVG 根带 `width="100%"` 与内联 `max-width`，其**布局盒 ≠ `viewBox`**；注入时必须归一化宽高到 `viewBox` 并清掉内联上限，否则 `fit:"width"` 数值上算对、视觉上不铺开（曾实测只到视口宽 19.7%）。
  3. 以上两条只能由 e2e 的 `getBoundingClientRect` 断言守护（node 无 CSS 布局）；**只断言宽度比是无效的**（对 translate 位移盲）。
- **静态模式（图片路径）单一 sizing 权威**：`zoomPan:false` 时会话**不得**施加任何变换，尺寸完全由 CSS 拥有（`__media--image` 的 `max-width/max-height + object-fit` 加舞台 flex 居中）；两套 sizing 叠加会二次缩放并整体偏移（评审 BLOCK 过一 次）。
- **图形编辑**：插件声明 `graphicalEditor` 与图种，按钮用 `providerId` 和 `target` 请求编辑器会话。工具栏编辑已有 block 时传 `record`；宿主插入图表时传 `create`，由 provider 提供初始源码。图形草稿只在确认且校验通过后作为单次 Markdown 编辑提交。
- **平移限位**：`zoomPan.panMargin` 缺省为 `0.1`。每轴用它乘以视口与缩放后媒体尺寸的较小值，作为拖动到边缘时仍可见的最小距离。有限的 `0` 有效，非有限值回退到默认值。

---

## 7. 插件启用/禁用与动态热重载体系 (`setSyntaxPlugins`)

### 7.1 核心交互层零破坏重配
- **第一性原理**：用户在设置菜单切换插件开启/关闭时，严禁通过销毁重建 CodeMirror Editor DOM 节点实现。
- **Compartment 动态重配**：
  - 通过 `ports.setSyntaxPlugins(plugins)` 原子化替换**声明式**命名空间里的插件列表（命令式注册的 `ports.addSyntaxPlugin()` 不受影响，二者共享同一 registry 与 id 空间）；
  - 触发 `markdownLanguageCompartment.reconfigure(...)` 注入重新组装的 Lezer Markdown 语法扩展，以及 `syntaxPluginRegistryCompartment.reconfigure(...)` 更新 Facet 映射；
  - 派发 `refreshMarkdownParseCoverageEffect` 触发底层 AST RangeIndex 增量重新解析，派发 `refreshWysiwygProjectionEffect` 即时原位重绘投影；
  - 彻底保留用户当前选区、光标位置与历史撤销记录。
- **幂等性守卫**：比对前后插件 ID 清单，相同清单不发起冗余重配与重排。

### 7.2 元数据规范与设置接入
- `@md-editor/syntax-plugins/metadata` 导出 `OFFICIAL_SYNTAX_PLUGINS_METADATA` 与类型契约，清晰标明官方出品标识、特性标签与语法提示；
- 桌面端设置（`AppSettings.plugins`）通过 Tauri 与本地 JSON 持久化，利用 `APP_SETTINGS_CHANGED_EVENT` 跨窗口即时广播；
- UI 交互采用 Claude Design 与 OpenDesign 风格设计：高精纯矢量 SVG 图标（零 Emoji）、平滑圆润 Switch 滑块动效与“更多插件开发中”未来探索卡片。

---

## 8. 文本高亮插件规范 (`highlightPlugin`)

### 8.1 语法范畴与 CommonMark Delimiter Run 规则
- **语法范畴**：`==高亮文本==`，遵循 Obsidian 与 Typora 事实标准（映射为 HTML `<mark>` 标签）；
- **定界符防误触与解析算法**：
  - 定界符为连续的两个等号 `==`（ASCII 61）；
  - 连续 3 个及以上等号（如 `===`）不解析为高亮标记，防止破坏标题底线或自定义分隔；
  - 遵循 CommonMark 强调（Emphasis）空白与标点环视规则（开定界符后不可紧贴空白，闭定界符前不可紧贴空白）；
    标点分类与 flanking 判定**复用核心导出的 `resolveCjkFriendlyDelimiterSides` / `readDelimiterNeighbors`**
    （中文标点邻接场景与 `**粗体**` / `~~删除~~` 同口径，不再在插件内复刻正则；规则与已知边界见
    [CJK 友好强调契约规范](../specs/cjk_friendly_emphasis_spec.md)）；
  - 配置 `after: "Emphasis"`，原生参与 Lezer 行内定界符配对树，自洽支持与粗体、斜体嵌套（如 `==**粗体高亮**==` 或 `**==高亮粗体==**`）；
  - 反斜杠转义 `\==` 安全保持纯文本。

### 8.2 所见即所得就地编辑契约
- **节点策略**：
  - `Highlight` 节点采用 `renderPolicy: "inline-visible-markers"`，`editPolicy: "native"`，`interactionPolicy: "text"`；
  - 标记节点为 `HighlightMark`，区间策略为 `between-markers`；
- **装饰与渲染**：
  - 内容区间由核心 `buildInlineStyleDecorations` 自动赋予 `cm-md-inline cm-md-highlight`；
  - 定界符区间赋予 `cm-md-marker cm-md-marker--highlight`，在未聚焦时光滑浅显半透明显示，光标移入时即时原位编辑；
  - CSS 自适应明亮模式（柔和黄色荧光）与暗黑模式（柔和琥珀黄）；
- **快捷键联动**：
  - 与 `@md-editor/editor` 现有的 `toggleHighlight`（`toggleInlineMarkup("==")`) 与 `Mod-Shift-h` 快捷键完全闭环；
- **静态渲染一致性**：
  - 在 `packages/editor/src/static/render.ts` 中同步配置 `marked` 的 inline highlight 扩展，使静态导出与 QuickLook 快速预览保持 100% 视觉一致。



