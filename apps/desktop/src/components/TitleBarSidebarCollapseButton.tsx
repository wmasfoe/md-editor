import { useEffect, useMemo, useState } from "react";
import { ChevronLeftIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { toggleSidebarVisible } from "../app/controller/sidebar-visibility";
import { keyboardShortcutLabel } from "../app/settings/app-settings";
import { useAppSettings } from "../app/settings-context";
import { cx } from "../lib/cx";
import { COLLAPSE_ICON_CLASS } from "./AppSidebar/sidebar-reveal-visuals";
import { SIDEBAR_FOCUS_VACATES_ATTRS } from "./AppSidebar/sidebar-focus";

/**
 * 顶栏「收起侧栏」图标按钮（展开态唯一收起入口）。
 *
 * 位置与功能保持不变 —— 它就是原先主顶栏 leftActions 里那颗按钮，只是按把手同一套
 * 语言家族化（§5）：同 `28×28` 命中槽、同 `8px` 圆角、镜像的一对 chevron、同样 `14px/1.5`、
 * 同样 hover / pressed / focus 令牌与缩放。收起按钮坐在顶栏里，所以不需要把手那层
 * chrome 填充与 0.5px 环，hover 叠层之后两者视觉一致。
 *
 * 折叠态由调用方（`App.tsx`）直接不渲染：折叠后鼠标入口只有一个 —— 窗口左缘的把手。
 *
 * 组件只在展开态挂载，因此「随侧栏内容淡入」（120ms，延迟 140ms，§4.3 展开时序）可以直接用
 * 挂载首帧实现：先以 opacity 0 挂上，下一帧再置 1，过渡自然启动。
 */
export function TitleBarSidebarCollapseButton() {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  // 进场相位：hidden（opacity 0）→ fading（opacity 1，带 140ms 延迟）→ done（去掉延迟）。
  // 延迟必须留在「变 1」的那一帧的 after-change style 里，否则过渡会立刻开跑。
  const [entryPhase, setEntryPhase] = useState<"hidden" | "fading" | "done">("hidden");

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setEntryPhase("fading"));
    // 140ms 延迟 + 120ms 淡入 + 一帧余量：这之后过渡已完成，可以把延迟去掉了。
    const timer = window.setTimeout(() => setEntryPhase("done"), 300);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, []);

  const shortcut = useMemo(() => {
    const binding = settings.shortcuts.find((item) => item.id === "view.toggleSidebarPrimary");
    const key = binding?.key ?? binding?.defaultKey;
    return key ? keyboardShortcutLabel(key) : "";
  }, [settings.shortcuts]);

  const label = t("editor.titleBar.hideSidebar");

  return (
    <button
      type="button"
      data-testid="title-bar-sidebar-toggle"
      // 稳定的定位钩子（§5）：e2e 用它点击收起 / 断言折叠后不再渲染。
      data-sidebar-collapse-button
      // 收起后这颗按钮直接卸载：焦点失所时由 `setSidebarVisible` 接管（见 `sidebar-focus.ts`）。
      {...SIDEBAR_FOCUS_VACATES_ATTRS}
      className={cx(
        "grid size-7 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-muted)]",
        // 颜色 / 变换 / 透明度共用一个过渡声明：opacity 的进场需要 140ms 延迟，
        // 单独再写一条 `transition-opacity` 会把前者整条覆盖掉。
        "transition-[background-color,color,transform,opacity] duration-120 ease-out",
        "hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]",
        "active:scale-[0.96] active:bg-[var(--theme-control-active)]",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]",
        "motion-reduce:transition-[background-color,color] motion-reduce:active:scale-100",
        // 展开时随侧栏内容淡入（120ms，延迟 140ms，§4.3）；不位移、不缩放，避免撑动顶行。
        entryPhase === "fading" && "delay-[140ms] opacity-100",
        entryPhase === "hidden" && "opacity-0",
        entryPhase === "done" && "opacity-100",
      )}
      aria-label={label}
      title={shortcut ? t("sidebar.withShortcut", { label, shortcut }) : label}
      onClick={() => toggleSidebarVisible("top-bar-toggle")}
    >
      <ChevronLeftIcon aria-hidden="true" className={COLLAPSE_ICON_CLASS} />
    </button>
  );
}
