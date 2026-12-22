/**
 * @fileoverview app-ui 共享组件依赖的宿主令牌契约 (Shared Theme Tokens)
 *
 * ## 两份契约的分工（不要混淆）
 *
 * - `packages/editor/src/styles/theme-variables.ts` 的 `THEME_VARIABLES` 是**编辑器渲染器**
 *   （`EDITOR_STYLE_CSS` 系列片段）的样式契约，与渲染器 CSS 双向断言、条数固定。
 * - 本文件的 `SHARED_THEME_TOKENS` 是**宿主 UI 共享组件**的令牌契约：`src/components/**`
 *   与 `styles/tailwind-sources.css` 里的这些令牌一律写成 `var(--theme-*)`**不带 fallback**
 *   （设置分组卡片 `--theme-card-bg`、卡片发丝外环、`.ink-glass-surface` 浮层磨砂材质、
 *   `.ink-hairline-divider` 分隔线等）。它们不是渲染器语义，因此不进 `THEME_VARIABLES`；
 *   但它们是宿主可见面，缺任何一个都会退化成透明（卡片背景消失、发丝边整条不见、浮层透明）。
 *
 * ## 新增一个共享令牌 = 三件事（缺一步测试就会红）
 *
 * 1. 把令牌加进下面的 `SHARED_THEME_TOKENS`；
 * 2. 让**每个内置主题**（`built-in-themes.ts` / `kami-themes.ts`）都声明它；
 * 3. 在 **desktop / web / uTools 三个宿主的亮色与暗色 `:root`** 都补上协调的兜底值。
 *
 * `tests/theme-host-fallbacks.test.ts` 从代码实时提取「共享样式的 fallback-free 引用」与
 * 「各内置主题 / 各宿主 `:root` 的声明」，与本清单做双向比对：清单漏登记、清单里存在
 * 已无人使用的死条目、主题漏声明、宿主亮/暗兜底缺失或值透明，全部直接失败。
 * 断言数量由本清单长度推导，新增令牌不需要改任何字面量。
 */

/** 一条共享令牌的契约描述。 */
export interface SharedThemeTokenSpec {
  /** 令牌名，含 `--theme-` 前缀。 */
  readonly name: string;
  /** 消费它的共享样式与视觉职责（缺值时的退化表现也写在这里）。 */
  readonly purpose: string;
}

/** app-ui 共享样式依赖的全部宿主令牌（按视觉职责分组）。 */
export const SHARED_THEME_TOKENS: readonly SharedThemeTokenSpec[] = [
  // ── 表面与画布 ──
  { name: "--theme-surface", purpose: "面板/输入框表面色" },
  { name: "--theme-chrome", purpose: "顶栏与侧栏底色（设置页、文档栏）" },
  { name: "--theme-bg-muted", purpose: "次级底色（欢迎页、嵌套区域）" },
  {
    name: "--theme-card-bg",
    purpose: "设置分组卡片与选中卡片的磨砂纸面；缺值 → 卡片背景透明",
  },
  { name: "--theme-shadow", purpose: "浮层与面板投影；缺值 → 浮层失去层次" },
  // ── 边框与发丝线 ──
  { name: "--theme-border", purpose: "常规边框色" },
  { name: "--theme-border-strong", purpose: "强调边框色" },
  {
    name: "--theme-hairline",
    purpose: "0.5px 发丝外环与输入框细边；缺值 → 卡片外环整条消失",
  },
  { name: "--theme-hairline-soft", purpose: "组内字段行的 1px 内缩分隔线" },
  // ── 文字 ──
  { name: "--theme-text", purpose: "正文文字色" },
  { name: "--theme-title", purpose: "标题与字段主标签文字色" },
  { name: "--theme-muted", purpose: "弱化文字色（说明、占位）" },
  { name: "--theme-control-text", purpose: "控件文字色" },
  { name: "--theme-control-subtle", purpose: "控件弱化文字色（滚动条、辅助说明）" },
  // ── 控件状态 ──
  { name: "--theme-control-hover", purpose: "控件悬停底色" },
  { name: "--theme-control-active", purpose: "控件激活底色" },
  // ── 强调色 ──
  { name: "--theme-primary", purpose: "主强调色（焦点描边、图标、玻璃胶囊文字）" },
  { name: "--theme-primary-fill", purpose: "主按钮填充色" },
  { name: "--theme-primary-soft", purpose: "主强调淡色（玻璃胶囊底色）" },
  { name: "--theme-primary-selected", purpose: "主强调选中态（玻璃胶囊悬停）" },
  // ── 状态色 ──
  { name: "--theme-danger-text", purpose: "危险态文字色" },
  { name: "--theme-danger-bg", purpose: "危险态背景色" },
  { name: "--theme-info", purpose: "提示卡片 / 信息图标的语义主色" },
  { name: "--theme-tip", purpose: "提示卡片 / 成功语义主色" },
  { name: "--theme-warning", purpose: "警示语义主色（高亮插件图标等）" },
  // ── 浮层轻磨砂材质（DESIGN.md §3.3 `.ink-glass-surface`）──
  { name: "--theme-glass-blur", purpose: "浮层磨砂模糊滤镜；缺值 → 浮层无材质" },
  { name: "--theme-glass-surface", purpose: "浮层表面色；缺值 → 浮层背景透明" },
  { name: "--theme-glass-outer", purpose: "浮层外 0.5px 发丝环" },
  { name: "--theme-glass-shadow", purpose: "浮层投影" },
];
