/**
 * @file use-reference-index.ts
 * @description 工作区引用索引 store 的宿主生命周期：一个文件服务实例对应一个索引 store。
 *
 * store 由 App 持有（而不是图谱面板）：关闭图谱只卸载面板，索引与引用视图状态继续存在，
 * 再次进入时不重扫磁盘、也不会跳回总览。
 */

import { useEffect, useMemo } from "react";
import type { FileService } from "@md-editor/file-system";
import {
  createDesktopReferenceScannerPorts,
  createReferenceIndexStore,
  type ReferenceIndexStore,
} from "../stores/reference-index-store";

export function useWorkspaceReferenceIndex(fileService: FileService): ReferenceIndexStore {
  const store = useMemo(
    () => createReferenceIndexStore({ ports: createDesktopReferenceScannerPorts(fileService) }),
    [fileService],
  );
  useEffect(() => () => store.getState().dispose(), [store]);
  return store;
}
