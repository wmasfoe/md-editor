/**
 * @file useSettingsLocalData.ts
 * @description 设置页「清理本地 AI 数据」摘要与执行流程。
 *
 * 清理范围：已安装的本地推理运行时、全部已下载本地模型、本地写作画像与待提交编辑反馈。
 * 仅当本地 AI 关闭时在卡片底部展示入口；清理前会主动刷新磁盘真实状态，任一步失败都会
 * 抛出错误并回刷状态（绝不误报成功），全部成功后以最小化 patch 持久化本地模型清理结果，
 * 防止不保存直接关闭后已保存设置仍指向已删除的模型/运行时。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { AiLocalModelSettings } from "@md-editor/ai";
import { deleteLocalAiModel, type LocalAiModelCommandStatus } from "../ai/local-ai-model";
import {
  buildLocalAiDataSummary,
  collectDownloadedLocalModelIds,
  isRuntimeInstalledOnDisk,
  type LocalAiDataSummary,
} from "../ai/local-ai-data-summary";
import type { LocalAiRuntimeStatus } from "../ai/local-ai-runtime-state";

/** 清理失败后的分步结果与磁盘真实状态，用于仅持久化已确认删除项的最小化变更。 */
export interface LocalAiDataCleanupProgress {
  readonly deletedRuntime: boolean;
  readonly deletedModelIds: readonly string[];
  /** 失败后重新读盘确认的运行时安装状态；读取失败时省略，按 deletedRuntime 兜底。 */
  readonly runtimeInstalledOnDisk?: boolean;
  /** 失败后重新读盘确认仍存在的已下载模型 ID；读取失败时省略，按 deletedModelIds 兜底。 */
  readonly downloadedModelIdsOnDisk?: readonly string[];
}

export interface UseSettingsLocalDataOptions {
  readonly runtimeStatus: LocalAiRuntimeStatus | null;
  readonly allModelStatuses: Readonly<Record<string, LocalAiModelCommandStatus>>;
  readonly draftLocalModel: AiLocalModelSettings;
  /** 主动读取磁盘上的真实运行时状态并刷新界面状态。 */
  readonly refreshRuntimeStatus: () => Promise<LocalAiRuntimeStatus>;
  /** 主动读取磁盘上的真实模型状态并刷新界面状态。 */
  readonly refreshModelStatuses: () => Promise<Record<string, LocalAiModelCommandStatus>>;
  /** 基于磁盘已保存设置做最小化 patch 持久化（只清理本地模型状态，不落盘其他草稿）。 */
  readonly persistLocalDataCleared: (progress?: LocalAiDataCleanupProgress) => Promise<void>;
  readonly deleteRuntimeSilent: () => Promise<void>;
  readonly applyLocalModelStatus: (status: LocalAiModelCommandStatus) => void;
  readonly showToast: (message: string) => void;
  readonly onError: (message: string | null) => void;
  readonly translate: (key: string) => string;
}

export interface SettingsLocalDataController {
  readonly summary: LocalAiDataSummary;
  readonly isClearing: boolean;
  readonly clearLocalData: () => Promise<void>;
}

function isE2eForcedLocalData(): boolean {
  if (import.meta.env.MODE !== "e2e") return false;
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("localData") === "1";
  } catch {
    return false;
  }
}

async function probeLocalProfilePresence(): Promise<boolean> {
  if (!isTauri()) return isE2eForcedLocalData();
  try {
    const { loadStyleProfile } = await import("../ai/style-learning/style-learning-host");
    return Boolean(await loadStyleProfile());
  } catch {
    return false;
  }
}

function toClearError(error: unknown): Error {
  if (error instanceof Error && error.message.trim()) return error;
  if (typeof error === "string" && error.trim()) return new Error(error);
  return new Error("本地 AI 数据清理失败。");
}

export function useSettingsLocalData({
  runtimeStatus,
  allModelStatuses,
  draftLocalModel,
  refreshRuntimeStatus,
  refreshModelStatuses,
  persistLocalDataCleared,
  deleteRuntimeSilent,
  applyLocalModelStatus,
  showToast,
  onError,
  translate,
}: UseSettingsLocalDataOptions): SettingsLocalDataController {
  const [hasLocalProfile, setHasLocalProfile] = useState<boolean>(isE2eForcedLocalData);
  const [isClearing, setIsClearing] = useState(false);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const translateRef = useRef(translate);
  translateRef.current = translate;
  const draftLocalModelRef = useRef(draftLocalModel);
  draftLocalModelRef.current = draftLocalModel;
  const hasLocalProfileRef = useRef(hasLocalProfile);
  hasLocalProfileRef.current = hasLocalProfile;

  useEffect(() => {
    let cancelled = false;
    if (isTauri() || isE2eForcedLocalData()) {
      void probeLocalProfilePresence().then((present) => {
        if (!cancelled) setHasLocalProfile(present);
      });
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = useMemo(
    () =>
      buildLocalAiDataSummary({
        runtimeStatus,
        modelStatuses: allModelStatuses,
        draftLocalModel,
        hasProfile: hasLocalProfile,
      }),
    [allModelStatuses, draftLocalModel, hasLocalProfile, runtimeStatus],
  );

  const refreshAfterFailure = useCallback(async () => {
    const [runtimeResult, modelResult] = await Promise.allSettled([
      refreshRuntimeStatus(),
      refreshModelStatuses(),
    ]);
    if (isTauri() || isE2eForcedLocalData()) {
      try {
        setHasLocalProfile(await probeLocalProfilePresence());
      } catch {
        // 刷新画像存在性失败时保留现有状态，不覆盖原始错误提示。
      }
    }
    return {
      runtimeStatus: runtimeResult.status === "fulfilled" ? runtimeResult.value : undefined,
      modelStatuses: modelResult.status === "fulfilled" ? modelResult.value : undefined,
    };
  }, [refreshModelStatuses, refreshRuntimeStatus]);

  const clearLocalData = useCallback(async () => {
    if (isClearing) return;
    setIsClearing(true);
    onErrorRef.current(null);
    let deletedRuntime = false;
    const deletedModelIds = new Set<string>();
    try {
      // 清理前必须读取磁盘真实状态：状态未加载（null/空）时不能误判为「没有可清理数据」。
      const [freshRuntime, freshModels] = await Promise.all([
        refreshRuntimeStatus(),
        refreshModelStatuses(),
      ]);
      const cleanupSummary = buildLocalAiDataSummary({
        runtimeStatus: freshRuntime,
        modelStatuses: freshModels,
        // 草稿中的 available 可能是旧持久化残留，清理规划只信刚读回的磁盘模型状态。
        draftLocalModel: {
          ...draftLocalModelRef.current,
          enabled: false,
          status: "not-downloaded",
        },
        hasProfile: hasLocalProfileRef.current,
      });

      if (isTauri()) {
        if (cleanupSummary.runtimeInstalled) {
          await deleteRuntimeSilent();
          deletedRuntime = true;
        }
        for (const modelId of cleanupSummary.downloadedModelIds) {
          const deleted = await deleteLocalAiModel(modelId);
          if (deleted.status === "failed" || deleted.error) {
            throw new Error(deleted.error ?? `本地模型 ${modelId} 删除失败。`);
          }
          deletedModelIds.add(modelId);
          applyLocalModelStatus(deleted);
        }
        const [styleHost, feedback, store] = await Promise.all([
          import("../ai/style-learning/style-learning-host"),
          import("../ai/style-learning/edit-feedback-buffer"),
          import("../ai/style-learning/style-learning-store"),
        ]);
        feedback.clearPendingEditFeedback();
        await styleHost.clearStyleProfile();
        store.useStyleLearningStore.getState().setProfile(null);
      } else {
        // Web 预览没有本地运行时与模型磁盘文件：仅清空内存态，便于 e2e / 预览验证交互。
        for (const modelId of cleanupSummary.downloadedModelIds) {
          const existing = freshModels[modelId] ?? allModelStatuses[modelId];
          if (!existing) continue;
          applyLocalModelStatus({
            ...existing,
            status: "not-downloaded",
            version: null,
            latestVersion: null,
            hasUpdate: false,
            downloadedBytes: 0,
            path: null,
            error: null,
          });
        }
        const [feedback, store] = await Promise.all([
          import("../ai/style-learning/edit-feedback-buffer"),
          import("../ai/style-learning/style-learning-store"),
        ]);
        feedback.clearPendingEditFeedback();
        store.useStyleLearningStore.getState().setProfile(null);
      }

      // 最小化落盘：让已保存设置与已被删除的本地模型/运行时对齐，避免不保存关闭后残留过期状态。
      await persistLocalDataCleared();
      setHasLocalProfile(false);
      showToastRef.current(translateRef.current("settings.ai.clearLocalDataDone"));
    } catch (error) {
      const refreshed = await refreshAfterFailure();
      if (deletedRuntime || deletedModelIds.size > 0) {
        // 中途失败也按当前磁盘真实状态持久化已确认删除项，避免不保存关闭后残留过期 ai.localModel。
        const progress: LocalAiDataCleanupProgress = {
          deletedRuntime,
          deletedModelIds: [...deletedModelIds],
          runtimeInstalledOnDisk: refreshed.runtimeStatus
            ? isRuntimeInstalledOnDisk(refreshed.runtimeStatus)
            : undefined,
          downloadedModelIdsOnDisk: refreshed.modelStatuses
            ? collectDownloadedLocalModelIds(refreshed.modelStatuses)
            : undefined,
        };
        try {
          await persistLocalDataCleared(progress);
        } catch (persistError: unknown) {
          console.warn("清理失败后持久化本地 AI 状态失败", persistError);
        }
      }
      const failure = toClearError(error);
      const message = failure.message;
      onErrorRef.current(message);
      showToastRef.current(message);
    } finally {
      setIsClearing(false);
    }
  }, [
    allModelStatuses,
    applyLocalModelStatus,
    deleteRuntimeSilent,
    isClearing,
    persistLocalDataCleared,
    refreshAfterFailure,
    refreshModelStatuses,
    refreshRuntimeStatus,
  ]);

  return {
    summary,
    isClearing,
    clearLocalData,
  };
}
