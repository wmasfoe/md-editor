import type { EditorMode } from "@md-editor/core";
import { useTranslation } from "@md-editor/i18n";
import { CodeBracketIcon, Cog6ToothIcon, PencilSquareIcon } from "@heroicons/react/24/outline";

export interface DocumentBarProps {
  readonly hasActiveDocument: boolean;
  readonly mode: EditorMode;
  readonly onChangeMode: (mode: EditorMode) => void;
  readonly onOpenSettings: () => void;
  /** 桌面端通顶侧栏采用底部悬浮双无边框图标按钮（dock），Web 轻侧栏沿用底栏（bar）。 */
  readonly variant?: "bar" | "dock";
}

export function DocumentBar({
  hasActiveDocument,
  mode,
  onChangeMode,
  onOpenSettings,
  variant = "bar",
}: DocumentBarProps) {
  const { t } = useTranslation();
  const controlsClassName = hasActiveDocument
    ? "flex w-full min-w-0 items-center justify-between gap-2"
    : "flex w-full min-w-0 items-center justify-end gap-2";

  if (variant === "dock") {
    return (
      <div
        className="pointer-events-none absolute inset-x-3 bottom-3 z-[6] flex items-center justify-between gap-2"
        role="region"
        aria-label={t("editor.documentBar.viewControlsAria")}
      >
        <div className={controlsClassName}>
          {hasActiveDocument ? (
            <ModeToggleButton
              mode={mode}
              variant="dock"
              onClick={() => onChangeMode(mode === "source" ? "wysiwyg" : "source")}
            />
          ) : null}
          <button
            type="button"
            className={`${dockIconBaseClassName} ${iconInactiveClassName}`}
            aria-label={t("editor.documentBar.openSettings")}
            title={t("editor.documentBar.openSettings")}
            onClick={onOpenSettings}
          >
            <Cog6ToothIcon aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <header
      className="flex min-h-[38px] shrink-0 items-center border-t border-[var(--theme-hairline)] bg-[var(--theme-chrome)] px-2.5 py-1 text-[var(--theme-control-text)]"
      aria-label={t("editor.documentBar.viewControlsAria")}
    >
      <div className={controlsClassName}>
        {hasActiveDocument ? (
          <ModeToggleButton
            mode={mode}
            variant="bar"
            onClick={() => onChangeMode(mode === "source" ? "wysiwyg" : "source")}
          />
        ) : null}
        <button
          type="button"
          className={`${barIconBaseClassName} ${iconInactiveClassName}`}
          aria-label={t("editor.documentBar.openSettings")}
          title={t("editor.documentBar.openSettings")}
          onClick={onOpenSettings}
        >
          <Cog6ToothIcon aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

function ModeToggleButton({
  mode,
  variant,
  onClick,
}: {
  readonly mode: EditorMode;
  readonly variant: "bar" | "dock";
  readonly onClick: () => void;
}) {
  const { t } = useTranslation();
  const isSourceMode = mode === "source";
  const label = isSourceMode
    ? t("editor.documentBar.switchToWysiwyg")
    : t("editor.documentBar.switchToSource");
  const baseClassName = variant === "dock" ? dockIconBaseClassName : barIconBaseClassName;
  const stateClassName = isSourceMode ? iconActiveClassName : iconInactiveClassName;

  return (
    <button
      type="button"
      className={`${baseClassName} ${stateClassName}`}
      data-active={isSourceMode ? "true" : undefined}
      // 不带 `aria-pressed`：本按钮的可访问名是**动作名**（「切换到源码」/「切换到所见即所得」），
      // 与「已按下」并存会让读屏播报自相矛盾的「Switch to WYSIWYG, pressed」。
      // 当前模式由动作名翻转 + 图标 + `data-active` 表达（只读体检 #7 归属决策）。
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {isSourceMode ? (
        <CodeBracketIcon aria-hidden="true" />
      ) : (
        <PencilSquareIcon aria-hidden="true" />
      )}
    </button>
  );
}

const nativeIconButtonCoreClassName =
  "grid size-7 shrink-0 place-items-center rounded-lg border-0 transition-[background-color,color,transform] duration-120 ease-out active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-[15px] [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]";

const dockIconBaseClassName = `pointer-events-auto ${nativeIconButtonCoreClassName}`;

const barIconBaseClassName = nativeIconButtonCoreClassName;

const iconInactiveClassName =
  "bg-transparent text-[var(--theme-muted)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]";

const iconActiveClassName =
  "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)] hover:bg-[var(--theme-primary-soft)] hover:text-[var(--theme-primary)]";
