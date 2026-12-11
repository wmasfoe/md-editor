import { cx } from "../../lib/cx";

/**
 * 折叠侧栏「展开箭头」与收起飞行动效 ghost 共用的**同一笔形**。
 *
 * 为什么是单条填充路径而不是线性 chevron：
 * 1. 线性 chevron 只有等宽描边，做不出「两端 `1.5px` 逐渐增至交点 `2.2px`」的手写感
 *    （数值为 1× viewBox 坐标，实际按 2× 渲染 → 两端 `3px`、交点 `4.4px`）；
 * 2. 飞行 ghost 落地后要变成左缘箭头，只有两处使用同一份路径，`180°` 翻转才不会
 *    在中途露出「换了一个图形」的错觉；
 * 3. 单条 `fill="currentColor"` 的 `<path>` 在 WKWebView / WebView2 上渲染一致，
 *    没有 `stroke-linejoin` 圆角在 Retina 下的粗细抖动。
 *
 * 顶栏「收起侧栏」按钮**不**使用这条路径：属主定稿要求它保留原 `ChevronLeft` 线性图标
 * （`COLLAPSE_ICON_CLASS`），编辑入口与收起入口不是同一笔形。
 *
 * 几何事实（`viewBox="0 0 16 20"`，按 2× 渲染成 `32 × 40`，与 `DESIGN.md` §5.2.1 一致）：
 * - 中心夹角 `112°`，两端 `1.5px` → 交点 `2.2px`，1× 视觉高 `16.5px`，2× 渲染约 `33px`；
 * - 墨迹包围盒（盒内坐标、2×）`x 8.01–21.82 / y 3.51–36.49`，即宽 `13.81`、高 `32.98`，
 *   墨迹中心 `(14.915, 20)` —— 比盒子中心（`16, 20`）偏左 `1.085px`。
 *   飞行落点必须用**盒子中心**做旋转原点、用**墨迹中心**做像素比对，两者都在
 *   `sidebar-reveal-geometry.ts` 里以常量形式给出，避免任何一处手抄数字。
 */
export const SIDEBAR_ARROW_VIEWBOX = "0 0 16 20";

/**
 * 定稿路径（`112°` 渐粗箭头，右向）。
 *
 * ⚠️ 不要改回均匀 stroke 的 chevron，也不要「顺手」把 `C` / `A` 命令改成直线：
 * 两端 `A .75 .75` 的圆头与 `A 1.1 1.1` 的交点圆角正是「手写箭头」的全部来源。
 */
export const SIDEBAR_ARROW_PATH =
  "M 5.373 2.081 C 7.059 4.581 9.036 6.885 10.722 9.385 " +
  "A 1.1 1.1 0 0 1 10.722 10.615 " +
  "C 9.036 13.115 7.059 15.419 5.373 17.919 " +
  "A .75 .75 0 0 1 4.129 17.081 " +
  "C 5.816 14.581 7.212 11.885 8.483 10.000 " +
  "C 7.212 8.115 5.816 5.419 4.129 2.919 " +
  "A .75 .75 0 0 1 5.373 2.081 Z";

export interface SidebarRevealArrowProps {
  /**
   * 朝向：`right` 是左缘展开箭头（默认），`left` 是收起飞行动效的 ghost。
   *
   * 镜像用 CSS `scaleX(-1)` 而不是第二份路径：路径只有一份，形状天然一致，
   * 也不存在两份 `d` 逐渐漂移的问题。ghost 再叠加 `180°` 旋转后，
   * 墨迹包围盒与右向箭头逐像素重合 —— 这就是落地交接不跳变的几何依据。
   */
  readonly direction?: "right" | "left";
  /** 尺寸与颜色类（默认 `h-10 w-8` = `40 × 32px`，颜色由父级 `color` 决定） */
  readonly className?: string;
}

/**
 * 单条填充路径的箭头图标（2× 墨迹尺寸 `32 × 40`）。
 *
 * - `currentColor`：颜色完全由父级文本色决定（显现 `--theme-muted`、悬停 `--theme-title`）；
 * - `aria-hidden`：纯装饰，可访问名由承载它的 `<button>` 提供，避免读屏念两遍；
 * - 无底板、无边框、无投影：这颗控件只有墨迹本身（§3.3 / §5.2.1）。
 */
export function SidebarRevealArrow({ direction = "right", className }: SidebarRevealArrowProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={SIDEBAR_ARROW_VIEWBOX}
      className={cx(
        "pointer-events-none block h-10 w-8 shrink-0",
        direction === "left" && "-scale-x-100",
        className,
      )}
    >
      <path d={SIDEBAR_ARROW_PATH} fill="currentColor" />
    </svg>
  );
}
