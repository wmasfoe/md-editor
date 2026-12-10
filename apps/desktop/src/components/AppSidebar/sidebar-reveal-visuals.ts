/**
 * @file sidebar-reveal-visuals.ts
 * @description 折叠态把手与飞行 ghost 共用的**视觉语言**（形体 / 环线 / 图标）。
 *
 * 为什么抽出来：ghost 落点必须与真把手「肉眼无跳变」（§7.1 第 2 步），两者的圆角、
 * 底色、0.5px 环线、图标尺寸与描边必须逐字相同。各写一份迟早漂移成交接帧的明暗差。
 *
 * 规范依据：`DESIGN.md` §3.3（常驻控件不用磨砂）/ §5.2.1（把手状态表）。
 */

/**
 * 形体：贴边侧直角、外侧 `8px` 圆角的不透明 `--theme-chrome` 面，
 * 外加 `0.5px` `--theme-glass-outer` 环线（只是点缀，结构靠色阶差成立）。
 *
 * 刻意不使用磨砂：`§3.3` 的白名单只覆盖临时浮层，贴边常驻控件按纸面处理。
 */
export const REVEAL_SURFACE_CLASS =
  "pointer-events-none absolute inset-0 rounded-r-lg bg-[var(--theme-chrome)] shadow-[0_0_0_0.5px_var(--theme-glass-outer)]";

/**
 * hover / pressed 叠层：用 `background-image` 叠色而不是替换底色，
 * 保证叠层下面的 chrome 仍然不透明（§3.3 hover 行）。
 */
export const REVEAL_SURFACE_OVERLAY_CLASS =
  "pointer-events-none absolute inset-0 rounded-r-lg opacity-0 transition-opacity duration-150 ease-out";

/** 图标：14px、描边 1.5、居中，向右偏 0.5px 做光学居中（chevron 视觉重心偏左） */
export const REVEAL_ICON_CLASS =
  "pointer-events-none relative size-3.5 translate-x-[0.5px] shrink-0 fill-none stroke-[1.5]";

/** 顶行收起按钮的图标：把手的镜像，向左偏 0.5px */
export const COLLAPSE_ICON_CLASS = "size-3.5 -translate-x-[0.5px] shrink-0 fill-none stroke-[1.5]";
