/**
 * 桌面窗口顶栏高度契约（CSS px）。
 *
 * - 主编辑窗口：主顶栏与侧栏顶行同步 40px（`h-10`）；原生交通灯另有配置基线（见 window_chrome 规范，
 *   当前原生实测稳定后灯心仍比 40px 栏中心偏高约 4px，不声称已对齐）；
 * - 独立设置 / 关于窗口：沿用原 44px（`h-11`）壳体，不跟随主窗口变化。
 *
 * Tailwind 只能生成源码中出现的静态类名，因此像素常量与 `h-10` / `h-11` 必须在此同步维护。
 */
export const MAIN_EDITOR_TITLE_BAR_HEIGHT_PX = 40;
export const STANDARD_TITLE_BAR_HEIGHT_PX = 44;

export type TitleBarVariant = "standard" | "main-editor";

export const TITLE_BAR_HEIGHT_CLASS: Record<TitleBarVariant, string> = {
  standard: "h-11",
  "main-editor": "h-10",
};

/** 主编辑窗口顶栏 / 侧栏顶行共用的高度类。 */
export const MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS = TITLE_BAR_HEIGHT_CLASS["main-editor"];
