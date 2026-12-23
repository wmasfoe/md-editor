/**
 * 桌面窗口顶栏高度契约（CSS px）。
 *
 * - 主编辑窗口：主顶栏、侧栏顶行与 overlay inset 同步 40px（`h-10`），折叠态左缘把手容器从 `top-10` 开始；
 * - 独立设置 / 关于窗口：沿用原 44px（`h-11`）壳体，不跟随主编辑窗口变化。
 *
 * 原生 macOS traffic-light 位置由 `window_chrome.rs` / `tauri.conf.json` 单独维护，不由此模块推导，
 * 也不据顶栏高度宣称原生按钮视觉精确居中。
 *
 * Tailwind 只能生成源码中出现的静态类名，因此像素常量、`h-*` 与 `top-*` 必须在此同步维护。
 */
export const MAIN_EDITOR_TITLE_BAR_HEIGHT_PX = 40;
export const STANDARD_TITLE_BAR_HEIGHT_PX = 44;

export type TitleBarVariant = "standard" | "main-editor";

export const TITLE_BAR_HEIGHT_CLASS: Record<TitleBarVariant, string> = {
  standard: "h-11",
  "main-editor": "h-10",
};

/** 有悬浮标题栏时，视口内其它顶层区域（如折叠侧栏把手）的垂直起点类。 */
export const TITLE_BAR_TOP_CLASS: Record<TitleBarVariant, string> = {
  standard: "top-11",
  "main-editor": "top-10",
};

/** 主编辑窗口顶栏 / 侧栏顶行共用的高度类。 */
export const MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS = TITLE_BAR_HEIGHT_CLASS["main-editor"];

/** 主编辑窗口顶栏下缘起点类（折叠侧栏把手容器共用）。 */
export const MAIN_EDITOR_TITLE_BAR_TOP_CLASS = TITLE_BAR_TOP_CLASS["main-editor"];
