/**
 * @fileoverview 跨端统一设置面板样式类名令牌 (Shared Settings Styles)
 *
 * 分组层级（标题字号/字重、字段标签字重与颜色、组间距离）走**宿主作用域的 CSS 变量**：
 * 变量由 `SettingsShell` 按已有的 `variant` 写在设置外壳根节点上，子面板只消费变量。
 * - `variant="page"`（桌面设置窗口 / 主窗口内嵌）：套用已验证的分组层级
 *   （标题 16px / 600、字段 13px / 500、组间 16px + 两侧 py-1 = 24px）；
 * - `variant="modal"`（Web / uTools 弹窗）：保持改前的值
 *   （标题 14px / 400、字段 13px / 600 主文字色、组间 20px + py-1），
 *   这些值用 rem 表达，随各宿主根字号缩放，因此弹窗宿主的外观与改前逐像素一致。
 *
 * 这样既不需要为每个面板新增 variant 参数，也不引入宿主专用样式文件。
 */
import type { CSSProperties } from "react";

/** 一级分组容器：只保留 4px 纵向内边距，组间距离由 `settingsGroupStackClassName` 统一给出。 */
export const settingsModuleClassName = "py-1";

/**
 * 一级分组堆叠的唯一间距来源。
 *
 * 视觉契约（page）：`gap` 16px + 相邻两组的 `py-1` = 上一组最后一项底 → 下一组标题顶 24px，
 * 必须明显大于组内行距（8–12px），分组才不会被读成一片平铺字段。
 * 不要在这一层再叠加额外 margin/padding，组间距离只允许从作用域变量或这里改。
 */
export const settingsGroupStackClassName = "grid gap-[length:var(--settings-group-gap)]";

/**
 * 一级分组标题：字号/字重/行高由作用域变量给出，与内容左边缘对齐。
 *
 * page 下必须是 16px / 600，明显重于字段标签（13px / 500），用户才能先扫出分组；
 * modal 下沿用改前的 14px / 400，不改变 Web / uTools 现有外观。
 * 颜色沿用主题主文字色，不引入新的颜色令牌。
 */
export const settingsSectionTitleClassName =
  "m-0 text-[length:var(--settings-group-title-size)] font-[number:var(--settings-group-title-weight)] leading-[var(--settings-group-title-leading)] text-[var(--theme-title)]";

/**
 * 组内小标题：只用于分组内部的子块（如桌面「本地 MCP 连接」里的「连接」）。
 *
 * 比一级分组标题轻（12px / 500 / 次级文字色），避免分组内所有标签一律加粗。
 * 目前只有桌面面板使用，因此固定为 px，不参与上面的作用域变量。
 */
export const settingsSubsectionTitleClassName =
  "m-0 text-[12px] font-medium leading-[1.45] text-[var(--theme-muted)]";

export const settingsDescriptionClassName =
  "mb-0 mt-1 text-xs leading-normal text-[var(--theme-muted)]";

/** 普通字段标签：字号固定 13px，字重与颜色由作用域变量给出（page 500 / text 色，modal 600 / title 色）。 */
export const settingsFieldLabelClassName =
  "block text-[13px] font-[number:var(--settings-field-label-weight)] text-[color:var(--settings-field-label-color)]";

/**
 * 各宿主的层级变量表。
 *
 * modal 的数值刻意用 rem 表达改前值（`text-sm`、`gap-5`），让 Web(16px 根字号) 与
 * uTools(15px 根字号) 都落回各自改前的像素结果；page 用 px 表达桌面已验证的数值。
 */
const SETTINGS_HIERARCHY_VARS: Readonly<Record<"page" | "modal", CSSProperties>> = {
  page: {
    "--settings-group-title-size": "16px",
    "--settings-group-title-weight": "600",
    "--settings-group-title-leading": "1.35",
    "--settings-field-label-weight": "500",
    "--settings-field-label-color": "var(--theme-text)",
    "--settings-group-gap": "16px",
  } as CSSProperties,
  modal: {
    "--settings-group-title-size": "0.875rem",
    "--settings-group-title-weight": "400",
    "--settings-group-title-leading": "1.4",
    "--settings-field-label-weight": "600",
    "--settings-field-label-color": "var(--theme-title)",
    "--settings-group-gap": "1.25rem",
  } as CSSProperties,
};

/**
 * 设置外壳根节点应挂的层级变量；只按已有的 `variant` 取值，不新增变体 API。
 */
export function settingsHierarchyStyleForVariant(variant: "page" | "modal"): CSSProperties {
  return SETTINGS_HIERARCHY_VARS[variant];
}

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
