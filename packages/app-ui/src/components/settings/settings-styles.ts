/**
 * @fileoverview 跨端统一设置面板样式类名令牌 (Shared Settings Styles)
 *
 * 严格遵循 DESIGN.md §5.4 Apple System Settings 分组表视觉规范：
 * - 一级分组标题：13px / 600，左缩进 4px 与卡片内容对齐
 * - 分组卡片：rounded-xl + `--theme-card-bg` + 0.5px `--theme-hairline` 极淡发丝边
 * - 组内字段行：最小 46px 高，相邻行以左右内缩 14px 的 1px `--theme-hairline-soft` 细线分隔
 * - 现代控件：32px 高圆角输入/选择、柔和胶囊步进器、36×20px 胶囊开关
 */

/** 一级分组容器：只保留 4px 纵向内边距，组间距离由 `settingsGroupStackClassName` 统一给出。 */
export const settingsModuleClassName = "py-1";

/**
 * 一级分组堆叠的唯一间距来源。
 *
 * `[&>*]:min-w-0` 是窄窗契约：网格项默认 `min-width: auto`，`auto` 轨道会被内容的最小
 * 内容宽度撑大；放开最小宽度后，轨道跟容器走，文本在卡片内换行而不是把整页撑宽。
 */
export const settingsGroupStackClassName = "grid gap-4 [&>*]:min-w-0";

/**
 * 一级分组标题：13px / 600，左缩进 4px 对齐分组卡片内容。
 */
export const settingsSectionTitleClassName =
  "m-0 mb-2 ml-1 text-[13px] font-semibold leading-[1.35] text-[var(--theme-title)]";

/**
 * 组内小标题：只用于分组内部的子块（连接信息、快捷键分类等）。
 */
export const settingsSubsectionTitleClassName =
  "m-0 text-[12px] font-medium leading-[1.45] text-[var(--theme-muted)]";

/** 分组标题下方的辅助说明：左缩进 4px 与分组标题对齐。 */
export const settingsDescriptionClassName =
  "mb-2 ml-1 mt-0 text-[12px] leading-normal text-[var(--theme-muted)]";

/** Apple Grouped Inset Card 容器。 */
export const settingsCardClassName =
  "overflow-hidden rounded-xl bg-[var(--theme-card-bg)] shadow-[0_0_0_0.5px_var(--theme-hairline),0_1px_3px_rgba(0,0,0,0.03)]";

/** 卡片内部相邻行之间内缩 14px 的 1px `--theme-hairline-soft` 分隔线。 */
export const settingsRowDividerClassName =
  "relative [&:not(:first-child)]:before:pointer-events-none [&:not(:first-child)]:before:absolute [&:not(:first-child)]:before:inset-x-3.5 [&:not(:first-child)]:before:top-0 [&:not(:first-child)]:before:h-px [&:not(:first-child)]:before:bg-[var(--theme-hairline-soft)] [&:not(:first-child)]:before:content-['']";

/** 紧凑交互行（开关、步进器、分段器、只读信息）：最小 46px 高，左右两端对齐。 */
export const settingsRowClassName = `${settingsRowDividerClassName} flex min-h-[46px] items-center justify-between gap-3.5 px-3.5 py-2.5`;

/** 带较宽输入框/下拉框的表单行：桌面左右对齐，窄视口（<560px）自动上下堆叠防溢出。 */
export const settingsFieldRowClassName = `${settingsRowDividerClassName} flex min-h-[46px] items-center justify-between gap-3.5 px-3.5 py-2.5 max-[560px]:flex-col max-[560px]:items-stretch max-[560px]:gap-2`;

/** 字段行主标签：13px / 500。 */
export const settingsFieldLabelClassName =
  "block text-[13px] font-medium leading-[1.35] text-[var(--theme-title)]";

/** 字段行次级说明：11.5px。 */
export const settingsRowDescClassName =
  "mb-0 mt-0.5 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]";

/**
 * 字段行右侧控件列：固定 220px，窄视口（<560px）堆叠时铺满整行。
 *
 * 只在这里给宽度，内部控件继续消费 `settingsInputClassName` 自带的 `w-full`，
 * display 由使用处自己决定（`<span>` 作为 flex item 会被 blockify，无需 `block`；
 * 需要两行网格的外观页自己写 `grid`）。令牌故意不带任何 display 类：两个 display
 * 令牌共存时谁生效取决于 Tailwind 生成顺序，那就是新的隐式优先级。
 *
 * 也不要把 `w-[220px]` 这类固定宽度直接追加到控件本身：`settingsInputClassName`
 * 已带 `w-full`，而 Tailwind 把 `w-full`（以及 `w-auto`/`w-px` 等具名宽度）排在任意值
 * 宽度 `w-[...]` 之后，同 specificity 下后者无法覆盖前者 → 控件仍会撑满整行，
 * 字段行又回到 `justify-between` 挤压左列、把中文标签压成一字一行的老问题。
 */
export const settingsFieldControlClassName = "w-[220px] max-w-full shrink-0 max-[560px]:w-full";

export const settingsInputClassName =
  "h-8 w-full rounded-lg border border-[var(--theme-hairline)] bg-[var(--theme-surface)] px-2.5 text-[13px] leading-none text-[var(--theme-text)] outline-none read-only:cursor-default transition-[border-color,box-shadow] duration-150 focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_2px_var(--theme-primary-soft)]";

export const settingsSmallButtonClassName =
  "inline-flex h-8 items-center justify-center rounded-lg border-0 bg-[var(--theme-control-hover)] px-3 text-[13px] font-medium text-[var(--theme-title)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-control-active)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-55 shrink-0 whitespace-nowrap motion-reduce:transform-none";

/** 数值步进控件外层柔和胶囊槽。 */
export const settingsStepperGroupClassName =
  "inline-flex min-w-0 items-center gap-0.5 rounded-lg bg-[var(--theme-control-hover)] p-0.5";

/** 数值步进控件的数字输入框：纸面轻框，保留深浅主题色差与居中 tabular-nums。 */
export const settingsNumberInputClassName =
  "h-7 w-11 shrink-0 rounded-[6px] border border-[var(--theme-hairline)] bg-[var(--theme-surface)] px-1 text-center text-[13px] leading-none tabular-nums text-[var(--theme-title)] outline-none transition-[border-color,box-shadow] duration-150 focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_2px_var(--theme-primary-soft)]";

/** 数值步进控件的减/加按钮：柔和无框，悬停亮起纸面底。 */
export const settingsStepperButtonClassName =
  "grid size-6 shrink-0 place-items-center rounded-[6px] border-0 bg-transparent text-[14px] leading-none text-[var(--theme-title)] transition-[background-color,color,transform] duration-120 hover:bg-[var(--theme-surface)] active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent motion-reduce:transform-none";

/** 数值步进控件的单位后缀（仅视觉展示）。 */
export const settingsNumberUnitClassName =
  "pl-0.5 pr-1.5 text-[12px] leading-none tabular-nums text-[var(--theme-muted)]";

/** 分段胶囊选择器轨道。 */
export const settingsSegmentedTrackClassName =
  "inline-flex shrink-0 items-center gap-0.5 rounded-[9px] bg-[var(--theme-control-hover)] p-0.5";

/**
 * 分段胶囊选择器单个选项按钮。
 *
 * 选中态用「纸面色微凸块」表达（`--theme-surface` 柔底 + 发丝边 + 极轻投影），
 * 不再消费任何玻璃令牌：设置页的面板不属于 DESIGN.md §3.3 的磨砂白名单。
 */
export function settingsSegmentedOptionClassName(active: boolean): string {
  return [
    "rounded-[7px] border-0 px-2.5 py-1 text-[12px] font-medium leading-[1.3] transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transform-none",
    active
      ? "bg-[var(--theme-surface)] text-[var(--theme-title)] shadow-[0_1px_2px_rgba(0,0,0,0.08),0_0_0_0.5px_var(--theme-hairline)]"
      : "bg-transparent text-[var(--theme-muted)] hover:text-[var(--theme-title)]",
  ].join(" ");
}

/** 键盘快捷键微徽章（Paper Keycap）。 */
export const settingsKbdClassName =
  "inline-flex min-w-5 items-center justify-center rounded-[5px] bg-[var(--theme-surface)] px-1.5 py-0.5 font-mono text-[11px] leading-[1.2] text-[var(--theme-muted)] shadow-[0_0_0_0.5px_var(--theme-hairline),0_1px_1px_rgba(0,0,0,0.04)]";

/** 插件卡片标签行：语法提示等等宽代码标签。 */
export const pluginCodeChipClassName =
  "rounded-md border border-[var(--theme-hairline)] bg-[var(--theme-chrome)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--theme-control-text)]";

/** 插件卡片标签行：普通描述标签。 */
export const pluginTagChipClassName =
  "rounded-md bg-[var(--theme-control-hover)] px-1.5 py-0.5 text-[11px] text-[var(--theme-muted)]";

/** 插件卡片标题旁的胶囊徽标（中性色），如版本号。 */
export const pluginBadgeClassName =
  "inline-flex items-center gap-1 rounded-full border border-[var(--theme-hairline)] bg-[var(--theme-chrome)] px-2 py-0.5 text-[11px] font-medium text-[var(--theme-muted)]";

/** 卡片内的文字型次要操作按钮（检查更新、回退、移除等）。 */
export const settingsTextButtonClassName =
  "inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--theme-control-text)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent motion-reduce:transform-none";

/** 文字按钮的危险态（移除等不可撤销操作）。 */
export const settingsDangerTextButtonClassName =
  "inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--theme-danger-text)] transition-[background-color,transform] duration-150 hover:bg-[var(--theme-danger-bg)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent motion-reduce:transform-none";

/** 设置面板内的行内错误提示框。 */
export const settingsErrorNoticeClassName =
  "rounded-lg border border-[var(--theme-danger-text)]/25 bg-[var(--theme-danger-bg)] px-3 py-2 text-xs leading-normal text-[var(--theme-danger-text)]";

/** 与 `settingsSmallButtonClassName` 同尺寸的强调按钮（安装等主操作）。 */
export const settingsPrimarySmallButtonClassName =
  "inline-flex h-8 items-center justify-center rounded-lg border-0 bg-[var(--theme-primary-fill)] px-3 text-[13px] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_1px_3px_rgba(0,0,0,0.12)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-55 shrink-0 whitespace-nowrap motion-reduce:transform-none";
