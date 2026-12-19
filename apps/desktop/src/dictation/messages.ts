/**
 * @fileoverview Localized copy mapping for dictation states. Keeping literal
 * translation keys in one module preserves @md-editor/i18n key checking.
 */
import { t } from "@md-editor/i18n";
import type {
  DictationFailureCode,
  DictationErrorCode,
  DictationPermissionStatus,
  DictationPhase,
} from "./types.ts";

export function dictationPermissionCopy(
  status: DictationPermissionStatus,
  errorCode: DictationErrorCode | null,
  permissionRequested: boolean,
): string {
  // Before any explicit request, "denied / required" cannot have happened yet:
  // only explain what enabling will ask for instead of prompting a retry.
  if (!permissionRequested && status !== "unknown" && status !== "checking") {
    return t("editor.dictation.permission.intro");
  }
  switch (status) {
    case "unknown":
      // Nothing has been requested yet: explain what enabling will ask for
      // instead of showing a retry affordance the user cannot act on.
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
    case "failed":
      return errorCode === "failed" || errorCode === null
        ? t("editor.dictation.permission.failed")
        : failureCopy(errorCode);
  }
}

export function dictationNeedsRetry(
  status: DictationPermissionStatus,
  permissionRequested: boolean,
): boolean {
  if (!permissionRequested) return false;
  return (
    status === "permissionRequired" ||
    status === "microphoneDenied" ||
    status === "speechDenied" ||
    status === "unsupported" ||
    status === "unavailable" ||
    status === "failed"
  );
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

export function previewStatusCopy(
  phase: DictationPhase,
  errorCode: DictationFailureCode | null,
  hasSpeech: boolean,
): string {
  switch (phase) {
    case "hint":
      return t("editor.dictation.status.hintHowToEnable");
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
      return "";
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
