/**
 * @fileoverview 听写状态的本地化文案映射。
 *
 * 翻译键以字面量集中在这一个模块，`@md-editor/i18n` 的类型检查因此仍能覆盖到每一个键。
 * 这里只负责「状态 → 文案」的映射，不持有任何权限判断逻辑。
 */
import { t } from "@md-editor/i18n";
import type {
  DictationFailureCode,
  DictationPermissionStatus,
  DictationPhase,
  DictationSystemSettingsTarget,
} from "./types.ts";

/** What the dictation error bar button should do. */
export type DictationErrorAction =
  | { readonly kind: "systemSettings"; readonly target: DictationSystemSettingsTarget }
  | { readonly kind: "appSettings" };

/**
 * 错误浮条动作按钮的目标分流。
 *
 * 系统级权限/听写问题（麦克风被拒、语音识别被拒、系统听写未开启）必须直达
 * macOS 系统设置的对应面板；应用内授权与语言支持问题继续跳 Inkpoint 的
 * 「设置 → 编辑器 → 语音输入」卡片。其余错误用户能在正文里自己解决，不给按钮。
 */
export function dictationErrorAction(
  code: DictationFailureCode | null,
): DictationErrorAction | null {
  switch (code) {
    case "unavailable":
      // Legacy (pre-macOS 26) path only: system Keyboard Dictation switch.
      return { kind: "systemSettings", target: "dictation" };
    case "microphoneDenied":
      return { kind: "systemSettings", target: "microphone" };
    case "speechDenied":
      return { kind: "systemSettings", target: "speechRecognition" };
    case "permissionRequired":
    case "unsupported":
    case "localeUnsupported":
    case "resourcesRequired":
    case "resourceDownloadFailed":
      return { kind: "appSettings" };
    case "backendUnavailable":
    case "noAudioDevice":
      return null;
    default:
      return null;
  }
}

/** 是否有可操作的「打开设置」入口；等价于 `dictationErrorAction(code) !== null`。 */
export function dictationErrorOpensSettings(code: DictationFailureCode | null): boolean {
  return dictationErrorAction(code) !== null;
}

export function failureCopy(code: DictationFailureCode | null): string {
  switch (code) {
    case "permissionRequired":
      return t("editor.dictation.errors.permissionRequired");
    case "microphoneDenied":
      return t("editor.dictation.errors.microphoneDenied");
    case "speechDenied":
      return t("editor.dictation.errors.speechDenied");
    case "unsupported":
      return t("editor.dictation.errors.unsupported");
    case "unavailable":
      return t("editor.dictation.errors.unavailable");
    case "localeUnsupported":
      return t("editor.dictation.errors.localeUnsupported");
    case "resourcesRequired":
      return t("editor.dictation.errors.resourcesRequired");
    case "backendUnavailable":
      return t("editor.dictation.errors.backendUnavailable");
    case "noAudioDevice":
      return t("editor.dictation.errors.noAudioDevice");
    case "resourceDownloadFailed":
      return t("editor.dictation.errors.resourceDownloadFailed");
    case "transientFailure":
      return t("editor.dictation.errors.failed");
    case "busy":
      return t("editor.dictation.errors.busy");
    case "noSpeech":
      return t("editor.dictation.errors.noSpeech");
    case "timeout":
      return t("editor.dictation.errors.timeout");
    case "failed":
      return t("editor.dictation.errors.failed");
    case "cancelled":
      return t("editor.dictation.errors.cancelled");
    case "stale":
      return t("editor.dictation.errors.stale");
    case "composing":
      return t("editor.dictation.errors.composing");
    case "noEditor":
      return t("editor.dictation.errors.noEditor");
    case "blocked":
      return t("editor.dictation.errors.blocked");
    default:
      return t("editor.dictation.errors.default");
  }
}

/**
 * 设置页里的权限状态文案。
 *
 * `requestAccess` 决定「被拒/需要授权」是提示还是可操作的失败：没主动请求过之前
 * 那些状态只是说明「开启时会要求什么」，不该配一个用户点了也没用的重试按钮。
 */
export function dictationPermissionCopy(
  status: DictationPermissionStatus,
  requested: boolean,
): string {
  if (
    !requested &&
    status !== "unknown" &&
    status !== "checking" &&
    // A missing on-device model is useful information even before the user
    // flips the switch: a passive check (with microphone already authorized)
    // can surface it without ever triggering a download.
    status !== "resourcesRequired"
  ) {
    return t("editor.dictation.permission.intro");
  }
  switch (status) {
    case "unknown":
      return t("editor.dictation.permission.intro");
    case "checking":
      return t("editor.dictation.permission.checking");
    case "ready":
      return t("editor.dictation.permission.readyNotice");
    case "permissionRequired":
      return t("editor.dictation.permission.permissionRequired");
    case "microphoneDenied":
      return t("editor.dictation.permission.microphoneDenied");
    case "speechDenied":
      return t("editor.dictation.permission.speechDenied");
    case "unsupported":
      return t("editor.dictation.permission.unsupported");
    case "unavailable":
      return t("editor.dictation.permission.unavailable");
    case "localeUnsupported":
      return t("editor.dictation.permission.localeUnsupported");
    case "resourcesRequired":
      return t("editor.dictation.permission.resourcesRequired");
    case "backendUnavailable":
      return t("editor.dictation.permission.backendUnavailable");
    case "noAudioDevice":
      return t("editor.dictation.permission.noAudioDevice");
    case "transientFailure":
      return t("editor.dictation.permission.failed");
    case "failed":
      return t("editor.dictation.permission.failed");
    default:
      // 未知状态（旧配置 / 未来新增）按「开启时会要求什么」解释，绝不假装已就绪。
      return t("editor.dictation.permission.intro");
  }
}

/** 主动请求过权限之后，这些状态才需要「重试」入口。 */
export function dictationNeedsRetry(
  status: DictationPermissionStatus,
  requested: boolean,
): boolean {
  if (!requested) return false;
  return (
    status === "permissionRequired" ||
    status === "microphoneDenied" ||
    status === "speechDenied" ||
    status === "unsupported" ||
    status === "unavailable" ||
    status === "localeUnsupported" ||
    status === "resourcesRequired" ||
    status === "backendUnavailable" ||
    status === "noAudioDevice" ||
    status === "transientFailure" ||
    status === "failed"
  );
}

export function previewStatusCopy(
  phase: DictationPhase,
  errorCode: DictationFailureCode | null,
  hasSpeech: boolean,
): string {
  switch (phase) {
    case "preparing":
      return t("editor.dictation.status.preparing");
    case "listening":
      return hasSpeech
        ? t("editor.dictation.status.listening")
        : t("editor.dictation.status.listeningPrompt");
    case "finalizing":
      return t("editor.dictation.status.finalizing");
    case "canceled":
      return t("editor.dictation.status.canceled");
    case "no-speech":
      return t("editor.dictation.status.noSpeech");
    case "error":
      return failureCopy(errorCode);
    case "success":
    case "idle":
      return "";
  }
}

export function previewHintCopy(phase: DictationPhase): string | null {
  switch (phase) {
    case "preparing":
    case "finalizing":
      return t("editor.dictation.hints.escCancel");
    case "listening":
      return `${t("editor.dictation.hints.release")} · ${t("editor.dictation.hints.escCancel")}`;
    default:
      return null;
  }
}

export function previewAriaLiveCopy(
  phase: DictationPhase,
  errorCode: DictationFailureCode | null,
  hasSpeech: boolean,
): string {
  switch (phase) {
    case "idle":
      return "";
    case "success":
      return t("editor.dictation.status.written");
    case "error":
      return failureCopy(errorCode);
    default:
      return previewStatusCopy(phase, errorCode, hasSpeech);
  }
}
