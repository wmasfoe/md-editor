/**
 * @file useSettingsLocalRuntime.ts
 * @description 设置页本地推理运行时控制器与按需自动下载意图。
 *
 * 契约：
 * - 读取/迁移设置永不自动下载运行时；
 * - 只有用户把「本地 AI」开关从 false → true 才产生一次带唯一 `draftRuntimeJobId` 的安装意图；
 * - 运行时状态尚未返回（null）时等待首次读取，再核对草稿仍开启且本次草稿会话仍有效；
 * - 草稿独占下载在关闭本地 AI / 取消 / Esc / 关闭设置窗时中止，保存则解除归属让下载继续；
 * - 用户手动点内联取消后，本次草稿会话不再自动重触发。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { LocalAiRuntimeController } from "../ai/local-ai-runtime-controller";
import type { LocalAiRuntimeStatus } from "../ai/local-ai-runtime-state";

type StatusUpdater =
  | LocalAiRuntimeStatus
  | null
  | ((current: LocalAiRuntimeStatus | null) => LocalAiRuntimeStatus | null);

export interface UseSettingsLocalRuntimeOptions {
  readonly showToast: (message: string | null) => void;
  readonly translate: (key: string) => string;
  readonly isLocalAiEnabled: () => boolean;
}

export interface SettingsLocalRuntimeController {
  readonly status: LocalAiRuntimeStatus | null;
  readonly isActionPending: boolean;
  readonly isCheckingUpdate: boolean;
  readonly draftRuntimeJobId: string | null;
  readonly isRuntimeAutoDownloading: boolean;
  readonly refreshStatus: () => Promise<LocalAiRuntimeStatus>;
  readonly checkUpdate: () => Promise<void>;
  readonly download: () => Promise<void>;
  readonly cancelDownload: () => Promise<void>;
  readonly deleteRuntime: () => Promise<void>;
  readonly deleteRuntimeSilent: () => Promise<void>;
  readonly resetDraftSession: () => void;
  readonly noteLocalAiEnabledChanged: (previousEnabled: boolean, nextEnabled: boolean) => void;
  readonly cancelDraftOwnedRuntimeDownload: () => Promise<void>;
  readonly releaseDraftOwnership: () => void;
}

function createRuntimeJobId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `runtime-job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useSettingsLocalRuntime({
  showToast,
  translate,
  isLocalAiEnabled,
}: UseSettingsLocalRuntimeOptions): SettingsLocalRuntimeController {
  const [status, setStatus] = useState<LocalAiRuntimeStatus | null>(null);
  const [isActionPending, setIsActionPending] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [draftRuntimeJobId, setDraftRuntimeJobId] = useState<string | null>(null);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const translateRef = useRef(translate);
  translateRef.current = translate;
  const isLocalAiEnabledRef = useRef(isLocalAiEnabled);
  isLocalAiEnabledRef.current = isLocalAiEnabled;

  const mountedRef = useRef(false);
  const controllerRef = useRef<LocalAiRuntimeController | null>(null);
  const creationRef = useRef<Promise<LocalAiRuntimeController | null> | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const statusRef = useRef<LocalAiRuntimeStatus | null>(null);

  const jobIdRef = useRef<string | null>(null);
  const jobSessionRef = useRef(-1);
  const sessionRef = useRef(0);
  const autoCancelledInSessionRef = useRef(false);
  const startedJobRef = useRef<string | null>(null);
  const maybeAutoStartRef = useRef<(() => void) | null>(null);

  const clearJobOwnership = useCallback(() => {
    jobIdRef.current = null;
    jobSessionRef.current = -1;
    setDraftRuntimeJobId(null);
  }, []);

  const applyStatus = useCallback((next: StatusUpdater) => {
    const resolved = typeof next === "function" ? next(statusRef.current) : next;
    statusRef.current = resolved;
    setStatus(resolved);
    maybeAutoStartRef.current?.();
  }, []);

  const ensureController = useCallback((): Promise<LocalAiRuntimeController | null> => {
    if (controllerRef.current) return Promise.resolve(controllerRef.current);
    if (!creationRef.current) {
      creationRef.current = import("../ai/local-ai-runtime-controller")
        .then(({ createLocalAiRuntimeController }) => {
          if (!mountedRef.current) return null;
          const controller = createLocalAiRuntimeController({
            setStatus: applyStatus,
            setActionPending: setIsActionPending,
            setCheckingUpdate: setIsCheckingUpdate,
            showToast: (message) => showToastRef.current(message),
            translate: (key) => translateRef.current(key),
          });
          controllerRef.current = controller;
          stopRef.current = controller.start();
          return controller;
        })
        .finally(() => {
          creationRef.current = null;
        });
    }
    return creationRef.current;
  }, [applyStatus]);

  const runAction = useCallback(
    async (action: (controller: LocalAiRuntimeController) => Promise<void>, label: string) => {
      try {
        const controller = await ensureController();
        if (controller) await action(controller);
      } catch (error: unknown) {
        console.warn(`${label}失败`, error);
      }
    },
    [ensureController],
  );

  const maybeAutoStart = useCallback(() => {
    const jobId = jobIdRef.current;
    if (!jobId || autoCancelledInSessionRef.current) return;
    if (startedJobRef.current === jobId) return;
    if (!isLocalAiEnabledRef.current()) return;
    if (jobSessionRef.current !== sessionRef.current) {
      clearJobOwnership();
      return;
    }
    const currentStatus = statusRef.current;
    // 首次状态尚未返回：保持待命，等读取完成后再核对。
    if (currentStatus === null) return;
    if (currentStatus.status !== "not-installed") return;
    // Web 预览没有原生运行时下载能力，只在桌面端自动触发安装。
    if (!isTauri()) return;
    startedJobRef.current = jobId;
    void ensureController()
      .then((controller) => {
        if (!controller) return;
        // 异步创建控制器期间用户可能已关闭开关、取消或结束本次草稿会话。
        if (
          jobIdRef.current !== jobId ||
          jobSessionRef.current !== sessionRef.current ||
          autoCancelledInSessionRef.current ||
          !isLocalAiEnabledRef.current()
        ) {
          return;
        }
        return controller.download();
      })
      .catch((error: unknown) => {
        console.warn("自动下载本地推理运行时失败", error);
      });
  }, [clearJobOwnership, ensureController]);
  maybeAutoStartRef.current = maybeAutoStart;

  useEffect(() => {
    mountedRef.current = true;
    void ensureController().catch((error: unknown) => {
      console.warn("本地推理运行时控制器加载失败", error);
    });
    return () => {
      mountedRef.current = false;
      stopRef.current?.();
      stopRef.current = null;
      controllerRef.current = null;
      creationRef.current = null;
    };
  }, [ensureController]);

  const refreshStatus = useCallback(async () => {
    const controller = await ensureController();
    if (!controller) throw new Error("本地推理运行时控制器不可用。");
    return controller.refresh();
  }, [ensureController]);

  const checkUpdate = useCallback(
    () => runAction((controller) => controller.checkUpdate(), "检查本地推理运行时更新"),
    [runAction],
  );

  const download = useCallback(
    () => runAction((controller) => controller.download(), "下载本地推理运行时"),
    [runAction],
  );

  const cancelInternal = useCallback(
    (reason: string) => runAction((controller) => controller.cancelDownload(), reason),
    [runAction],
  );

  const cancelDownload = useCallback(async () => {
    // 手动取消：本次草稿会话不再自动重触发。
    autoCancelledInSessionRef.current = true;
    clearJobOwnership();
    await cancelInternal("取消本地推理运行时下载");
  }, [cancelInternal, clearJobOwnership]);

  const deleteRuntime = useCallback(
    () => runAction((controller) => controller.deleteRuntime(), "删除本地推理运行时"),
    [runAction],
  );

  const deleteRuntimeSilent = useCallback(async () => {
    const controller = await ensureController();
    if (!controller) throw new Error("本地推理运行时控制器不可用。");
    await controller.deleteRuntime({ silent: true });
  }, [ensureController]);

  const resetDraftSession = useCallback(() => {
    sessionRef.current += 1;
    clearJobOwnership();
    startedJobRef.current = null;
    autoCancelledInSessionRef.current = false;
  }, [clearJobOwnership]);

  const noteLocalAiEnabledChanged = useCallback(
    (previousEnabled: boolean, nextEnabled: boolean) => {
      if (previousEnabled === nextEnabled) return;
      if (!nextEnabled) {
        const ownedJobId = jobIdRef.current;
        const isDownloading = statusRef.current?.status === "downloading";
        clearJobOwnership();
        if (ownedJobId && isDownloading) {
          void cancelInternal("取消本地推理运行时下载");
        }
        return;
      }

      // false → true：产生一次新的自动安装意图（是否真正启动由会话取消标记与状态决定）。
      startedJobRef.current = null;
      const jobId = createRuntimeJobId();
      jobIdRef.current = jobId;
      jobSessionRef.current = sessionRef.current;
      setDraftRuntimeJobId(jobId);
      maybeAutoStart();
    },
    [cancelInternal, clearJobOwnership, maybeAutoStart],
  );

  const cancelDraftOwnedRuntimeDownload = useCallback(async () => {
    const ownedJobId = jobIdRef.current;
    const isDownloading = statusRef.current?.status === "downloading";
    clearJobOwnership();
    startedJobRef.current = null;
    if (ownedJobId && isDownloading) {
      await cancelInternal("取消本地推理运行时下载");
    }
  }, [cancelInternal, clearJobOwnership]);

  const releaseDraftOwnership = useCallback(() => {
    // 保存后解除草稿独占：已在进行的下载继续完成，不再随窗口关闭而取消。
    clearJobOwnership();
    startedJobRef.current = null;
  }, [clearJobOwnership]);

  const isRuntimeAutoDownloading =
    draftRuntimeJobId !== null &&
    status?.status === "downloading" &&
    !autoCancelledInSessionRef.current;

  return {
    status,
    isActionPending,
    isCheckingUpdate,
    draftRuntimeJobId,
    isRuntimeAutoDownloading,
    refreshStatus,
    checkUpdate,
    download,
    cancelDownload,
    deleteRuntime,
    deleteRuntimeSilent,
    resetDraftSession,
    noteLocalAiEnabledChanged,
    cancelDraftOwnedRuntimeDownload,
    releaseDraftOwnership,
  };
}
