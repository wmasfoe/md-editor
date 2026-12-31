# Inkpoint 设计规范（Design System & Interaction Contract）

## 1. 事实来源与权威地位

- **状态**：唯一视觉与交互设计事实来源（Active / Canonical Source of Truth）
- **最后更新**：2026-12-20
- **产品名**：Inkpoint（仓库、bundle id 与 Homebrew cask token 仍为 `md-editor`）
- **中文意象**：墨点。官网可用作副标或释义；不要写成「Inkpoint / 墨点」双商标，界面词标只保留 `Inkpoint`。
- **官网词标**：Fraunces；`Ink` 斜体、`Point` 正体；`o` 是固定墨点（`--color-blot`，外形与暹罗猫棕呼应，不要改）。水墨洇开、淡墨和朱文印只加在字母与落款上，不要套到这滴 `o` 上。
- **官网中文**：霞鹜文楷（`LXGW WenKai`）。拉丁正文仍走 Inter，词标拉丁仍走 Fraunces。
- **覆盖界面**：macOS 桌面主外壳（及 Windows / Linux 优雅降级）、可收起通顶文件/大纲侧栏、单行悬浮顶栏、单一 CodeMirror 6 编辑器、主编辑区文档引用关系图谱、资源预览、欢迎状态、设置窗口、命令面板、确认弹窗、uTools 轻量插件外壳与原生菜单。
- **规则优先级与演进说明**：
  - 本文件是 Inkpoint 所有界面重构、新增页面与新增功能的**最高视觉契约**；
  - 本文件正式确立 **「macOS 原生纸墨风（无边框静默控件 + 克制磨砂浮层）」** 设计体系，并**取代**历史整理记录 [unslop_desktop_ui_pass.md](./docs/agent/design/unslop_desktop_ui_pass.md) 中「桌面端一刀切禁用 `backdrop-blur`」的旧约束；其他去 AI 味规范（禁用 emoji 图标、句首大写、4px 栅格、禁用 `transition-all` 等）继续有效并已吸收进本文件。
  - 项目级设计技能（`.agents/skills/`，以仓库实际存在为准）：`impeccable`、`apple-design`、`emil-design-eng`、`review-animations`。任何 agent 修改或新增界面前，必须以本文件为首要契约，按第 7 节选择施工模式并完成视觉自检，结合这些技能执行与审查。
  - **旧玻璃控件做法已下线**：折射位移 / 镜面高光弧 / 悬浮水滴玻璃圆泡这套做法（`.agents/skills/liquid-glass-ui-design`）已不属于必守技能清单；外观设置里的 `liquidGlassEnabled` 开关与 `data-liquid-glass="off"` 属性也已一并移除。浮层材质一律以本文件 §3.3 为准，透明度降级统一走系统 `prefers-reduced-transparency`。

---

## 2. 品牌人格与美学总纲

### 2.1 核心方向：macOS 原生纸墨风（无边框静默控件 + 克制磨砂浮层）

Inkpoint 是面向技术写作者、文档维护者与内容创作者的**本地优先专注写作工具**，不是缩小版 IDE，也不是通用 Web 管理后台。

- **视觉气质**：`温润、克制、纸墨有致、原生轻盈`（避免空洞词如“现代、高端、酷炫”）。
- **材质世界观（Paper & Ink + Restrained Translucent Overlays）**：
  - **纸面即主角**：编辑器主画布如同案头铺开的宣纸（浅色）或夜灯下的暖炭墨台（深色），保持 **100% 纯净、无噪点、无玻璃滤镜干扰**，把全部对比度与注意力留给文字。
  - **色阶替代重框**：导航侧栏与写作画布之间、设置分组之间、代码块与正文之间，优先通过**温润的表面色阶差**与**极淡发丝边（`--theme-hairline`，opacity ≤ 8%）**区分层级，**彻底淘汰 1px 实线网格切分和旧式 Web 后台边框牢笼**。
  - **静默无边框原生工具图标**：顶栏与侧栏顶部/底部的全部图标按钮采用统一的 macOS 原生无边框工具栏语汇（常态纯图标无描边无投影，悬停柔和圆角浅底，激活态柔和浅底 + 朱砂强调），绝不在哑光侧栏上强套描边圆球或“为了玻璃而玻璃”的塑料气泡。
  - **克制磨砂仅用于真浮层**：只在真正盖在正文文字上方的临时浮层（命令面板、大纲 Popover、下拉/右键菜单、确认弹窗）使用轻盈的原生式半透明磨砂材质（自动遵循系统 `prefers-reduced-transparency`），绝不蔓延到大片背景、常驻侧栏按钮或文本容器。
- **信任信号**：清晰的文件身份、明确的已保存/未保存状态、Markdown/MDX 无损处理、可预测的键盘行为和可撤销操作。

### 2.2 不可妥协的视觉红线（Anti-Patterns — 严禁出现）

任何后续开发（含新增页面、新弹窗、新面板、新组件）只要触犯以下任一条即视为验收不通过：

1. **严禁 Web 后台式重边框与格子切分**：禁止在顶栏、侧栏底部、表单输入框上堆叠高对比度 `1px solid` 实线边框（如旧版 `border-[var(--theme-border-strong)]` + `h-[30px] rounded-[5px]` 表单），禁止主编辑区顶栏画硬 `border-b` 切断画布。
2. **严禁在侧栏堆砌文字宽滑块或描边玻璃圆泡**：侧栏顶部「文件 / 大纲 / 搜索」与底部「排版 ↔ 源码 / 偏好设置」一律采用**与主顶栏统一的 macOS 原生无边框图标按钮**（常态零边框零阴影，激活态 `--theme-primary-soft` + `--theme-primary`），禁止重新引入占满宽度的文字药丸轨道滑块，也禁止在哑光侧栏上加带描边/强反光阴影的白色圆泡按钮。
3. **严禁左侧文件树 / 大纲出现横向滚动条或底部灰带**：滚动容器必须显式 `overflow-x: hidden`，行内 `min-w-0 truncate`；底部柔和渐隐必须用**独立叠加渐变层**，禁止直接对滚动容器挂 `mask-image` 裁切原生滚动条轨道。
4. **严禁圆角容器叠单侧 `border-left` 产生“上下弯钩”**：引用块（`blockquote`）、提示卡片（Callout / Alert）或任何需要左侧竖线的块级元素，**左侧竖线必须 100% 笔直**（采用左直右圆 `border-radius: 0 10px 10px 0` + 独立直边竖条），禁止对四角圆角盒直接画 `border-left`。
5. **严禁 AI 模板化装饰（AI Slop）**：禁止彩色渐变文字、紫色/霓虹光晕、无意义呼吸/循环漂浮动画（仅标题栏 AI 真实后台异步任务指示灯除外）、emoji 充当 UI 图标、全大写加宽字距标签（`uppercase tracking-widest`）、圆角选中行同时叠左侧竖条 + 右侧圆点双重装饰、同屏出现“既加 1px 强边框又加浓阴影”的幽灵卡片。
   - **白名单例外（属主拍板）**：AI 引擎首次启用（`0 → 1`）的一次性液态玻璃折射单环 + 窗口四周液态流光仪式，以及 `1 → 2` 时卡片内的轻量呼应，属于明确白名单例外——仅触发一次、结束后即刻卸载零常驻循环，并自动遵循 `prefers-reduced-motion` 与 `prefers-reduced-transparency` 降级。
6. **严禁对布局属性做过渡动画**：禁止 `transition-all`，禁止动画 `width`、`height`、`flex-basis`、`top`、`left`、`margin`（仅动画 GPU 合成属性 `transform`、`opacity`，以及轻量颜色/背景过渡）。
7. **严禁在代码里硬编码颜色或另建第二套 CSS 变量前缀**：所有颜色、圆角、阴影、玻璃材质必须消费现有 `--theme-*` 体系。

---

## 3. 色彩、主题与液态玻璃材质系统

### 3.1 出厂默认双主题（精调「宣纸」与「炭焙」）

- **出厂默认值**：`apps/desktop/src/app/settings/theme/defaults.ts` 与首屏兜底 `apps/desktop/src/styles.css` 默认使用精调后的 **`paper-light`（宣纸）** 与 **`charcoal-dark`（炭焙）**，彻底消除启动闪白或冷蓝灰后台观感。
- **向后兼容**：老用户已持久化的主题选择不受影响；所有既有内置主题（`kami-light`、`kami-dark`、`github-light`、`gothic-light`、`night-dark`）及自定义 CSS 完整保留，并统一继承新增的 `--theme-hairline*` 与 `--theme-glass-*` 语义变量（带平滑回退）。

#### 核心语义令牌精确数值表

| 令牌 | 宣纸 `paper-light`（浅色默认） | 炭焙 `charcoal-dark`（深色默认） | 用途说明 |
| :--- | :--- | :--- | :--- |
| `--theme-surface` | `#faf8f4` | `#191715` | 主写作画布底色（100% 纯净纸感，无玻璃滤镜） |
| `--theme-bg` | `#faf8f4` | `#191715` | 根窗口底色，与画布浑然一体 |
| `--theme-chrome` | `#f1eee7` | `#131210` | 通顶侧栏与设置导航底色（比画布微沉一层，靠色阶而非粗线分隔） |
| `--theme-bg-muted` | `#f3efe8` | `#201d1a` | 代码块正文、表头、分组轻容器底色 |
| `--theme-card-bg` | `rgba(255, 254, 251, 0.76)` | `rgba(34, 31, 28, 0.76)` | 设置页分组卡片（Grouped Inset Card）底色 |
| `--theme-title` | `#181614` | `#f4efe6` | 一级文字（标题、文件名、激活态文本、主标签） |
| `--theme-text` | `#34302b` | `#dcd6cc` | 正文与常规可读文本（满足 WCAG AA ≥ 4.5:1） |
| `--theme-muted` | `#686158` | `#a69e94` | 二级辅助说明、次级标签、大纲/图标常态（在画布与侧栏均 ≥ 4.5:1 AA） |
| `--theme-control-subtle` | `#716a61` | `#8e867c` | 弱化元信息、设置副说明、目录头标签、占位提示、代码注释/行号（全场景 ≥ 4.5:1 AA） |
| `--theme-disabled` | `#b5afa6` | `#565048` | 禁用态控件文字与图标 |
| `--theme-primary` | `#9b2c3e` | `#d4657a` | **墨点朱砂**强调色（仅用于激活选中、光标、焦点环、主按钮、关键标识） |
| `--theme-primary-fill` | `#9b2c3e` | `#b84b60` | 主实心按钮填充底色（白字对比度达标） |
| `--theme-primary-soft` | `rgba(155, 44, 62, 0.09)` | `rgba(212, 101, 122, 0.14)` | 文件树选中胶囊底色、命令面板高亮行 |
| `--theme-primary-selected` | `rgba(155, 44, 62, 0.18)` | `rgba(212, 101, 122, 0.28)` | 编辑器文本选区高亮 |
| `--theme-hover` / `--theme-control-hover` | `rgba(34, 29, 24, 0.045)` | `rgba(244, 239, 230, 0.055)` | 轻悬停底色 |
| `--theme-control-active` | `rgba(34, 29, 24, 0.08)` | `rgba(244, 239, 230, 0.09)` | 按下态 / 中性激活底色 |
| `--theme-hairline` | `rgba(34, 29, 24, 0.065)` | `rgba(244, 239, 230, 0.075)` | 侧栏分界、表头底线、浮层内分隔线 |
| `--theme-hairline-soft` | `rgba(34, 29, 24, 0.045)` | `rgba(244, 239, 230, 0.045)` | 设置卡片内行间分隔线、表格数据行细线 |
| `--theme-border` | `rgba(34, 29, 24, 0.08)` | `rgba(244, 239, 230, 0.09)` | 常规弱边框（供兼容旧引用，不得加黑加粗） |
| `--theme-border-strong` | `rgba(34, 29, 24, 0.14)` | `rgba(244, 239, 230, 0.16)` | 仅用于聚焦描边或明确需要框线的场景 |
| `--theme-danger-text` / `--theme-danger-bg` | `#b53333` / `rgba(181, 51, 51, 0.09)` | `#f07178` / `rgba(240, 113, 120, 0.14)` | 删除、错误与危险确认语义色 |

### 3.2 语义色收敛（严禁硬编码 GitHub 饱和色）

Callout / Directive / 状态提示色必须通过语义变量注入，随纸墨浅/深色自动调和：
- `info` / `note`：墨青/青石调（浅 `#2e5c7a`，深 `#6ba4c9`，底色取 `6%–8%` 同色相柔底）；
- `tip`：竹青调（浅 `#2f6b4b`，深 `#6bb88c`）；
- `important`：墨紫/朱砂调（默认承接 `--theme-primary` 或温润黛紫浅 `#64478c` / 深 `#a98ce0`）；
- `warning`：赭黄调（浅 `#9c631c`，深 `#d9a05b`）；
- `danger` / `caution`：走 `--theme-danger-text` 与 `--theme-danger-bg`。

### 3.3 浮层轻磨砂材质规范与无障碍降级契约

#### 仅允许使用半透明磨砂的落点（白名单）
仅在**真正覆盖在正文或界面上方**的临时浮层使用轻盈的 macOS 原生式半透明磨砂（`.ink-glass-surface`）：
1. **命令面板（`⌘K`）**；
2. **大纲 Popover、顶栏「更多操作」菜单、文件树右键菜单、完整文件名提示气泡**；
3. **模态确认对话框**（插入表格、外部冲突、链接修复、中文排版、删除/安装确认）；
4. **macOS 听写预览浮条**（编辑区底部居中、实底主题表面、不夺焦、冲突时避让插入点；底部使用纯色主题表面而非半透明磨砂，避免旧正文透字）。浮条常态 `pointer-events-none` 不干扰编辑；**唯一例外**是「权限/可用性」错误态（`permissionRequired` / `microphoneDenied` / `speechDenied` / `unsupported` / `unavailable`）——该态切换为 `pointer-events-auto`，并在状态栏右侧给出一颗克制的动作轻按钮，点击即关闭浮条：**系统级权限/听写问题**（`microphoneDenied` / `speechDenied` / `unavailable`）按钮文案为「打开系统设置」，直达对应 macOS 系统设置面板（麦克风 / 语音识别 / 键盘听写）；**应用内授权/语言切换**（`permissionRequired` / `unsupported`）按钮文案为「打开设置」，跳到「设置 → 编辑器 → 语音输入」卡片。

> **严禁把磨砂或玻璃描边套到**：主写作画布、常驻侧栏图标按钮（顶部文件/大纲/搜索、底部模式切换/设置）、大面积设置内容背景、文件树/大纲普通列表行、代码块或表格内部。所有常驻工具图标一律采用无边框静默图标语汇。

贴边箭头（§5.2.1）属于**常驻控件**，不使用磨砂：它只显示箭头墨迹，背景透明，无底板、边线或投影；画布保持连续。

#### 浮层轻磨砂 Token 契约
```css
/* 浅色宣纸下浮层轻磨砂令牌 */
--theme-glass-blur: blur(18px) saturate(160%);
--theme-glass-surface: rgba(252, 250, 246, 0.88);
--theme-glass-outer: rgba(34, 29, 24, 0.08);
--theme-glass-shadow:
  0 12px 32px -10px rgba(28, 24, 20, 0.16),
  0 2px 6px rgba(28, 24, 20, 0.06);

/* 深色炭焙下浮层轻磨砂令牌 */
--theme-glass-blur: blur(18px) saturate(160%);
--theme-glass-surface: rgba(36, 33, 30, 0.88);
--theme-glass-outer: rgba(244, 239, 230, 0.1);
--theme-glass-shadow:
  0 16px 40px -10px rgba(0, 0, 0, 0.56),
  0 2px 8px rgba(0, 0, 0, 0.3);
```

#### 系统「降低透明度」降级契约
- 不在外观设置中增加多余的玻璃开关；直接自动遵循操作系统级 `@media (prefers-reduced-transparency: reduce)`：启用降低透明度时，浮层自动平滑退化为纯净不透明纸面（`--theme-glass-blur: none; --theme-glass-surface: var(--theme-surface);`）+ 极淡发丝边 + 轻投影，**不破坏布局、对比度或可点击区域**。

### 3.4 发丝线只做氛围，不承担结构分隔（Hairline ≠ Structural Divider）

- **语义定位**：发丝线（`--theme-hairline` 浅色 `rgba(34, 29, 24, 0.065)` / 暗色 `rgba(244, 239, 230, 0.075)`）**只承担氛围与视觉节奏**（侧栏分界、表头底线、浮层内分隔），**不承担结构性分隔语义**：它对底色的对比度仅约 `1.1:1–1.2:1`（实测浅色 `1.13:1`、暗色 `1.20:1`），远低于 WCAG 2.2 对非文本内容要求的 `3:1`，无法被可靠感知。
- **结构边界必须独立成立**：凡「必须被感知」的结构边界（表格行、面板分界、控件轨道），必须由**色阶差（`--theme-chrome` / `--theme-bg-muted` / `--theme-card-bg`）、实色填充或对比足够的描边（`--theme-border-strong`）**承担；把发丝线整条去掉后层级仍须成立，发丝线只能是叠加的修饰层。
- **与表格规范对齐**：§6 的 GFM 表格已满足本规则（表头底色承担结构、发丝线只做行间节奏）；新增或改造表格时，**表头与数据区的分界不得只靠发丝线**，必须同时有色阶差或实色支撑。
- **红线**：禁止把发丝线当作唯一的结构分隔手段（例如只靠 `--theme-hairline` / `--theme-hairline-soft` 区分面板边界或表格分区），否则在低对比度显示器与弱视力条件下层级会整体丢失。

---

## 4. 空间、栅格、排版与动效系统

### 4.1 间距与尺寸栅格

- **基础栅格**：全站严格遵循 **4px 步长**（`4 / 8 / 12 / 16 / 20 / 24 / 32`），小控件微调允许 2px 步进，禁止出现 `mt-[13px]`、`h-[30px]`、`rounded-[5px]` 等破坏节奏的零散魔数。
- **外壳关键尺寸**：
  - 主编辑窗口统一顶栏高度：**`40px` (`h-10`)**（主顶栏与侧栏顶行同步）；独立设置 / 关于窗口沿用 **`44px` (`h-11`)** 壳体；原生交通灯基线保持原配置（主窗口与动态窗口统一 `x=9`、`y=18`，未作调整），不据此宣称与 `40px` 顶栏视觉精确居中，详见 [macOS 窗口 Chrome 规范](./docs/agent/architecture/macos_window_chrome_guidelines.md)；
  - 侧栏宽度范围：**`220px – 420px`**，默认 **`272px`**；拖拽自动折叠阈值 **`140px`**（`[140px, 220px)` 为安全贴边区松手停在 `220px` 不误折，拖破 `< 140px` 进入无打扰折叠预提示态）；
  - 侧栏顶行最小宽像素账（`220px`）：左交通灯安全区 `76px` + 右边距 `10px` + 3 钮组 `88px` = `174px`，稳定保留 **`46px` 拖拽空白**，全宽度无需折叠合并；
  - 文件树与大纲行高：**`32px` (`h-8`)**，行外左右内凹 **`8px` (`px-2`)**，行间距 `2px`；
  - 顶栏与侧栏全部工具图标按钮统一 **`28×28px` (`size-7 rounded-lg`)** 无边框静默图标语汇；
  - 折叠态边缘箭头：箭头盒 **`32×40px`**（定稿 2× 档），无底板；焦点环盒 `32×60px`，可点击面积 **`32×96px`**，感应触发区 **`32px × min(240px, 正文区 50%)`**（详见 §5.2.1）；
  - 设置页分组行高：**最小 `46px`**，分组卡片间距 `20px–24px`，卡片圆角 `12px` (`rounded-xl`)；
  - 浮层面板 / 弹窗圆角：**`14px–16px`**（命令面板 `rounded-2xl`，确认弹窗/Popover `rounded-xl`），菜单内行项圆角 **`8px` (`rounded-lg`)**（遵守嵌套圆角公式 `R_inner = R_outer - padding`）。

### 4.2 排版规范（Typography）

- **字体角色分工**：
  - **界面外壳（UI Chrome）**：清晰中性的系统无衬线栈（`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif`），不在菜单/按钮/表单标签上使用花哨展示字体；
  - **正文画布（WYSIWYG Prose）**：支持用户自定义，纸墨默认优先中英文舒展混排栈（宣纸支持 `LXGW WenKai` 优雅回退至系统无衬线/衬线），正文可读栏宽 `680px–860px`（默认 `760px–820px`），行高 `1.62–1.72`；
  - **源码与等宽数据（Code / Metrics / Shortcuts）**：`ui-monospace, "SF Mono", Menlo, Monaco, "JetBrains Mono", Consolas, monospace`，所有数字（字数、行号、步进器、表格数字、快捷键、版本号）必须开启 **`font-variant-numeric: tabular-nums`**。
- **字重与大小克制**：
  - 界面文字只用 **`400`（正文/默认项）** 与 **`500`（标题/激活项/标签）**，仅设置页一级分组标题与编辑器大标题可使用 **`600`**；
  - **禁止在列表选中态通过改变字重（如 `400 → 560`）造成横向抖动**；
  - **句首大写（Sentence case）**：禁止所有 `uppercase` + 宽字距分组小标题；
  - **字距（Tracking）**：仅 `≥ 20px` 的大标题使用负字距（`-0.015em` 至 `-0.025em`），小号 UI 文本（`11px–14px`）严禁负字距。
  - **正文字号可调 / 行高待后续**：正文字号可在设置中调整（`13–22 px`），实现依据为 `packages/app-ui/src/themes/editor-fonts.ts` 的 `WYSIWYG_FONT_SIZE_MIN` / `WYSIWYG_FONT_SIZE_MAX`；行高仍待后续，目前只有主题令牌给定的 `1.62–1.72`，尚未开放为用户可调项。

### 4.3 动效与微交互规范（遵循 `apple-design` + `emil-design-eng`）

| 交互类型 | 曲线与时长 | 强制要求 |
| :--- | :--- | :--- |
| 按钮按下反馈 (`:active`) | `100–140ms cubic-bezier(0.22, 1, 0.36, 1)` | `transform: scale(0.94 ~ 0.97)`，落指即有触感反馈 |
| 悬停与颜色切换 | `120–150ms ease-out` | 仅过渡 `background-color, color, border-color, box-shadow` |
| Popover / 下拉菜单 | `150–180ms cubic-bezier(0.22, 1, 0.36, 1)` | 起始 `scale(0.96) + opacity: 0`（严禁从 `scale(0)` 弹出），且 **`transform-origin` 锚定触发按钮方向** |
| 命令面板（`⌘K`）等高频键盘面板 | **极速 `0–120ms`** | 每天触发上百次的操作绝不拖泥带水；键盘上下移动选中项零动画延迟 |
| 侧栏**收起** | `280ms` `--motion-ease-panel` | **t0 一次性切布局**：aside 脱流成覆盖层 `translateX(0→−W)`（W = 触发时的实际宽度，含拖拽后的宽度，不写死 `272`），主区在**同一帧**拿到终态宽度；内容列外层与顶栏标题块 FLIP `translateX(dx→0)`（dx 实测）。禁止动画 `width / flex-basis`，禁止整块降 opacity（滑出窗口自然消失） |
| 侧栏**展开** | `260ms` `--motion-ease-panel`（aside 整块淡入 `0→100ms` `--motion-ease-out`；内容容器 `60–240ms` `translateX(-8px→0)` + 淡入，整块一个动画） | 与收起对称：t0 切到展开终态（主区用 `padding-left` 撑出侧栏的槽），aside 以覆盖层从 `translateX(−W)` 进来；260ms 结束回文档流（与覆盖层同像素、无跳变）并解除 `inert` |
| 边缘箭头显现 / 消失 | 显现 `160ms`（opacity + `translateX(-6px)→0`）；消失 `120ms`（仅 opacity） | 进入延迟 `120ms`、离开延迟 `240ms`；点击展开后指针离开触发区一次之前不再显现 |
| 减弱动态效果 | `@media (prefers-reduced-motion: reduce)` | 取消所有位移 / 缩放，仅保留 `120ms` 的 `opacity` 淡入淡出或静态切换 |

**统一曲线令牌**（`apps/desktop/src/styles.css`，与 `sidebar-reveal-geometry.ts` 的 `EASE_*` 逐字对应；WAAPI 的 `easing` 不接受 `var()`，因此 JS 侧保留同值字面量）：

```css
--motion-ease-panel: cubic-bezier(0.32, 0.72, 0, 1);   /* 结构性运动：侧栏整体、主区 FLIP */
--motion-ease-out:   cubic-bezier(0.22, 1, 0.36, 1);   /* 小元素淡入：箭头显现、aside 淡入、内容浮入 */
```

> 命名带 `--motion-` 前缀是刻意的：Tailwind v4 的 `@theme` 已占用 `--ease-out` / `--ease-in-out`，在 `:root` 里覆盖会把全站所有 `ease-out` 工具类一起改掉。

**FLIP 锚点**：主区内容列与顶栏标题块都按**中心**对齐（`旧中心 − 新中心`），不是左缘。可读列是居中的（§6：`.cm-content` 全宽 + 对称内边距形成最大 `820px` 列），按左缘对齐会让正文在 t0 先跳半个侧栏宽（1280 宽实测 `136px`），再用 280ms 滑回来。

---

## 5. 桌面壳体与核心组件设计规范

### 5.1 单行 `40px` 悬浮主顶栏（`AppTitleBar` + `EditorTitleBarControls`）

- **结构**：主编辑窗口高度统一 `40px` (`h-10`)，**无 `border-b` 实线**，采用顶部渐隐背景遮罩（`linear-gradient(to bottom, var(--theme-surface) 62%, transparent 100%)`），正文向上滚动自然柔化隐入顶栏下方；独立设置 / 关于窗口沿用 `44px` (`h-11`)。
- **左侧**：
  - 侧栏**展开**时，紧接侧栏右缘保留一颗 **`28×28` 收起侧栏图标按钮**（原 `ChevronLeft` 线性图标 `14px`/描边 `1.5`、`rounded-lg`、静止透明 + `--theme-muted` 图标；hover 叠 `--theme-control-hover` + `--theme-title`；pressed 叠 `--theme-control-active` + `scale(0.96)`；`focus-visible` 外画 `2px` `--theme-primary`、`offset 1px`），带 `data-sidebar-collapse-button` 作为 e2e 的稳定定位钩子；它保留编辑壳层原本的线性图标语言，**不与左缘箭头（§5.2.1）共用笔形**，也不新增第 4 颗侧栏顶行按钮；
  - 侧栏**收起**时这颗**不渲染**，顶栏左侧只保留 macOS 交通灯 `76px` 安全区：折叠后鼠标入口只有窗口左缘的箭头（§5.2.1），不再并置第二颗展开图标；快捷键 / 命令面板 / 原生菜单仍可展开；
  - 展开时这颗按钮在 `140–260ms` 紧随侧栏滑入而淡入（`opacity 0→1`，`120ms`，延迟 `140ms`，`--motion-ease-out`），不位移、不缩放，不撑动顶行高度。
- **居中标题区（不遮挡契约）**：
  - 文件名前置 `6px` 朱砂墨点标识，**仅当前文档存在未保存改动时显示**（已保存无改动时不显示；未保存状态明确可见，不靠单一颜色表达）；红点与未保存 `*` 统一由 `isDirty` 单一来源派生；
  - 文件名占据剩余弹性空间，主名省略但保留扩展名（`.md` / `.mdx`）与未保存 `*` 标记；被省略时支持悬停/聚焦完整名气泡；
  - 标题与右侧控制区至少保留 `8px` 间距，动态图标出现绝不得压住文件名。
- **右侧控制区（固定 + 动态契约不变）**：
  - 固定图标（从右到左）：更多操作（`⋯`）、大纲、词数（`tabular-nums`）；关系、导出（HTML / PDF / 复制富文本）、版本历史与侧栏显隐收纳在「更多操作」菜单中；
  - **听写不占常驻槽位**：顶栏**没有**麦克风按钮，固定区始终只有词数 / 大纲 / 更多操作。语音输入的配置与授权入口统一收在「设置 → 编辑器 → 语音输入」卡片（仅 macOS 桌面端显示），运行期只在**真的用麦克风时**亮一个动态状态图标（见下）；
  - **听写入口语义**：唯一触发是「在正文长按约 450ms」，没有顶栏按钮、没有键盘快捷键；未开启听写时正文按压完全不被拦截，也不弹任何「点击麦克风开启」提示。开启是显式 opt-in：设置卡片里的开关先请求系统麦克风/语音识别授权，**只有拿到 `ready` 才持久化 `enabled: true`**；被拒/不支持/不可用则保持关闭并给出原因 + 「重试」；其中系统级权限/听写问题（`microphoneDenied` / `speechDenied` / `unavailable`）在「重试」旁同时提供「打开系统设置」轻按钮，直达对应 macOS 系统设置面板，回窗后 `focus` 监听自动重查状态。首次未授权只说明「开启会要求什么」并提供单一「允许听写」；显式授权失败或运行期权限被撤销才展示原因 + 「重试」。首次授权成功用短暂就绪提示，常态就绪不重复显示状态；
  - 动态图标（紧贴固定图标左侧，无预留空槽，先触发者在右）：
    - **软件更新入口**：轻盈柔和的无硬框朱砂微胶囊（`--theme-primary-soft` 柔底 + 左侧 `6px` 朱砂圆点 + 短文案「有更新」，窄窗可压成纯图标，下载中/待重启状态始终保留文字，与文件名同时可见）；
    - **AI 后台活动指示灯**：仅在 AI 启用且确有异步任务时出现，温和呼吸明暗（`prefers-reduced-motion` 下静态）；
    - **语音输入活动指示灯**：仅在「存在活动正文文档 + 非资源预览 + 平台支持 + 设置里已开启 + 正在用麦克风（`preparing` / `listening` / `finalizing`）」时出现，纯状态 `<span>`（`role="status"`、16px `MicrophoneIcon`、1.5 描边、`--theme-primary` 朱砂色、与 AI 指示灯同一呼吸动画与减弱动效降级），无硬框、不可点击、不开弹窗，停麦/结束/失败当帧即消失；与更新、AI 指示灯共用同一套「先触发者在右、不用不占位」排序。

### 5.2 通顶无硬框侧栏（`AppSidebar`）

- **顶行（`40px`，与主区顶栏严格齐平）**：
  - 左侧：macOS 原生红黄绿交通灯区域；
  - 中间：留作原生窗口拖拽区（最小 `220px` 宽仍有 `46px` 空白）；
  - 右侧：稳定保留 **3 个无边框原生风图标**（全宽度不折叠，与主顶栏图标 100% 同一语言，零描边零投影）：
    1. `文件` 图标钮（`size-7 rounded-lg`，未激活透明无框，激活态 `--theme-primary-soft` 柔底 + `--theme-primary` 图标）；
    2. `大纲` 图标钮（同上，点击无缝切换大纲视图）；
    3. 极淡 `13px` 细竖分隔 + `搜索` 图标钮（点击在顶行下方平滑展开简洁无框搜索条）。
  - **「新建文档」按钮位置**：归位到文件树根目录标题行右侧（如 `docs` 行右端微图标），仅在文件视图出现，语境精准且不挤占顶栏。
  - **尺寸实测记录（不改预算）**：三颗按钮组实测宽 **`101px`**（`28+4+28+4+5+4+28`，含 `1px` 发丝竖分隔与其左右 `2px` 外边距），右内边距 `10px`、左交通灯安全区 `76px`，因此 `220px` 最小宽下真实拖拽空白只有 **`33px`**；§4.1 记录的「`88px` 组宽 / `46px` 拖拽空白」已经失真，**留待单独修正**，本轮不为它改动任何 flex 间距或新增顶行按钮。
- **列表滚动区（零横向滚动条铁律）**：
  - 外层 `relative flex-1 min-h-0 overflow-hidden`，内层列表容器强制 **`overflow-y: auto; overflow-x: hidden;`**，使用极细透明轨道样式，绝不出现灰色实底槽或底部横向滚动条；
  - 底部叠加独立 `pointer-events-none` 高度 `52px` 的线性渐变层（`transparent → var(--theme-chrome)`），列表底部留 `56px` 下内边距，让长列表温柔隐入底部悬浮按钮下方。
- **底部对称静默双图标（彻底取消旧版 `border-t` `DocumentBar` 横条与描边圆泡）**：
  - 左下与右下距侧栏边缘各 `12px`，左右对称放置两颗 **`28×28px` (`size-7 rounded-lg`) 无边框原生风图标按钮**（常态透明无框无影，悬停 `--theme-control-hover` 柔底，按下微缩放）：
    - **左下**：编辑器模式切换图标（所见即所得 ↔ 源码模式，悬停 Tooltip 提示当前态与 `⌘/`，处于源码模式时呈现 `--theme-primary-soft` 柔底 + 朱砂图标）；
    - **右下**：偏好设置图标（悬停 Tooltip 提示 `偏好设置 ⌘,`）。
- **拖拽调宽与无打扰自动折叠预提示（`SidebarResizer`）**：
  - 最小停留宽 **`220px`** 与自动折叠阈值 **`140px`** 分离：`[140px, 220px)` 为安全贴边吸附区，预览线停靠在 `220px` 边界，松手稳停于 `220px` 不误折；
  - 拖破 `< 140px` 进入折叠预提示态：无弹窗无文字框打扰，侧栏本体平滑降至 `opacity: 0.45` 并轻左移（`translateX(-6px)`），左缘呈现细朱砂虚线 + 极简左指向收起箭头；拖回 `≥ 140px` 立即复原，松手才真正折叠。

#### 5.2.1 折叠态侧栏边缘箭头（`CollapsedSidebarReveal`）

侧栏折叠后，窗口左缘中部有一颗**只负责展开**的纵向箭头；侧栏展开状态下它不挂载、不出现。折叠态的顶栏不再放展开图标（见 §5.1 左侧），鼠标回去的入口只有这颗箭头，快捷键 / 命令面板 / 原生菜单照旧可用。

**尺寸与位置**

| 项 | 值 |
| :--- | :--- |
| 箭头 | 单条 `currentColor` 填充路径，`viewBox="0 0 16 20"`（按 2× 渲染为 `32×40px`），1× 视觉高约 17px（2× 约 33px），中心夹角 112°，两端 1.5px 渐增至交点 2.2px（2× 渲染 3px / 4.4px） |
| 位置 | `32×40px` 箭头盒距窗口左缘约 0.5px，墨色左缘约 8–9px；正文区垂直居中，无标题栏时按全窗居中 |
| 焦点环 | 独立 `32×60px` 叠层，左侧直角、右侧 12px 圆角，2px 内收 `--theme-primary`；仅 focus-visible，forced-colors 使用系统色 |
| 感应触发区 | 透明 `32px × min(240px, 正文区 50%)`，不侵占顶栏；**只是几何区域，不参与命中测试**（`pointer-events: none`，指针判定走 window 级坐标 + 矩形命中） |
| 可点击面积 | 透明 `32×96px`，宽度跟随视觉盒、从视觉盒上下各扩 18px（不再向右外扩，避免比感应区更宽地侵入正文点击） |

**材质与状态**：无底板、边线、投影。显现及停驻箭头为 `--theme-muted`，hover、pressed 和 focus-visible 仅将箭头提亮为 `--theme-title`。宽窗静止 opacity 为 0；760–959px 静止 opacity 为 0.32 且可点击。焦点环使用独立层而非 button outline，避免 WKWebView 子层遮盖。透明层不得拦截正文指针：热区常驻 `pointer-events: none`，静止态点击窗口左缘必须落到正文（放光标 / 选词）；只有视觉把手在可交互相位（指针显现 / 收起提示 / 窄窗常驻）才 `pointer-events: auto`。

**时序**：指针进入触发区后 **`120ms`** 才显现（滤掉沿左缘移向交通灯 / Dock 的路过）；离开后延迟 **`240ms`**、`120ms ease-out` 淡出（不做位移回缩）；显现为 `opacity 0→1` + `translateX(-6px)→0`，`160ms`（`--motion-ease-out`）；指针在箭头上或键盘聚焦时不消失；点击后立即淡出并在指针离开触发区一次之前不再显现（避免展开时闪回，**该抑制必须在下次折叠时清零**，不能跨折叠周期残留）。

**指针判定（不依赖 `pointerenter`）**：热区与把手是随折叠才挂载的，指针早已停在左缘时浏览器**不会补发 `pointerenter`** —— 旧版「第一次 hover 不显示」、「折叠动画期间 hover / 点击没反应」都源于此。现在统一走 **window 级 `pointermove`（passive）记录最后坐标 + 热区 `getBoundingClientRect()` 命中测试**，并在「热区挂载时 / 侧栏动画结束时 / 停留窗口结束时」各复检一次。

**把手状态机**：`hidden → pending（进入后 120ms 意图延迟）→ shown（指针显现 / 收起提示）→ leaving（离开 240ms 延迟 + 120ms 淡出）`。

- 再次进入 `hidden` 或 `leaving` 时取消离开计时；正在淡出则从**当前 opacity** 回升，不重播显现位移；
- 键盘 `focus-visible` 立即 `shown`，不受延迟影响，直到失焦；
- 侧栏动画刚结束、指针已在热区内 → **同一帧直接 `shown`**，不需要把指针移出去再进一次；
- 侧栏动画期间 aside 是 `inert` 的，但热区仍加载指针；**动画中点热区 / 把手 = 再次展开**，不得吞掉点击（此时把手已经是可见的提示相位）；
- 展开时把手 `100ms` 淡出 + `scale(0.96)`（origin left center）后卸载；`prefers-reduced-motion` 下去掉缩放与位移。

**收起不播飞行**：侧栏收起时**没有 ghost、没有弧线、没有起飞底色**（飞行层已整体下线）。侧栏照旧 `280ms` 整块滑出，左缘把手在 **t=0** 就进入「提示」相位：`opacity 0→1` `120ms` 淡入（前 `280ms` 被滑出的侧栏遮住，随侧栏离开自然露出来），停留 **首次 `2400ms`** / 之后每次 **`900ms`**，再 **`120ms`** 淡回静止值（`≥960px` 为 0，`760–959px` 为 `0.32`）；单次、不脉动、不循环（§2.2 第 5 条）；启动即恢复折叠不重放。顶栏那颗 `‹` 在收起瞬间直接不渲染，没有任何接管图形。

**键盘与焦点契约**：`<button type="button">`，仅折叠时挂载；Tab 可达，聚焦即显现（按 `:focus-visible`：鼠标 / 程序化落焦不点亮箭头）；Enter / Space 展开。**焦点去向的判据只有一条**——这次切换会不会让当前持焦元素消失：焦点在侧栏里（收起后整块 `inert`），或焦点在打了统一标记 `data-sidebar-focus-vacates` 的控件上（顶栏那颗 `‹` 收起按钮、窄窗抽屉遮罩、左缘把手，三者都随切换立即卸载；鼠标点击在 Chromium / WebView2 上也会把焦点落到它们身上）。收起时：有编辑器就移交编辑器，欢迎页还没有编辑器时**回落到刚挂载的左缘把手**，焦点不停在 body；同时经礼貌播报区播报「侧栏已收起，可从窗口左缘展开」（四语言 i18n 键），播报区每次收起都先清空再写入同一句文案，保证 live region 文本真的变化两次，读屏第二次以后也照常播报。展开时：焦点会在这次切换中消失（点把手、或用 ⌘⇧B / 菜单在把手上展开）就把焦点交给侧栏顶行「文件」按钮；焦点本来在编辑器里则不抢（用户可能正在打字）。

### 5.3 文件树与大纲列表（`FileTreePanel` & `OutlinePanel`）

- **统一视觉模型**：两者均采用 `px-2` 左右内凹的 `h-8 rounded-lg` 胶囊行，彻底消除 `OutlinePanel` 顶边直角矩形色块。
- **选中态规范**：采用温润柔和底色（`--theme-primary-soft`）+ 强调文字色（`--theme-primary`）；**移除旧版左侧 `2.5px` 彩条与右侧装饰圆点**，视觉干净高级。
- **目录结构**：文件夹保留旋转 Chevron + 简洁线性文件夹图标 + 极淡树状层级引导线（`--theme-hairline`）；同级文件与文件夹图标严格对齐在同一列。

### 5.4 设置窗口与表单控件体系（`SettingsShell` & `settings/*`）

- **窗口标题契约**：桌面设置窗口的「设置」标题**只在顶部宿主标题栏显示一次**（`showTitleHeader={false}`），不重复画第二条大标题栏。
- **双栏布局**：左侧 `184px–196px` 通透色阶导航栏（`--theme-chrome`，无厚重右边框，改用 `--theme-hairline`），每项配统一 `16px` 线性图标 + 短标签（`rounded-lg` 胶囊选中态）。
- **右侧 Apple System Settings 分组表（Grouped Inset Cards）**：
  - 一级分组标题：`13px / 600`（左缩进 `4px` 对齐卡片内容，简洁明了）；
  - 分组容器：`rounded-xl` + `--theme-card-bg` + 极轻 `0.5px` 发丝边与极弱投影；
  - 组内字段行：最小 `46px` 高，左右两端对齐（左列字段名 `13px / 500` + 辅助说明 `11.5px` 次级色；右列控件），相邻行间只用左右内缩 `14px` 的 `1px` `--theme-hairline-soft` 细线分隔；
  - **现代控件标准（彻底淘汰 `h-[30px] rounded-[5px] border-strong` 老表单）**：
    - 开关：Apple 风格胶囊开关（`36×20px`，激活态使用 `--theme-primary`，滑块平滑缓动）；
    - 步进器（字号设置，同时作用于 WYSIWYG 与源码模式）：柔和无框胶囊底槽（`--theme-hover`）+ `−` / `tabular-nums` 居中数值 / `+` 按钮；
    - 少项单选（如外观模式「系统 / 浅色 / 深色」）：紧凑分组胶囊，选中项带轻液态玻璃/纸面浮起感；
    - 文本输入 / 下拉框：`h-8 rounded-lg`，常态采用极淡发丝边 + 轻背景，仅在 `:focus-visible` 时亮起清晰的 `--theme-primary` 焦点环；
  - **信息架构保留**：本地 MCP 连接配置归入「AI」设置分组。

### 5.5 浮层、命令面板（`⌘K`）与欢迎页

- **命令面板（`CommandPalette`）**：使用克制轻磨砂浮层材质（`rounded-2xl`、`--theme-glass-surface`、`--theme-glass-blur`、`--theme-glass-shadow`，无硬边框），内置分组轻标题、高亮行（`--theme-primary-soft`）与统一 keycap 快捷键胶囊。
- **弹出菜单 / 大纲 Popover / 确认对话框**：统一走轻磨砂浮层（`rounded-xl`），菜单项 `h-8 rounded-lg`，危险操作按钮使用 `--theme-danger-text` / `--theme-danger-bg`，遵循“只在不可逆操作时弹窗”。
- **独立辅窗口首帧与热复用契约（设置窗 / 关于窗）**：
  - Rust 建窗必须根据持久化 `theme.mode` 同步传入原生 `.theme(Light / Dark / None)` 与初始 `.background_color(...)`，确保系统暗色 + App 浅色（及反向组合）下绝不闪黑/闪白且原生滚动条外观一致；
  - `AppTitleBar` 禁止挂首帧颜色渐变过渡，窗口在主题写入并等待合成帧提交后再 `show()`；
  - 设置窗口采用「关闭即 `hide()` 热复用 + 再次打开同步草稿」，且异步化本地 AI 模型磁盘扫描与外网字体加载，保证 `Cmd+,` 响应迅速无阻塞（主窗口关闭时自动销毁隐藏辅窗以确保进程正常退出）。
- **欢迎页（`WelcomeState`）**：居中呼吸构图，顶部为带玻璃柔框的 Inkpoint 墨点徽标 + 词标，简短一句话说明；动作行保留唯一主实心按钮（「新建文档」，朱砂色）+ 轻柔无框次要按钮（「打开文件 `⌘O`」「打开文件夹 `⇧⌘O`」，内嵌 keycap）；下方为无边框最近文件列表（文件名 + 等宽路径）。

---

## 6. 编辑器正文与块级内容排版规范（`packages/editor/src/styles/`）

- **画布几何不变量**：写作面保持全宽 `.cm-content` 维持 CM6 指针坐标精确，通过响应式对称内边距形成最大 `var(--theme-content-width, 820px)` 的可读列；窄窗口保留安全边距且零横向溢出。切换 WYSIWYG / 源码 / 资源预览 / 图谱均不销毁 `EditorView`，保持光标、选区、滚动与撤销栈连续。
- **标题层级**：H1–H4 通过清晰字号比例与段前留白（段前距显著大于段后距）拉开节奏，不靠堆砌超粗字重（`700–900`）或夸张底边框。
- **提示卡片（Container Directive & GFM Alert）与普通引用块（Blockquote）**：
  - **核心视觉规范（杜绝弯钩）**：
    - 提示卡片必须采用 **左直右圆（`border-radius: 0 10px 10px 0`）** + 左侧 **`2.5px–3px` 笔直垂直色条**（上下端点平直，严禁圆角弯钩）；内边距上下 `0.75rem`、左右 `1rem`，标题与正文间距 `0.25rem`，柔和语义浅底（6%–8%），无阴影、无额外工具栏。
    - 普通 Markdown 引用块采用同样笔直的左侧 `2.5px` 半透墨线 + `1rem` 左缩进，文字柔和降一阶对比度，绝不套重边框卡片。
  - **交互披露契约（完整保留）**：
    - 提示卡片标题保持单行内布局，点击或光标进入显示 `:::type title`（GFM Alert 显示 `> [!TYPE] title`），离开后恢复卡片，展开与收起位移不超过 `1px`；
    - 披露跟随主光标，副选区不单独展开；方向键进入标题保留列位置，向下进入正文避开受保护前缀；未编辑时隐藏 `:::` 闭合行仅保留下内边距，光标进入时恢复正常文本行编辑。
- **代码块**：彻底取消旧版四周 `1px` 硬灰边框，改用 `rounded-xl` 柔和纸面色阶块（`--theme-code-bg`）+ 极轻顶栏（`--theme-code-head`）承载语言标签与悬停显露复制按钮；行号开启 `tabular-nums`。
- **GFM 表格**：取消四周厚重黑/灰网格线，改为优雅的横向极淡发丝线（表头底线 `--theme-hairline`，数据行 `--theme-hairline-soft`）+ 轻量表头底色 + 编辑单元格聚焦内环；宽表格仅在 `.cm-md-table-widget__viewport` 内部横向滚动，绝不撑破页面产生全局横向滚动条。
- **Frontmatter 与图片**：Frontmatter 保持无卡片标题的直接可编辑 YAML 区，仅用笔直细竖线区分正文；图片非活动时替换源码、活动时源码与实时预览并存，加载失败展示无边框纯文本占位。

---

## 7. 新增页面与新功能一致性施工指南（给后续所有 Agent 的强制手册）

未来无论是新增功能、二级视图、弹窗、设置面板还是新 Markdown 块级渲染，**必须按以下 5 类模式直接套用，严禁自行发明新视觉语言**：

### 模式 1：新增主编辑区全画布视图（如版本历史、图谱、新仪表盘/预览页）
- **外壳**：复用主区单行 `40px` 无 `border-b` 渐隐顶栏；进入时顶栏标题切换为该视图名称，右侧保留清晰的「返回正文」轻操作（支持 `Esc` 退出并恢复编辑器焦点）。
- **画布**：铺满 `--theme-surface`，内容居中约束最大阅读宽度（表单/详情 `680px–760px`，画布/图谱全宽），严禁在页面外再套一层大卡片边框。

### 模式 2：新增模态弹窗、Popover 或右键菜单
- **先问是否必须用模态框**：能内联或用非阻塞浮层/Toast 解决的，不用模态框。
- **材质**：统一采用轻磨砂浮层类（`.ink-glass-surface`：`--theme-glass-surface` + `--theme-glass-blur` + `--theme-glass-shadow` + `0.5px` `--theme-glass-outer`），自动响应系统 `prefers-reduced-transparency`。
- **圆角与动效**：大弹窗 `rounded-2xl` / 小浮层 `rounded-xl`，内部菜单项 `h-8 rounded-lg`；弹出使用 `scale(0.96) -> 1` + `opacity`（`150–180ms`），Popover 必须设置指向触发器的 `transform-origin`。

### 模式 3：新增设置分组或表单项
- **容器**：必须放入 `SettingsShell` 对应的分组表卡片（`rounded-xl` + `--theme-card-bg` + 内缩 `1px` `--theme-hairline-soft` 行分隔线），严禁裸露平铺或套用旧版 `h-[30px] rounded-[5px]` 强边框输入框。
- **层级**：分组标题 `13px / 600`，字段名 `13px / 500`，说明 `11.5px` `--theme-muted`；控件高度统一 `32px`（开关 `36×20px`）。
- **语言与无障碍**：所有可见文案必须接入 `@md-editor/i18n` 四语言键，禁止硬编码中英文或暴露内部实现词（如 runtime / AST / raw fragment）。

### 模式 4：新增侧栏子面板或列表视图
- **滚动与溢出**：强制 `overflow-x: hidden; overflow-y: auto;`，每行 `h-8 rounded-lg px-2` 内凹胶囊，`min-w-0 truncate`，绝不允许出现横向滚动条。
- **选中与图标**：选中态只用 `--theme-primary-soft` + `--theme-primary`，不加单侧彩条或额外装饰点；图标统一 `@heroicons/react/24/outline` `16px`（小号 `14px`），线条描边 `1.5`，禁止使用 emoji 或 Unicode 符号充当图标。

### 模式 5：新增编辑器 Markdown / MDX 块级渲染
- **边界**：禁止在正文里堆叠高对比度方框卡片或浓阴影；
- **若有左侧强调线**：一律左直右圆（`border-radius: 0 10px 10px 0`）+ 独立笔直竖条，杜绝圆角弯钩；
- **若需背景色阶**：只消费 `--theme-bg-muted` / `--theme-code-bg` / `--theme-primary-soft` 等语义令牌，并同时在 `paper-light`（宣纸）和 `charcoal-dark`（炭焙）下验证可读性。

### 强制 PR 上线视觉自检清单（提交 UI 改动前必须逐条打勾）
- [ ] 全文件无硬编码十六进制/RGB 颜色（特殊兜底 fallback 除外），无未定义 CSS 变量；
- [ ] 无重边框 Web 后台感（无硬顶栏 `border-b`、无 `border-strong` 老式表单、无“强边框 + 浓阴影”叠加）；
- [ ] 侧栏最小宽 `220px` 与窄窗口 `760×520` 下无元素重叠、无横向滚动条、无底部灰带；
- [ ] 所有引用块 / 提示卡片 / 侧线块级元素左侧竖线 100% 笔直无弯钩；
- [ ] 所有可读文案（含次级说明、占位提示、代码注释/行号）满足 WCAG 2.1 AA ≥ `4.5:1`，且浮层在 `prefers-reduced-transparency: reduce` 下降级优雅；
- [ ] 动效仅作用于 `transform` / `opacity` / 颜色，无 `transition-all`，遵守 `prefers-reduced-motion`；
- [ ] 所有按钮具备 `:hover`、`:active` 微缩放与 `:focus-visible` 键盘焦点环；
- [ ] 已在 **宣纸（浅色）与 炭焙（深色）** 两种默认主题下完成实机或 Playwright 截图核验。

---

## 8. 专项功能交互契约（持续生效，重构不得破坏）

### 8.1 图表编辑（Mermaid / 图形化编辑）
- 图表块保留“查看”“编辑”两个入口；源码修改使用源码模式。
- 工具行占据独立空间，画布缩放适配只计算其下方的可用区域，打开表单也不得遮挡图表。
- 常驻添加和连接操作；连线使用画布手势，不设工具栏模式：选中节点后四边中点出现连接点，拖到另一节点建连、拖到空白或按 `Esc` 取消；拖拽虚线吸附到目标节点最近边框并高亮。双击节点就地改文字；双击空白画布出现虚线占位框直接输入名称，失焦或回车提交，`Esc` 取消。内联编辑或占位框中的 `Esc` 只退出该编辑，不关闭整个图表草稿。
- 占位框是输入控件，不是位置承诺：仅做默认自动布局、不保存节点坐标。
- 删除节点或参与者时自动清理关联关系或消息，并保留其他实体与样式；输入法组词中的 Enter 不提交。

### 8.2 文档引用关系（`ReferenceGraphSurface`）
- **位置与范围**：占据主编辑区文档画布，由标题栏「更多操作 → 关系」（`view.showGraph` / `Mod-Alt-G`）进入；进入后标题栏标题变为「文档关系」，右侧仅保留「← 返回正文」。只读已有 Markdown 链接、引用式链接和图片写法，不做自由知识库或 `[[双链]]`。
- **状态保留**：关闭图谱只卸载画布，索引与视图状态保留，底层编辑器保持挂载不丢滚动位置与选区。
- **双视图与交互**：
  - **工作区总览**按文件夹圆环聚类；单击进入该文档局部图，双击打开正文并返回编辑器；
  - **局部图**按引用方向左→中→右分层，单击节点展开一跳不切中心；双击、悬停/右键按钮、左下角按钮或 `Mod+Enter` 打开正文；
  - 节点为文件名胶囊（`26px` 高、`rounded-lg`、`12px` 文本），仅中心节点用 `--theme-primary-soft` + `--theme-primary` 强调；空白处拖拽平移（无滚动条），`Cmd/Ctrl + 滚轮` 与触控板捏合锚定缩放（20%–200%）；键盘支持 roving tabindex、方向键、`Enter`、`Mod+Enter`、`Esc`。
- **文案**：统一用「关系」「引用」「被引用」「局部图」「工作区总览」「打开文档」「返回正文」，不暴露 `index`、`backlink`、`graph` 等实现词。

### 8.3 移动 / 改名后的链接修复
- 只覆盖 Inkpoint 文件树内的重命名与拖拽移动（不阻塞文件操作，无前置确认框）；操作成功后刷新索引并弹出 12 秒非模态提示「N 个文档的 M 处链接可修复」+「查看并修复链接」。
- 图片资产改名同样进入链接修复：`![](assets/old.png)` 随改名改写成新名字；图片改名必须保持自己的扩展名（无扩展名时补回原扩展名，不允许换成另一种图片格式）。
- 正在预览的图片与打开文档同一套跟随语义：**文件树内**改名或移动被预览文件（或其父目录）时，预览跟到新路径（标题同步为新文件名）；被删除或工作区根目录消失时关闭预览，不留指向不存在文件的空面板。预览跟随与链接改写互相独立，未命中本次变更时预览不动。
- 清单按文档分组显示行号与「原地址 → 新地址」，默认全勾可逐条取消；只替换路径前缀并保留 `?query` / `#fragment`，输出强制自检百分号编码；引用式定义按源码范围去重。
- 先原子写未打开文件再推打开文档 buffer，支持会话内单次整笔撤销（撤销前逐文件校验防覆盖外部修改）。

### 8.4 语音输入触感反馈与落笔淡高亮

- **触控板振动反馈（设置 → 编辑器 → 语音输入）**：
  - 设置项「触控板振动反馈」默认开启，持久化为 `dictation.hapticFeedback`（旧配置升级后默认开启，非法值回落默认开启）。关闭后听写全程不触发任何触感；在设置页把开关从关切到开时即时播放一次 `dictationStart` 手感预览，初始化 / 关闭 / 保存均不触发。
  - 桌面端通过通用触感原语 `trigger_haptic_feedback(pattern)` 调用：macOS 优先通过运行时 `dlopen` 动态加载 `MultitouchSupport.framework`（绝不静态链接私有框架），经 `MTActuator` 播放结构化节律；`dictationStart` 为 `0ms actuationID=3 → 42ms actuationID=6`（由轻到强、清脆磁吸落锁），`dictationInterrupt` 为 `0ms actuationID=4 → 68ms actuationID=3`（由明到轻的收束双顿），通用 `levelChange` / `alignment` / `generic` 为单步 `0ms`（`actuationID` 分别 `6` / `4` / `3`）。每次序列在专用串行队列打开可用 actuator，完成后统一 `MTActuatorClose + CFRelease`，不长期持有句柄、不泄漏 IOKit 资源；`dlopen` / 符号缺失、无可用设备或 `MTActuatorOpen` / `MTActuatorActuate` 失败时，自动按同一 `delay_ms` 回落到公开 `NSHapticFeedbackManager`（`NSHapticFeedbackPerformanceTimeNow`），永不报错、永不崩溃。
  - 执行前读取 macOS「触控板触感反馈」系统偏好（`com.apple.AppleMultitouchTrackpad` 及蓝牙键的 `ActuateDetents`）：键缺省按 macOS 默认开启处理，显式为 `0` 时静默跳过、不绕过系统开关。非 macOS 为安全 no-op。
  - **触发节点与零延迟（克制原则）**：权限已就绪（`ready`）时，在正文长按满 450ms 进入 `#startSession` 的瞬间即刻触发一次 `dictationStart`，不等待原生音频引擎拉起；权限 `unknown` / `checking`（初始探测未完成）时延后到该会话首次 native `listening` 事件再触发，同一会话不重复震动。55 秒自动封顶、非静默取消（`Esc` / 失焦 / 隐藏 / 弹窗 / 文档或选区变化等）、权限/启动/识别/最终超时错误统一触发一次 `dictationInterrupt`，同一次失败不得连震两次；`<300ms` 且无转写的极短静默松手只保留阈值处的起振、不补打断震感。`noSpeech`、正常松手写入完成、`level` 电平刷新、`partial` 增量更新、关闭开关时一律不触发打断/错误震感。
- **正文落笔淡高亮**：
  - 听写写入（`applySelectionReplacement` 传入 `highlightInserted: true` 且替换文本非空）瞬间，在插入区间挂上视图层标记 `.cm-md-insertion-highlight[data-insertion-highlight="true"]`；装饰走 `StateField<DecorationSet>` + `StateEffect`，绝不写入文档或 Undo 历史，`⌘Z` 仍一步完整撤销刚写入的文本。
  - 视觉只允许修改 `background-color`（`var(--theme-primary-soft)`）与 `border-radius: 3px`，**严禁修改 `padding`、`border`、`font` 或 `line-height`**，保证零布局抖动、零换行重排。
  - 正常动效 `@keyframes md-insertion-highlight-fade`：`480ms ease-out forwards` 从 `--theme-primary-soft` 平滑淡出至 `transparent`，到时由清除交易（`Transaction.addToHistory.of(false)`）自动撤掉装饰；`@media (prefers-reduced-motion: reduce)` 下取消动画，仅静态轻显 `--theme-primary-soft` `240ms` 后撤掉。
  - 即时打断清理：任何后续 `tr.docChanged`（继续输入、撤销/重做、新一次写入）或视图销毁时立即清除旧高亮并取消旧定时器，绝不残留、不泄漏，也不得让旧定时器误伤新一次高亮。

---

## 9. 无障碍、响应式、文案与实现约束

- **无障碍（WCAG 2.2 AA）**：完整 Tab 顺序、清晰 `:focus-visible` 焦点环、菜单/标签方向键操作、`Esc` 关闭临时层并恢复焦点，不能存在仅悬停可用的核心命令；验证 `13px` 次级文本与禁用控件对比度；礼貌播报区通知保存与模式变化；遵守 `prefers-reduced-motion` 与 `prefers-reduced-transparency`。
- **`prefers-reduced-motion: reduce` 的退化契约（§5.2.1）**：收起时**不缩放、不位移、不 FLIP**，侧栏在 t0 切到终态后原地 `opacity 1→0` `120ms` 卸载；展开时 aside 只做 `120ms` 淡入、内容不平移；把手提示只做 `100ms` 淡入（停留时长不变），展开只 `100ms` 淡出；hover / pressed 只保留颜色与柔底（≤`140ms`），取消 `scale(0.96)` 与位移。
- **响应式行为**：macOS 桌面优先，窄桌面下限 `760 × 520`；`≥ 960px` 展开记忆侧栏宽度，`760–959px` 默认收起侧栏并以抽屉覆盖层打开，绝不把正文压扁或产生横向溢出。
- **文案风格**：简洁、平静、具体、以行动为导向；统一术语「文件」「文件夹」「大纲」「所见即所得」「源码」「已保存」「未保存」；无感叹号、无夸大营销词、无欢迎问候语、短标签不加句号。
- **框架与包边界**：React 19、Tauri 2、CodeMirror 6、Tailwind CSS 4；主题语义变量由 `@md-editor/app-ui` 与 `apps/desktop/src/styles.css` 统一管理，编辑器自持样式位于 `packages/editor/src/styles/`（修改公开 npm 包 `packages/editor` 时按规范生成 `.changeset/*.md`）。
- **所有权（Ownership）**：语义设计变量归桌面主题 CSS 管理；编辑内容变量保留在可复用的 `@md-editor/app-ui`；命令机制与域内命令（格式化、查找替换、视图轴等）由 `@md-editor/core` 管理，宿主命令清单（`file.*`、`settings.open`、`app.about`、`view.toggleSidebarPrimary`、`ai.*` 等）由 `packages/app-ui/src/commands/host-commands.ts` 的 `HOST_COMMANDS` 持有；可见控件与原生菜单必须与 core 域内命令共用同一组命令 ID。
- **验证与截图门槛**：改动 UI 必须本地跑通 `pnpm lint`、`pnpm typecheck`、`pnpm test`，并用 Playwright 在 `1280 × 720` 与 `760 × 520`（及最小侧栏 `220px`）下实测核验 **宣纸浅色 / 炭焙深色** 的渲染、WCAG 对比度与零溢出。
