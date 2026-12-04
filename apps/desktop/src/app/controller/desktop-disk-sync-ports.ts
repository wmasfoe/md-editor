/**
 * @file desktop-disk-sync-ports.ts
 * @description
 * 把「跟随外部磁盘变更」的抽象端口接到桌面端真实实现上：
 * 文档状态机来自窗口单例 runtime，磁盘读取与监听走原生适配器，
 * 冲突审阅走全局 store。
 *
 * 裁决逻辑（`document-disk-sync.ts`）本身不 import 任何原生/React 依赖，
 * 因此可以在 node 环境下用假端口直接测行为。
 */

import { readDocumentDiskSnapshot } from "../../desktop/file-adapter";
import { runtime } from "../runtime/editor-runtime";
import { useExternalConflictStore } from "../stores/external-conflict-store";
import { isDocumentSaveInFlight, type DocumentDiskSyncPorts } from "./document-disk-sync";

export const desktopDiskSyncPorts: DocumentDiskSyncPorts = {
  document: runtime.document,
  readDisk: readDocumentDiskSnapshot,
  isSaveInFlight: isDocumentSaveInFlight,
  openConflictReview: (review) => useExternalConflictStore.getState().openReview(review),
  closeConflictReview: () => useExternalConflictStore.getState().closeReview(),
  currentConflictReview: () => useExternalConflictStore.getState().review,
};
