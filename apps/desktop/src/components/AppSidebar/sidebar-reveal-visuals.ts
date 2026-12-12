/**
 * @file sidebar-reveal-visuals.ts
 * @description 折叠态左缘展开箭头与顶栏收起按钮共用的**视觉语言**（墨迹颜色、图标类）。
 *
 * 为什么抽出来：两者是同一家族的入口/出口控件，hover / pressed / focus 的墨迹色与图标
 * 描边必须逐字相同。各写一份迟早漂移出两套观感。
 *
 * 规范依据：`DESIGN.md` §3.3（常驻控件无底板、不用磨砂）/ §5.2.1（箭头状态表）。
 */

/**
 * 箭头静止色：显现、停驻、窄窗 32% 都用它。
 *
 * 只有墨迹，没有底板 / 边线 / 投影 —— 贴窗口左缘的控件按纸面处理，
 * 让画布底色在箭头周围保持连续（§3.3）。
 */
export const REVEAL_ARROW_REST_CLASS = "text-[var(--theme-muted)]";

/**
 * 指针悬停 / 按下 / 键盘聚焦时把墨迹提亮到 `--theme-title`。
 *
 * 属主已确认**不用**圆角柔底（UI Designer 曾建议 hover 垫一层 `--theme-control-hover`）：
 * 常驻贴边控件一旦出现底面色块，就会在画布左缘切出一条竖向亮带，
 * 与「画布底色连续」的定稿冲突。因此这里只改 `color`，不动背景。
 */
export const REVEAL_ARROW_INTERACTIVE_CLASS =
  "hover:text-[var(--theme-title)] active:text-[var(--theme-title)] focus-visible:text-[var(--theme-title)]";

/** 顶栏收起按钮的图标：原 `ChevronLeft` 线性图标，向左偏 `0.5px` 做光学居中 */
export const COLLAPSE_ICON_CLASS = "size-3.5 -translate-x-[0.5px] shrink-0 fill-none stroke-[1.5]";
