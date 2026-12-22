/**
 * @fileoverview 跨端统一设置窗口/弹窗骨架容器 (Settings Shell)
 */

import { Tab, TabGroup, TabList, TabPanel, TabPanels } from "@headlessui/react";
import { useEffect, type ReactNode } from "react";
import { dialogButtonClassName, primaryDialogButtonClassName } from "../ConfirmActionDialog";
import { settingsDescriptionClassName, settingsGroupStackClassName } from "./settings-styles";

export interface SettingsTabItem {
  readonly id: string;
  readonly label: string;
  /** 可选 16px 线性导航图标（桌面设置窗口传入，SVG 不含文本节点，保持单行可读性）。 */
  readonly icon?: ReactNode;
  /**
   * 导航项第二行的补充说明（可选）。
   *
   * 桌面设置窗口刻意不传：标签本身已是自解释的短名，第二行只会重复标签含义、
   * 把 7 项导航撑成两倍高度。Web / uTools 弹窗没有宿主导航，可按需保留。
   */
  readonly description?: string;
  readonly panel: ReactNode;
}

export interface SettingsShellProps {
  /** 呈现形态：page 铺满容器（桌面主窗口/独立窗口），modal 居中弹窗遮罩（Web/uTools） */
  readonly variant?: "page" | "modal";
  /** 模态框是否可见（仅 variant="modal" 时有效） */
  readonly open?: boolean;
  /**
   * 设置页标题：既作为可见大标题（自绘标题区时），也作为导航与页面区域的无障碍名称。
   */
  readonly title?: string;
  /** 设置窗口副标题（可选，仅自绘标题区时展示） */
  readonly subtitle?: string;
  /**
   * 是否由骨架自绘顶部标题区。
   *
   * 默认 `variant === "modal"`：弹窗没有宿主窗口标题栏，大标题必须由骨架提供；
   * 桌面 page 形态的上方已经有原生窗口标题栏（以及 macOS 自绘的 `AppTitleBar`），
   * 再画一条「设置」就是重复标题 + 54px 占位。此时只保留屏幕阅读器可用的标题，
   * 可见标题由宿主标题栏承担。
   */
  readonly showTitleHeader?: boolean;
  /** 标签页清单 */
  readonly tabs: readonly SettingsTabItem[];
  /** 当前激活的标签页索引 */
  readonly selectedTabIndex: number;
  /** 切换标签页回调 */
  readonly onSelectTab: (index: number) => void;
  /** 取消/关闭回调 */
  readonly onClose: () => void;
  /** 保存回调（若提供则展示保存按钮） */
  readonly onSave?: () => void;
  /** 保存中状态 */
  readonly isSaving?: boolean;
  /** 错误信息提示横幅 */
  readonly errorMessage?: string | null;
  /** 顶栏右侧额外操作区（仅自绘标题区时展示，例如 uTools 的右上角关闭图标） */
  readonly headerExtra?: ReactNode;
  /** 底栏左侧额外操作区 */
  readonly footerExtra?: ReactNode;
  readonly cancelText?: string;
  readonly saveText?: string;
  readonly loadingText?: string;
}

const SETTINGS_TITLE_ID = "settings-shell-title";

export function SettingsShell({
  variant = "page",
  open = true,
  title = "设置",
  subtitle,
  showTitleHeader,
  tabs,
  selectedTabIndex,
  onSelectTab,
  onClose,
  onSave,
  isSaving = false,
  errorMessage,
  headerExtra,
  footerExtra,
  cancelText = "取消",
  saveText = "保存",
  loadingText = "保存中…",
}: SettingsShellProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      // 模态对话框（如保存确认/清理确认）打开时，Esc 属于最上层对话框，不得关闭设置界面。
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [open, onClose]);

  if (variant === "modal" && !open) {
    return null;
  }

  const hasTitleHeader = showTitleHeader ?? variant === "modal";

  /**
   * 外壳尺寸类**必须按 variant 互斥**，不能一边常驻 `h-full w-full`、一边追加 modal 尺寸：
   * Tailwind 生成顺序把 `h-full` / `w-full` 排在任意值尺寸之后，同 specificity 下会盖掉
   * `h-[min(640px,…)]` / `w-[min(880px,…)]`，弹窗就会铺满整个窗口（1280×900 实测 1248×868）。
   *
   * - page：铺满宿主可用空间（桌面设置窗口 / 主窗口内嵌）；
   * - modal：880×640 上限，用 `max-h-full` / `max-w-full` 相对遮罩的内容盒收缩，
   *   因此窄或矮视口仍留出遮罩的 16px 间距；不用 `100vh`，短视口与浏览器动态视口
   *   （工具栏收起 / 展开）都按实际可用高度落地，也不会把桌面滚动条宽度算进 `100vw`。
   */
  const sizeClassName =
    variant === "modal"
      ? "h-[640px] w-[880px] max-h-full max-w-full overflow-hidden rounded-2xl shadow-[0_0_0_0.5px_var(--theme-hairline),var(--theme-shadow)] select-none"
      : "h-full w-full";

  const content = (
    <section
      className={`flex min-h-0 flex-col bg-[var(--theme-surface)] text-[var(--theme-text)] ${sizeClassName}`}
      aria-labelledby={SETTINGS_TITLE_ID}
    >
      {hasTitleHeader ? (
        <header className="flex min-h-[54px] shrink-0 items-center justify-between gap-4 bg-[var(--theme-chrome)] px-5 shadow-[inset_0_-1px_0_var(--theme-hairline)]">
          <div className="min-w-0">
            <h1
              id={SETTINGS_TITLE_ID}
              className="m-0 text-[17px] font-medium leading-[1.35] text-[var(--theme-title)]"
            >
              {title}
            </h1>
            {subtitle ? <p className={settingsDescriptionClassName}>{subtitle}</p> : null}
          </div>
          {headerExtra ? <div className="shrink-0">{headerExtra}</div> : null}
        </header>
      ) : (
        // 可见标题由宿主标题栏承担；保留一个仅供辅助技术读取的 h1，
        // 让 `<section aria-labelledby>` 与标题导航在没有重复视觉标题的前提下仍然成立。
        <h1 id={SETTINGS_TITLE_ID} className="sr-only">
          {title}
        </h1>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TabGroup
          vertical
          selectedIndex={selectedTabIndex}
          onChange={onSelectTab}
          className="grid min-h-0 flex-1 grid-cols-[188px_minmax(0,1fr)] overflow-hidden max-[720px]:grid-cols-1 max-[720px]:grid-rows-[auto_minmax(0,1fr)]"
        >
          <aside className="min-h-0 bg-[var(--theme-chrome)] px-2.5 py-3 shadow-[inset_-1px_0_0_var(--theme-hairline)] max-[720px]:py-2 max-[720px]:shadow-[inset_0_-1px_0_var(--theme-hairline)]">
            <TabList
              className="flex flex-col gap-0.5 max-[720px]:flex-row max-[720px]:overflow-x-auto"
              aria-label={title}
            >
              {tabs.map((tab) => (
                <Tab
                  key={tab.id}
                  className={({ selected }) =>
                    [
                      "flex w-full min-w-0 flex-col justify-center rounded-lg border-0 px-2.5 text-left outline-none transition-[background-color,color] duration-120 max-[720px]:min-w-[92px]",
                      tab.description ? "min-h-12 py-2" : "h-8 py-1",
                      selected
                        ? "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]"
                        : "bg-transparent text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]",
                      "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]",
                    ].join(" ")
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {tab.icon ? (
                      <span
                        className="inline-flex shrink-0 items-center opacity-85"
                        aria-hidden="true"
                      >
                        {tab.icon}
                      </span>
                    ) : null}
                    <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-medium leading-[1.3]">
                      {tab.label}
                    </span>
                  </span>
                  {tab.description ? (
                    <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[11px] leading-[1.35] text-[var(--theme-muted)]">
                      {tab.description}
                    </span>
                  ) : null}
                </Tab>
              ))}
            </TabList>
          </aside>
          <TabPanels className="min-h-0 overflow-x-hidden overflow-y-auto bg-[var(--theme-surface)]">
            {tabs.map((tab) => (
              <TabPanel key={tab.id} className="min-h-full outline-none">
                {/* 分组间距只由 `settingsGroupStackClassName` 给出：同一标签页里的多个分组（如 AI / MCP /
                    写作偏好）与面板内部的分组用同一条 24px 视觉契约。 */}
                <div
                  className={`mx-auto w-full max-w-[760px] px-7 py-5 max-[760px]:px-4 ${settingsGroupStackClassName}`}
                >
                  {tab.panel}
                </div>
              </TabPanel>
            ))}
          </TabPanels>
        </TabGroup>

        {errorMessage ? (
          <p
            className="mx-auto mb-0 mt-[-2px] w-[min(920px,calc(100%_-_48px))] rounded-lg border border-[var(--theme-danger-text)]/25 bg-[var(--theme-danger-bg)] px-3 py-2 text-xs text-[var(--theme-danger-text)] max-[760px]:w-[calc(100%_-_32px)]"
            role="alert"
          >
            {errorMessage}
          </p>
        ) : null}

        <footer className="flex shrink-0 items-center justify-between bg-[var(--theme-chrome)] px-5 py-3 shadow-[inset_0_1px_0_var(--theme-hairline)]">
          <div>{footerExtra}</div>
          <div className="flex items-center gap-2">
            <button type="button" className={dialogButtonClassName} onClick={onClose}>
              {cancelText}
            </button>
            {onSave ? (
              <button
                type="button"
                className={primaryDialogButtonClassName}
                onClick={onSave}
                disabled={isSaving}
              >
                {isSaving ? loadingText : saveText}
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </section>
  );

  if (variant === "modal") {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(18,16,14,0.24)] p-4 select-none"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        {content}
      </div>
    );
  }

  return content;
}
