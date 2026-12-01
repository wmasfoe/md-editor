/**
 * @file folder-watch-reactions.ts
 * @description 文件监听事件 → 刷新/清理动作的失败策略（纯函数，便于单测）。
 *
 * 监听事件来自文件系统，任何时刻都可能因为工作区被删除、改名、移走或权限变化，
 * 让一次 `refresh_markdown_folder` 调用失败。旧接线是
 * `void refreshOpenedFolder(...)`：拒绝直接冒成全局 `unhandledrejection`，
 * 于是「打开着的文件夹被删掉」会稳定地变成 Sentry 告警（INKPOINT-F/G/H/J/M/N），
 * 同时用户看不到任何提示。
 *
 * 因此策略固定为三条：失败必须被吞掉、失败必须停止监听（否则同一个失败会按事件
 * 反复触发）、每种情况只提示一次。根目录消失由 Rust 侧单独判（`FOLDER_MISSING_EVENT`），
 * 这里不再靠解析错误文案猜测原因。
 */

/** 需要提示给用户的情况。文案由 UI 层负责，这里只给语义。 */
export type FolderWatchNotice = "folder-missing" | "folder-refresh-failed";

export interface FolderWatchPorts {
  /** 重新扫描当前工作区（映射到 `refresh_markdown_folder`）。 */
  refreshFolder(): Promise<void>;
  /** 清空工作区状态（目录树与侧栏内容）。 */
  clearFolder(): void;
  /** 停止文件系统监听。 */
  stopWatching(): void;
  /** 向用户提示。 */
  notify(notice: FolderWatchNotice): void;
}

export interface FolderWatchReactions {
  onFolderChanged(): void;
  onFolderMissing(): void;
}

export function createFolderWatchReactions(ports: FolderWatchPorts): FolderWatchReactions {
  // 根目录消失时 changed 与 missing 都会到达：把提示收敛成一次。
  let folderMissing = false;

  return {
    onFolderChanged() {
      void ports.refreshFolder().catch(() => {
        ports.stopWatching();
        if (folderMissing) return;
        ports.notify("folder-refresh-failed");
      });
    },
    onFolderMissing() {
      if (folderMissing) return;
      folderMissing = true;
      ports.clearFolder();
      ports.stopWatching();
      ports.notify("folder-missing");
    },
  };
}
