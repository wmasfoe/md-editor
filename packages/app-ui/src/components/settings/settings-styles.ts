/**
 * @fileoverview 跨端统一设置面板样式类名令牌 (Shared Settings Styles)
 */

/** 一级分组容器：只保留 4px 纵向内边距，组间距离由 `settingsGroupStackClassName` 统一给出。 */
export const settingsModuleClassName = "py-1";

/**
 * 一级分组堆叠的唯一间距来源。
 *
 * 视觉契约：`gap-4` + 相邻两组的 `py-1` = 上一组最后一项底 → 下一组标题顶 24px，
 * 必须明显大于组内行距（8–12px），分组才不会被读成一片平铺字段。
 * 不要在这一层再叠加额外 margin/padding，组间距离只允许从这里改。
 *
 * `[&>*]:min-w-0` 是窄窗契约：网格项默认 `min-width: auto`，`auto` 轨道会被内容的最小
 * 内容宽度撑大（设置弹窗 320×500 的插件页曾因此多出 73px 横向滚动）。放开最小宽度后，
 * 轨道跟容器走，文本在卡片内换行而不是把整页撑宽。不要删掉它，也不要用 overflow 藏内容。
 */
export const settingsGroupStackClassName = "grid gap-4 [&>*]:min-w-0";

/**
 * 一级分组标题：16px / 600，与内容左边缘对齐。
 *
 * 分组标题必须比字段标签（13px / 500）更重更大，用户才能先扫出分组、再在组内找字段；
 * 颜色沿用主题主文字色，不引入新的颜色令牌。
 */
export const settingsSectionTitleClassName =
  "m-0 text-[16px] font-semibold leading-[1.35] text-[var(--theme-title)]";

/**
 * 组内小标题：只用于分组内部的子块（连接信息、快捷键分类等）。
 *
 * 比一级分组标题轻（12px / 500 / 次级文字色），避免分组内所有标签一律加粗。
 */
export const settingsSubsectionTitleClassName =
  "m-0 text-[12px] font-medium leading-[1.45] text-[var(--theme-muted)]";

export const settingsDescriptionClassName =
  "mb-0 mt-1 text-xs leading-normal text-[var(--theme-muted)]";

/** 普通字段标签：13px / 500，比分组标题轻，同时保持可读与表单左列对齐。 */
export const settingsFieldLabelClassName = "block text-[13px] font-medium text-[var(--theme-text)]";

export const settingsInputClassName =
  "h-[30px] w-full rounded-[5px] border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] px-2 text-[13px] leading-none text-[var(--theme-text)] outline-none read-only:cursor-default focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_2px_var(--theme-primary-soft)]";

export const settingsSmallButtonClassName =
  "h-[30px] px-2.5 rounded-[5px] border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] text-xs text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] disabled:opacity-55 shrink-0 whitespace-nowrap";

/** 数值步进控件的输入框：固定宽度、居中、等宽数字，避免步进时宽度跳动。 */
export const settingsNumberInputClassName =
  "h-[30px] w-[56px] shrink-0 rounded-[5px] border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] px-1 text-center text-[13px] leading-none tabular-nums text-[var(--theme-text)] outline-none focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_2px_var(--theme-primary-soft)]";

/** 数值步进控件的减/加按钮：与输入框同高的方形次按钮。 */
export const settingsStepperButtonClassName =
  "grid size-[30px] shrink-0 place-items-center rounded-[5px] border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] text-[15px] leading-none text-[var(--theme-control-text)] transition-colors hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-[var(--theme-surface)]";

/** 数值步进控件的单位后缀（仅视觉展示）。 */
export const settingsNumberUnitClassName = "text-[12px] leading-none text-[var(--theme-muted)]";

/** 插件卡片标签行：语法提示等等宽代码标签。 */
export const pluginCodeChipClassName =
  "rounded border border-[var(--theme-border)] bg-[var(--theme-chrome)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--theme-control-text)]";

/** 插件卡片标签行：普通描述标签。 */
export const pluginTagChipClassName =
  "rounded bg-[var(--theme-chrome)]/60 px-1.5 py-0.5 text-[11px] text-[var(--theme-muted)]";

/** 插件卡片标题旁的胶囊徽标（中性色），如版本号。 */
export const pluginBadgeClassName =
  "inline-flex items-center gap-1 rounded-full border border-[var(--theme-border)] bg-[var(--theme-chrome)] px-2 py-0.5 text-[11px] font-medium text-[var(--theme-muted)]";

/** 卡片内的文字型次要操作按钮（检查更新、回退、移除等）。 */
export const settingsTextButtonClassName =
  "inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--theme-control-text)] transition-colors hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent";

/** 文字按钮的危险态（移除等不可撤销操作）。 */
export const settingsDangerTextButtonClassName =
  "inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--theme-danger-text)] transition-colors hover:bg-[var(--theme-danger-bg)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent";

/** 设置面板内的行内错误提示框。 */
export const settingsErrorNoticeClassName =
  "rounded-lg border border-[var(--theme-danger-text)]/25 bg-[var(--theme-danger-bg)] px-3 py-2 text-xs leading-normal text-[var(--theme-danger-text)]";

/** 与 `settingsSmallButtonClassName` 同尺寸的强调按钮（安装等主操作）。 */
export const settingsPrimarySmallButtonClassName =
  "h-[30px] px-2.5 rounded-[5px] border border-[var(--theme-primary-fill)] bg-[var(--theme-primary-fill)] text-xs text-white hover:bg-[color-mix(in_srgb,var(--theme-primary-fill)_88%,black)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] disabled:opacity-55 shrink-0 whitespace-nowrap";
