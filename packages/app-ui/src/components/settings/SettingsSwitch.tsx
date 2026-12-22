/**
 * @fileoverview 设置面板通用开关（role="switch"）与兼容 checkbox 语义的同外观开关。
 *
 * 尺寸与曲线对齐 v4 原型 & DESIGN.md §5.4：
 * - 36×20px 胶囊底槽
 * - 开启态 `--theme-primary`，关闭态 `--theme-control-active`
 * - 16×16px 白色圆滑块，`cubic-bezier(0.22, 1, 0.36, 1)` 位移
 */

export interface SettingsSwitchProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly ariaLabel: string;
  readonly ariaDescribedBy?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
}

const SWITCH_TRACK_BASE =
  "relative inline-flex h-[20px] w-[36px] shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-colors duration-180 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--theme-surface)] disabled:cursor-not-allowed disabled:opacity-55";

const SWITCH_THUMB_BASE =
  "pointer-events-none inline-block size-4 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

export function SettingsSwitch({
  checked,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  disabled,
  testId,
}: SettingsSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (!disabled) onChange(!checked);
        }
      }}
      className={`${SWITCH_TRACK_BASE} border-0 ${
        checked
          ? "bg-[var(--theme-primary)]"
          : "bg-[var(--theme-control-active)] hover:bg-[var(--theme-border-strong)]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`${SWITCH_THUMB_BASE} ${checked ? "translate-x-4" : "translate-x-0"}`}
      />
    </button>
  );
}

export interface SettingsCheckboxSwitchProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly ariaLabel?: string;
  readonly ariaDescribedBy?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
}

/**
 * 视觉上与 `SettingsSwitch` 完全一致的 Apple 36×20px 胶囊开关，底层保留原生 `<input type="checkbox">`
 * 以兼容依赖 `role="checkbox"`、`aria-describedby` 与 `.check()` 的既有交互契约。
 */
export function SettingsCheckboxSwitch({
  checked,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  disabled,
  testId,
}: SettingsCheckboxSwitchProps) {
  return (
    <span className="relative inline-flex h-[20px] w-[36px] shrink-0 items-center">
      {/*
        原生 checkbox 直接铺满整颗 36×20 胶囊（`absolute inset-0 z-10 opacity-0`）：
        - 命中区 = 可见胶囊，不再是被装饰层盖住的 1×1 `sr-only` 焦点盒；
        - 键盘焦点仍落在原生 input 上（`peer-focus-visible` 画焦点环），语义仍是 checkbox；
        - 装饰层与滑块全部 `pointer-events-none`，指针事件只可能落到 input 上。
      */}
      <input
        type="checkbox"
        className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer appearance-none rounded-full opacity-0"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        data-testid={testId}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span
        aria-hidden="true"
        className={`${SWITCH_TRACK_BASE} pointer-events-none peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--theme-primary)] peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[var(--theme-surface)] peer-disabled:cursor-not-allowed peer-disabled:opacity-55 ${
          checked
            ? "bg-[var(--theme-primary)]"
            : "bg-[var(--theme-control-active)] peer-hover:bg-[var(--theme-border-strong)]"
        }`}
      >
        <span
          className={`${SWITCH_THUMB_BASE} pointer-events-none ${checked ? "translate-x-4" : "translate-x-0"}`}
        />
      </span>
    </span>
  );
}
