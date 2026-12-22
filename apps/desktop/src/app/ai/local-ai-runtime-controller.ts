/**
 * @file local-ai-runtime-controller.ts
 * @description
 * 设置页本地推理运行时的按需控制器：读取状态、监听进度事件、执行检查更新/下载/取消/删除，
 * 并把命令错误投影为卡片状态。仅在设置页打开时通过动态 import 加载，避免进入首屏启动包。
 */
import { getLocalAiErrorCode } from "./local-ai-error-code";
import { registerLocalAiRuntimeTranslations } from "./local-ai-runtime-i18n";
import {
  buildLocalAiRuntimeErrorStatus,
  cancelLocalAiRuntimeDownload,
  checkLocalAiRuntimeUpdate,
  deleteLocalAiRuntime,
  downloadLocalAiRuntime,
  listenToLocalAiRuntimeProgress,
  readLocalAiRuntimeStatus,
  type LocalAiRuntimeStatus,
} from "./local-ai-runtime";

export interface LocalAiRuntimeControllerSink {
  readonly setStatus: (
    next:
      | LocalAiRuntimeStatus
      | null
      | ((current: LocalAiRuntimeStatus | null) => LocalAiRuntimeStatus | null),
  ) => void;
  readonly setActionPending: (pending: boolean) => void;
  readonly setCheckingUpdate: (checking: boolean) => void;
  readonly showToast: (message: string) => void;
  readonly translate: (key: string) => string;
}

export interface LocalAiRuntimeController {
  /** 读取初始状态并监听下载进度；返回清理函数。 */
  start(): () => void;
  checkUpdate(): Promise<void>;
  download(): Promise<void>;
  cancelDownload(): Promise<void>;
  deleteRuntime(options?: { readonly silent?: boolean }): Promise<void>;
}

export function createLocalAiRuntimeController(
  sink: LocalAiRuntimeControllerSink,
): LocalAiRuntimeController {
  registerLocalAiRuntimeTranslations();

  const applyStatus = (status: LocalAiRuntimeStatus) => sink.setStatus(status);
  const applyError = (error: unknown) =>
    sink.setStatus((current) => buildLocalAiRuntimeErrorStatus(current, error));

  return {
    start() {
      let disposed = false;
      void readLocalAiRuntimeStatus()
        .then((status) => {
          if (!disposed) applyStatus(status);
        })
        .catch((error: unknown) => {
          if (!disposed) applyError(error);
        });
      const disposeListener = listenToLocalAiRuntimeProgress((status) => {
        if (!disposed) applyStatus(status);
      });
      return () => {
        disposed = true;
        disposeListener?.();
      };
    },

    async checkUpdate() {
      sink.setCheckingUpdate(true);
      try {
        applyStatus(await checkLocalAiRuntimeUpdate());
      } catch (error) {
        applyError(error);
      } finally {
        sink.setCheckingUpdate(false);
      }
    },

    async download() {
      sink.setActionPending(true);
      try {
        sink.setStatus((current) =>
          current
            ? {
                ...current,
                status: "downloading",
                downloadedBytes: 0,
                errorCode: null,
                errorMessage: null,
              }
            : current,
        );
        applyStatus(await downloadLocalAiRuntime());
      } catch (error) {
        if (getLocalAiErrorCode(error) === "local-ai-runtime-download-cancelled") {
          // 取消不显示为错误；重新读取本地状态，避免停在乐观的 downloading 状态。
          try {
            applyStatus(await readLocalAiRuntimeStatus());
          } catch {
            sink.setStatus((current) =>
              current
                ? {
                    ...current,
                    status: current.installedVersion ? "installed" : "not-installed",
                    downloadedBytes: 0,
                  }
                : current,
            );
          }
          return;
        }
        applyError(error);
      } finally {
        sink.setActionPending(false);
      }
    },

    async cancelDownload() {
      sink.setActionPending(true);
      try {
        applyStatus(await cancelLocalAiRuntimeDownload());
      } catch (error) {
        applyError(error);
      } finally {
        sink.setActionPending(false);
      }
    },

    async deleteRuntime(options?: { readonly silent?: boolean }) {
      sink.setActionPending(true);
      try {
        applyStatus(await deleteLocalAiRuntime());
        if (!options?.silent) {
          sink.showToast(sink.translate("settings.ai.localRuntime.deletedToast"));
        }
      } catch (error) {
        applyError(error);
      } finally {
        sink.setActionPending(false);
      }
    },
  };
}
