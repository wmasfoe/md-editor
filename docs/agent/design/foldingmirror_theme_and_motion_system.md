# 折镜（FoldingMirror）纸上排版与 12 项动效设计系统

用途：记录基于折镜（FoldingMirror）纸上排版与 Web 12 项经典动画设计原则在 `md-editor` 渲染内核与桌面端 UI 的落地规范。

> 说明：仓库根目录 `DESIGN.md` 是唯一视觉与交互设计事实来源；本文记录折镜排版与动效原则的落地细节，其中主题色值、行高、代码块卡片与复制状态文案均已按当前实现（#350 精调双默认主题并去代码块硬边框、#358 代码块工具栏文案 i18n 与自动清除）对齐，旧值以根目录 `DESIGN.md` 与当前代码为准。

---

## 1. 核心设计理念

以「一页两面、纸上书写」为物理隐喻，结合迪士尼/现代数字界面的 12 项动效原则，提升编辑器的排版呼吸感与微交互质感。

---

## 2. 纸质主题体系（Built-in Themes）

### 2.1 宣纸浅色（Paper Light）
- **底色与表面**：暖宣纸色 `--theme-bg: #faf8f4`，侧栏/顶栏 `--theme-chrome: #f1eee7`
- **文字层级**：标题浓墨 `--theme-title: #181614`，正文主体 `--theme-text: #34302b`，次级文本 `--theme-muted: #686158`
- **印章强调色**：朱砂红 `--theme-primary: #9b2c3e`，柔和悬浮态 `--theme-primary-soft: rgba(155, 44, 62, 0.09)`
- **字体栈**：霞鹜文楷 + 苹方/系统高清屏幕回退 `"LXGW WenKai", "LXGW WenKai Screen", "LXGW WenKai GB", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif`
- **行高与版心**：`--theme-editor-line-height: 1.68`，`--theme-content-width: 820px`，开启 `-webkit-font-smoothing: antialiased` 与 `text-rendering: optimizeLegibility`

### 2.2 炭焙深色（Charcoal Dark）
- **底色与表面**：深茶/炭色 `--theme-bg: #191715`，侧栏/顶栏 `--theme-chrome: #131210`
- **文字层级**：宣纸白标题 `--theme-title: #f4efe6`，暖白正文 `--theme-text: #dcd6cc`
- **印章强调色**：绯红 `--theme-primary: #d4657a`，填充色 `--theme-primary-fill: #b84b60`
- **字体栈**：同上文楷 + 苹方高清屏幕回退字体栈与 `1.68` 行高

---

## 3. 12 项动效设计原则落地规范

| 原则 | 物理隐喻 / 交互机制 | 落地 CSS / Token |
|---|---|---|
| **挤压与拉伸 (Squash & Stretch)** | 按钮与复选框在按下时产生微弹性形变，释放归位 | 按钮 `:active { transform: scale(0.95) }`，复选框 `:active { transform: scale(0.92) }` |
| **纸张阻尼感 (Slow In & Out)** | 运动符合物理阻尼与加速度，告别生硬线性 | `--cm-transition-fast: 120ms cubic-bezier(0.22, 1, 0.36, 1)` |
| **时间节奏 (Timing)** | 微交互干脆利落，避免界面粘滞感 | 微交互 `120ms`，菜单切换 `200ms`，面板进入 `280ms` |
| **次要动作 (Secondary Action)** | 主动作完成时的确认反馈与状态沉淀 | 复制成功时的文字徽标状态渐变、表格 handle 的 hover 渐显 |
| **空间感与微发光 (Solid Drawing)** | 就地单元格激活光晕代替生硬边框跳动 | 表格单元格聚焦 `box-shadow: inset 0 0 0 1.5px var(--theme-primary)` |

---

## 4. 渲染器组件交互对齐

1. **一体化代码块卡片（Unified Code Block Card）**：
   - 顶部 Header（`.cm-md-code-toolbar`）无上边框（`border: 0`），仅提供顶部圆角与底部 1px 发丝线（`border-bottom: 1px solid var(--theme-hairline-soft, var(--theme-code-border, transparent))`），与代码行无缝贴合；
   - 代码行主体（`.cm-md-code-line`）无左右边框（`border-left: 0; border-right: 0`），仅提供 `--theme-code-bg` 底色与统一 `outline: 0 !important`，末行（`.cm-md-code-line--last`）无下边框（`border-bottom: 0`），仅提供下圆角收口；
   - **消除行间分隔线**：行激活态（`.cm-md-code-line--active`）与 Header 激活态均不做描边/外轮廓，而是以 8% `color-mix(in srgb, 底色 92%, var(--theme-title) 8%)` 的色阶抬升表达，保持代码块内部纯净整洁；
   - 语言徽标支持点击切换，悬浮带有 `--theme-primary-soft` 微底色；
   - 复制按钮带有本地化状态文本徽标：文案经 `translateEditorMessage` 从 `editor.codeBlock.*` 读取，默认 locale（`zh`）下为 `已复制` / `复制失败`，英文下为 `Copied` / `Copy failed`，状态在约 1500ms 后自动清除。
2. **就地表格（In-Place Table）**：
   - 单元格采用 `font-variant-numeric: tabular-nums` 等宽排版；
   - 表头具有 `4%` 背景底纹，聚焦单元格采用微发光内阴影。
