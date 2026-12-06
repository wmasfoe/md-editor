import type { UpdateStatus } from "../settings/app-settings";
import { isVersionSkipped } from "./presentation";
import type { UpdatePromptState } from "./prompt-state";

export function isUpdateReadyToApply(status: UpdateStatus): boolean {
  return status.state === "downloaded" || status.state === "installed";
}

export function isUpdateActionBusy(status: UpdateStatus): boolean {
  return (
    status.state === "downloading" || status.state === "installing" || status.state === "checking"
  );
}

/**
 * 窄顶栏是否允许把更新入口压成纯图标。
 *
 * 只有「有可用更新」这个常驻状态可以压：它长期占位、和文件名/词数抢空间，短标签「有更新」
 * 已经把语义说到最小。下载中 / 安装中 / 已下载待重启是**短命的进度与决策反馈**，
 * 文字必须在任何宽度下可见——只留一个图标（或只在悬停时才出现的提示）会让人不知道
 * 应用正在下载，或不知道此刻应该重启。
 */
export function canCompactUpdateAction(status: UpdateStatus): boolean {
  return status.state === "available";
}

/**
 * 更新入口的无障碍名称（WCAG 2.5.3 Label in Name）。
 *
 * 可见文案是短标签（宽窗）或完整状态文案（不可压缩的进度/待重启状态），所以名称必须包含短标签：
 * - 两者相同（下载中/已下载/已安装）→ 直接用状态文案；
 * - 短标签已经是完整文案的子串（英文 `Update` ⊂ `Update Available`）→ 用完整文案，不重复拼接；
 * - 其余（`有更新` / `發現新版本`、`更新あり` / `新しいバージョンがあります`）→ 短标签 + 完整文案。
 */
export function updateAccessibleName(shortLabel: string, label: string): string {
  if (shortLabel === label) return label;
  return label.includes(shortLabel) ? label : `${shortLabel}，${label}`;
}

/**
 * 标题栏是否显示更新 CTA。
 *
 * 用户跳过某版本后不应继续用主色按钮提醒：那正是「跳过」要消除的打扰。
 * 但已下载/安装中的状态必须保留入口，否则用户没有重启路径。
 * 「稍后」只拒绝自动行为，按钮仍保留，方便用户在本次运行内主动更新。
 */
export function shouldShowEditorUpdateAction(
  status: UpdateStatus,
  promptState: UpdatePromptState = {},
): boolean {
  switch (status.state) {
    case "downloaded":
    case "installing":
    case "installed":
      return true;
    case "available":
    case "downloading":
      return !isVersionSkipped(status, promptState);
    default:
      return false;
  }
}
