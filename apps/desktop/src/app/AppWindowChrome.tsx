import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "@md-editor/i18n";
import { cx } from "../lib/cx";
import { splitFileDisplayName } from "../lib/file-display-name";
import { TitleBarHintBubble, useTitleBarHint } from "../components/TitleBarHint";
import type { ToastKind } from "./stores/toast-store";

export interface AppToast {
  readonly id: number;
  readonly message: string;
  /**
   * 入口类型：`link-repair` 由 `LinkRepairBanner` 在编辑区底部渲染，这里不再重复出镜。
   * 类型由发出方显式声明，不按翻译后的文案推断。
   */
  readonly kind?: ToastKind;
  /** 短版文案（仅链接修复入口）；`message` 仍是完整版。 */
  readonly shortMessage?: string;
  readonly paused?: boolean;
  /** 可选操作（例如“撤销”），点击后关闭提示 */
  readonly action?: { readonly label: string; readonly run: () => void };
  /** 自定义展示时长；缺省使用编辑器 toast 的默认值。 */
  readonly durationMs?: number;
}

export function AppTitleBar({
  leftActions,
  actions,
  title,
  hasWindowControlsInset = false,
  isDirty = false,
  isVisible,
  titleAlign = "start",
  titleIcon,
  className,
}: {
  readonly leftActions?: ReactNode;
  readonly actions?: ReactNode;
  readonly title?: string;
  readonly hasWindowControlsInset?: boolean;
  readonly isDirty?: boolean;
  readonly isVisible: boolean;
  readonly titleAlign?: "start" | "center";
  readonly titleIcon?: "markdown" | "ink-dot";
  readonly className?: string;
}) {
  if (!isVisible) {
    return null;
  }

  return (
    <div
      data-tauri-drag-region
      className={cx(
        // `@container` 让控制区按**标题栏自身**的宽度（而不是窗口宽度）决定紧凑形态：
        // 侧栏展开/收起会让标题栏比窗口窄 272px 左右，用媒体查询会误判可用空间。
        "@container relative flex h-11 shrink-0 select-none items-center gap-2 bg-[var(--theme-chrome)] text-[13px] text-[var(--theme-title)]",
        hasWindowControlsInset ? "pl-[76px]" : "pl-3",
        // 右侧留白：有控制区时由控制区自身负责与右边界的内边距；
        // 没有控制区（设置/关于窗口）时保留对称内边距，标题仍然视觉居中。
        actions ? "pr-2" : leftActions ? "pr-3" : hasWindowControlsInset ? "pr-[76px]" : "pr-4",
        className,
      )}
      onMouseDown={startTitleBarDrag}
    >
      {leftActions ? (
        <div
          data-testid="title-bar-left-actions"
          className="flex shrink-0 items-center"
          onMouseDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {leftActions}
        </div>
      ) : null}
      {title ? (
        <TitleBarTitle title={title} isDirty={isDirty} icon={titleIcon} align={titleAlign} />
      ) : (
        <div data-tauri-drag-region className="min-w-0 flex-1" />
      )}
      {actions ? (
        <div
          data-testid="title-bar-actions"
          className="flex shrink-0 items-center"
          onMouseDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 标题栏标题区。
 *
 * 布局契约：标题占据控制区之外的**剩余空间**（`flex-1`），控制区是同一行里的真实布局轨道，
 * 因此再长的文件名也只会被省略，不会画到控制按钮下面（历史上的绝对定位控制区就是这样被压住的）。
 *
 * 省略策略：主名参与省略，保留扩展名（`.md` / `.mdx` 等）固定完整显示，让用户仍能判断文档类型。
 *
 * 被省略时（且仅此时）文件名会成为 Tab 停靠点，并在悬停/聚焦时弹出完整名气泡（`TitleBarHint`）：
 * 键盘用户必须能看到「省略掉的到底是什么」，只有焦点环的 Tab 停靠点是无效的。
 */
function TitleBarTitle({
  title,
  isDirty,
  icon,
  align,
}: {
  readonly title: string;
  readonly isDirty: boolean;
  readonly icon?: "markdown" | "ink-dot";
  readonly align: "start" | "center";
}) {
  const { t } = useTranslation();
  const baseRef = useRef<HTMLSpanElement>(null);
  const isTruncated = useTitleTruncation(baseRef, title);
  const { base, extension } = splitFileDisplayName(title);
  const fullName = isDirty ? `${title}*` : title;
  const { visible: isHintVisible, handlers: hintHandlers } = useTitleBarHint(isTruncated);

  return (
    <span
      data-tauri-drag-region
      className={cx(
        // `self-stretch`：让标题区自身撑到顶栏内容高度，文件名气泡才能挂在顶栏**下方**。
        // 不能加 overflow-hidden：它会把挂在标题下方的完整名气泡一起裁掉；
        // 文字省略由主名自己的 text-overflow 负责，不需要外层再裁。
        "flex min-w-0 flex-1 items-center gap-1.5 self-stretch font-medium leading-none",
        align === "center" && "justify-center",
      )}
    >
      {icon === "ink-dot" ? (
        // 未保存墨点槽位：
        // - 槽位**恒定存在**（与历史常驻装饰点等宽），文件从干净变脏、从脏变干净时
        //   文件名绝不横移；
        // - 只有文档内容与保存基线不一致时才填上墨点（「点只代表未保存」）；
        // - 设置 / 关于 / 图谱标题不挂这个槽位，因此它们的位置也不受影响。
        <span
          data-testid="title-bar-dirty-slot"
          className="flex size-1.5 shrink-0 items-center justify-center"
        >
          {isDirty ? (
            <span
              data-testid="title-bar-dirty-dot"
              role="img"
              aria-label={t("editor.titleBar.unsaved")}
              className="size-1.5 rounded-full bg-[var(--theme-primary)]"
            />
          ) : null}
        </span>
      ) : icon === "markdown" ? (
        <MarkdownTitleIcon />
      ) : null}
      <span
        data-tauri-drag-region
        data-testid="title-bar-file-name"
        className="relative flex h-full min-w-0 items-center"
        {...hintHandlers}
      >
        <span
          data-tauri-drag-region
          data-testid="title-bar-file-base"
          ref={baseRef}
          // 只在真的被省略时才可聚焦：聚焦/悬停会弹出完整名气泡（原生 title 在 WKWebView 里
          // 键盘聚焦时不会出现，只有焦点环的 Tab 停靠点等于没有提示），名字完整显示时不加停靠点。
          tabIndex={isTruncated ? 0 : undefined}
          className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap rounded-sm text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)]"
        >
          {base}
        </span>
        {extension ? (
          <span
            data-tauri-drag-region
            data-testid="title-bar-file-extension"
            className="shrink-0 whitespace-nowrap text-[var(--theme-title)]"
          >
            {extension}
          </span>
        ) : null}
        {icon === "ink-dot" || isDirty ? (
          // 尾部未保存符号的**预留槽位**：
          // 与前置墨点同理——它必须是居中的标题组里恒定存在的宽度，否则"变脏/变干净"
          // 会让整行文件名横移约 `3px`。干净时用 `invisible` 隐藏字形但保留宽度。
          <span
            data-tauri-drag-region
            data-testid="title-bar-dirty-mark"
            aria-hidden="true"
            className={cx("shrink-0", !isDirty && "invisible")}
          >
            *
          </span>
        ) : null}
        {isHintVisible ? (
          <TitleBarHintBubble text={fullName} testId="title-bar-file-hint" align="start" wrap />
        ) : null}
      </span>
    </span>
  );
}

/**
 * 观察标题主名是否已被 CSS 省略（`scrollWidth > clientWidth`）。
 *
 * 用 `ResizeObserver` 而不是一次测量：拖动侧栏、缩放窗口、切换字号都会改变可用宽度。
 */
function useTitleTruncation(ref: RefObject<HTMLElement | null>, title: string): boolean {
  const [isTruncated, setIsTruncated] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const measure = () => setIsTruncated(element.scrollWidth > element.clientWidth + 1);
    measure();
    if (typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, title]);

  return isTruncated;
}

function MarkdownTitleIcon() {
  return (
    <svg
      className="size-[16px] shrink-0 text-[var(--theme-primary)] opacity-85"
      viewBox="0 0 24 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="1.75" y="1.75" width="20.5" height="12.5" rx="2" />
      <path d="M5 11V5l2.5 3L10 5v6" />
      <path d="M16 5v5.5" />
      <path d="m13.75 8.5 2.25 2.25 2.25-2.25" />
    </svg>
  );
}

export function startTitleBarDrag(event: MouseEvent<HTMLElement>): void {
  if (event.button !== 0 || event.detail > 1 || !isTauri()) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  void getCurrentWindow()
    .startDragging()
    .catch((error: unknown) => {
      console.warn("窗口拖拽启动失败", error);
    });
}

export function EditorToast({ toast }: { readonly toast: AppToast | null }) {
  const [activeToast, setActiveToast] = useState<AppToast | null>(toast);

  useEffect(() => {
    setActiveToast(toast);
    // 链接修复入口有自己的编辑区底部浮层（`LinkRepairBanner`）：这里不排倒计时、不渲染，
    // 否则同一条状态会同时出现两条入口，还会和底部浮层的暂停语义打架。
    if (!toast || toast.kind === "link-repair") {
      return;
    }

    // 带操作的提示（例如「查看并修复链接」/「撤销」）需要更长的阅读与点击窗口。
    const timer = window.setTimeout(() => setActiveToast(null), toast.durationMs ?? 3400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  if (!activeToast || activeToast.kind === "link-repair") {
    return null;
  }

  // 根据通知文案语义推断视觉指示状态
  const isError = /失败|错误|未能|异常|未找到|未就绪/.test(activeToast.message);
  const isSuccess = !isError && /已|成功|就绪|完成/.test(activeToast.message);

  // 层叠：全局提示永远在最上面——包括模态对话框（z-[60]/z-[70]）的遮罩之上，
  // 否则对话框开着时「已修复…[撤销]」会被自己的背景遮住。
  return (
    <div
      data-toast={activeToast.id}
      className="pointer-events-none fixed inset-x-0 top-3.5 z-[80] flex justify-center px-4"
      role="region"
      aria-live="polite"
    >
      <div
        key={activeToast.id}
        onClick={() => setActiveToast(null)}
        className={cx(
          "pointer-events-auto inline-flex items-center gap-2 max-w-[min(540px,calc(100vw_-_32px))] select-none",
          "rounded-full px-4 py-2 text-[13px] font-medium leading-none",
          "bg-[var(--theme-surface,#ffffff)] dark:bg-[var(--theme-surface,#1c1b1a)]",
          "text-[var(--theme-text,#24292f)] dark:text-[var(--theme-text,#e6edf3)]",
          "border border-[var(--theme-border,rgba(0,0,0,0.1))] dark:border-[var(--theme-border,rgba(255,255,255,0.14))]",
          "shadow-[var(--theme-shadow)]",
          "transition-transform duration-200 cursor-pointer active:scale-98",
          "motion-safe:animate-[toast-in_180ms_cubic-bezier(0.16,1,0.3,1)] motion-reduce:animate-none",
        )}
        role="alert"
      >
        {activeToast.action ? (
          <button
            type="button"
            className="ml-1 shrink-0 rounded-full border border-[var(--theme-border)] px-2 py-0.5 text-[12px] font-semibold text-[var(--theme-primary)] hover:bg-[var(--theme-control-hover)]"
            onClick={(event) => {
              event.stopPropagation();
              setActiveToast(null);
              activeToast.action?.run();
            }}
          >
            {activeToast.action.label}
          </button>
        ) : null}
        {isSuccess ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <svg
              className="h-2.5 w-2.5"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.5 6.5L4.8 8.8L9.5 3.5" />
            </svg>
          </span>
        ) : isError ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400">
            <svg
              className="h-2.5 w-2.5"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="6" cy="6" r="4.5" />
              <path d="M6 4v2.5M6 8.5h.01" />
            </svg>
          </span>
        ) : (
          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--theme-primary,#0969da)]" />
        )}
        <span className="truncate">{activeToast.message}</span>
      </div>
    </div>
  );
}

export function isMacPlatform(): boolean {
  if (!isTauri()) {
    return true;
  }
  const platform = (navigator.platform || "").toLowerCase();
  const userAgent = (navigator.userAgent || "").toLowerCase();
  return platform.includes("mac") || userAgent.includes("mac");
}
