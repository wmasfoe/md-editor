/**
 * @fileoverview 命令面板偏好设置类型定义
 */

/**
 * 命令面板偏好。
 *
 * `pinnedCommandIds` 只保存去重后的稳定命令 ID 顺序（用户固定先后）。
 * 这里刻意不按当前可用性裁剪：命令暂时不可用（缺失、锁定禁用、插件卸载）
 * 时仍保留记录，等它恢复可用后重新出现在「已固定」分组。
 */
export interface AppCommandPaletteSettings {
  readonly pinnedCommandIds: readonly string[];
}

export interface CommandPinChange {
  readonly commandId: string;
  readonly pinned: boolean;
}
