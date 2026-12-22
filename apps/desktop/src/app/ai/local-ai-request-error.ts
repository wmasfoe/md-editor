/**
 * @file local-ai-request-error.ts
 * @description
 * 用户主动发起的本地推理失败时的统一提示：按结构化 error.code 判断运行时不可用，
 * 给出可跳转到 AI 设置页运行时卡片的操作，绝不自动下载运行时。
 */

import type { ToastAction } from "../stores/toast-store";
import { openSettingsTarget } from "../settings/settings-target-navigation";
import { getLocalAiErrorCode } from "./local-ai-error-code";
import { registerLocalAiRuntimeTranslations } from "./local-ai-runtime-i18n";
import {
  formatLocalAiErrorMessage,
  isLocalAiRuntimeUnavailableCode,
  localAiRuntimeErrorTranslationKey,
} from "./local-ai-runtime-state";

export interface AiRequestErrorPresenter {
  readonly translate: (key: string) => string;
  readonly showToast: (message: string | null, action?: ToastAction, durationMs?: number) => void;
  readonly openSettings: () => void;
}

export function presentAiRequestError(
  error: unknown,
  presenter: AiRequestErrorPresenter,
  fallbackMessage = "AI 请求失败。",
): void {
  registerLocalAiRuntimeTranslations();
  const code = getLocalAiErrorCode(error);
  if (isLocalAiRuntimeUnavailableCode(code)) {
    const key = localAiRuntimeErrorTranslationKey(code);
    const message = key
      ? presenter.translate(key)
      : formatLocalAiErrorMessage(error, fallbackMessage);
    presenter.showToast(
      message,
      {
        label: presenter.translate("settings.ai.localRuntime.openSettingsAction"),
        run: () => openSettingsTarget("ai-runtime", presenter.openSettings),
      },
      9000,
    );
    return;
  }
  presenter.showToast(formatLocalAiErrorMessage(error, fallbackMessage));
}
