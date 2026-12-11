/**
 * @file sidebar-reveal-visuals.ts
 * @description 折叠态左缘展开箭头与收起飞行动效共用的**视觉语言**（墨迹颜色、起飞底色）。
 *
 * 为什么抽出来：飞行 ghost 落点必须与真箭头「肉眼无跳变」（§7.1 第 2 步）——
 * 两端的墨迹颜色、图标盒子尺寸必须逐字相同。各写一份迟早漂移成交接帧的明暗差。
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

/**
 * 起飞底色：`28 × 28`、`8px` 圆角，沿用顶栏收起按钮的按下反馈色。
 *
 * 它只负责「从按钮原位起飞」的连续性，在 `0–140ms` 内退掉（与旧版背景淡入同一时段），
 * 落地时只剩箭头 —— 不再把按钮拉成 `16 × 64` 底板（那一版视觉已下线）。
 */
export const FLIGHT_PLATE_CLASS =
  "pointer-events-none absolute rounded-lg bg-[var(--theme-control-active)]";
