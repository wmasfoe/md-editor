/**
 * @file useSettingsModelStatuses.ts
 * @description 设置页本地模型全量状态目录：读取磁盘状态、同步草稿 localModel 并支持清理前实时刷新。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AiSettings } from "@md-editor/ai";
import {
  mergeLocalAiModelStatus,
  readAllLocalAiModelsStatus,
  type LocalAiModelCommandStatus,
} from "../ai/local-ai-model";

export interface SettingsModelStatusesController {
  readonly allModelStatuses: Record<string, LocalAiModelCommandStatus>;
  readonly applyLocalModelStatus: (status: LocalAiModelCommandStatus) => void;
  /** 用一组最新磁盘状态整体替换目录，并把选中模型的真实状态同步回当前草稿。 */
  readonly applyModelStatusList: (
    statuses: readonly LocalAiModelCommandStatus[],
  ) => Record<string, LocalAiModelCommandStatus>;
  /** 主动从磁盘重新读取全量本地模型状态。 */
  readonly refreshAllModelStatuses: () => Promise<Record<string, LocalAiModelCommandStatus>>;
  /** 把已读回的磁盘状态合并应用到设置草稿的 localModel（避免过期 available 残留）。 */
  readonly applyDiskStatusToDraft: (ai: AiSettings) => AiSettings;
}

export function createModelStatusMap(
  statuses: readonly LocalAiModelCommandStatus[],
): Record<string, LocalAiModelCommandStatus> {
  const map: Record<string, LocalAiModelCommandStatus> = {};
  for (const status of statuses) {
    map[status.modelId] = status;
  }
  return map;
}

export function useSettingsModelStatuses({
  setAiSettingsDraft,
}: {
  readonly setAiSettingsDraft: (updater: (current: AiSettings) => AiSettings) => void;
}): SettingsModelStatusesController {
  const [allModelStatuses, setAllModelStatuses] = useState<
    Record<string, LocalAiModelCommandStatus>
  >({});
  const allModelStatusesRef = useRef<Record<string, LocalAiModelCommandStatus>>({});

  const applyDiskStatusToDraft = useCallback((ai: AiSettings): AiSettings => {
    const diskStatus = allModelStatusesRef.current[ai.localModel.modelId];
    if (!diskStatus) return ai;
    return {
      ...ai,
      localModel: mergeLocalAiModelStatus(ai.localModel, diskStatus),
    };
  }, []);

  const applyModelStatusList = useCallback(
    (statuses: readonly LocalAiModelCommandStatus[]) => {
      const map = createModelStatusMap(statuses);
      allModelStatusesRef.current = map;
      setAllModelStatuses(map);
      setAiSettingsDraft((current) => {
        const diskStatus = map[current.localModel.modelId];
        if (!diskStatus) return current;
        return {
          ...current,
          localModel: mergeLocalAiModelStatus(current.localModel, diskStatus),
        };
      });
      return map;
    },
    [setAiSettingsDraft],
  );

  const refreshAllModelStatuses = useCallback(async () => {
    return applyModelStatusList(await readAllLocalAiModelsStatus());
  }, [applyModelStatusList]);

  useEffect(() => {
    let cancelled = false;
    void readAllLocalAiModelsStatus()
      .then((statuses) => {
        if (!cancelled) applyModelStatusList(statuses);
      })
      .catch((error: unknown) => {
        console.warn("读取本地 AI 模型状态失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [applyModelStatusList]);

  const applyLocalModelStatus = useCallback(
    (status: LocalAiModelCommandStatus) => {
      // 模型状态从命令结果和进度事件两路进入，同步到全量字典与当前选中草稿
      const nextStatuses = {
        ...allModelStatusesRef.current,
        [status.modelId]: status,
      };
      allModelStatusesRef.current = nextStatuses;
      setAllModelStatuses(nextStatuses);
      setAiSettingsDraft((current) => {
        if (current.localModel.modelId !== status.modelId) return current;
        return {
          ...current,
          localModel: mergeLocalAiModelStatus(current.localModel, status),
        };
      });
    },
    [setAiSettingsDraft],
  );

  return {
    allModelStatuses,
    applyLocalModelStatus,
    applyModelStatusList,
    refreshAllModelStatuses,
    applyDiskStatusToDraft,
  };
}
