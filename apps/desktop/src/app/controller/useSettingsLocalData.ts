/**
 * @file useSettingsLocalData.ts
 * @description 设置页「清理本地 AI 数据」摘要与执行流程。
 *
 * 清理范围：已安装的本地推理运行时、全部已下载本地模型、本地写作画像与待提交编辑反馈。
 * 仅当本地 AI 关闭时在卡片底部展示入口；清理成功后由调用方弹出完成 Toast。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { AiLocalModelSettings } from "@md-editor/ai";
import { deleteLocalAiModel, type LocalAiModelCommandStatus } from "../ai/local-ai-model";
import { buildLocalAiDataSummary, type LocalAiDataSummary } from "../ai/local-ai-data-summary";
import type { LocalAiRuntimeStatus } from "../ai/local-ai-runtime-state";

export interface UseSettingsLocalDataOptions {
  readonly runtimeStatus: LocalAiRuntimeStatus | null;
  readonly allModelStatuses: Readonly<Record<string, LocalAiModelCommandStatus>>;
  readonly draftLocalModel: AiLocalModelSettings;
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

export function useSettingsLocalData({
  runtimeStatus,
  allModelStatuses,
  draftLocalModel,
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

  const clearLocalData = useCallback(async () => {
    if (isClearing) return;
    setIsClearing(true);
    onErrorRef.current(null);
    try {
      if (isTauri()) {
        if (summary.runtimeInstalled) {
          await deleteRuntimeSilent();
        }
        for (const modelId of summary.downloadedModelIds) {
          const deleted = await deleteLocalAiModel(modelId);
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
        for (const modelId of summary.downloadedModelIds) {
          const existing = allModelStatuses[modelId];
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
      setHasLocalProfile(false);
      showToastRef.current(translateRef.current("settings.ai.clearLocalDataDone"));
    } catch (error) {
      onErrorRef.current(error instanceof Error ? error.message : "本地 AI 数据清理失败。");
    } finally {
      setIsClearing(false);
    }
  }, [
    allModelStatuses,
    applyLocalModelStatus,
    deleteRuntimeSilent,
    isClearing,
    summary.downloadedModelIds,
    summary.runtimeInstalled,
  ]);

  return {
    summary,
    isClearing,
    clearLocalData,
  };
}
