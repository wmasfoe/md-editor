/**
 * @fileoverview Real Tauri 2 bridge for macOS dictation.
 * Loaded lazily only when the macOS desktop control is actually shown.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { DictationBridge, DictationEvent } from "./types.ts";
import {
  normalizeDictationEvent,
  normalizeDictationPrepareStatus,
  normalizeDictationResourceProgress,
} from "./errors.ts";

export function createTauriDictationBridge(): DictationBridge {
  return {
    async prepare({ locale, requestAccess }) {
      const status = await invoke<string>("dictation_prepare", {
        locale,
        requestAccess,
      });
      return normalizeDictationPrepareStatus(status);
    },
    async start({ sessionId, locale, onEvent }) {
      const channel = new Channel<DictationEvent>((payload) => {
        const normalized = normalizeDictationEvent(payload);
        if (normalized) onEvent(normalized);
      });
      await invoke<void>("dictation_start", {
        sessionId,
        locale,
        onEvent: channel,
      });
    },
    async stop({ sessionId, cancel }) {
      const confirmed = await invoke<boolean>("dictation_stop", { sessionId, cancel });
      return confirmed === true;
    },
    async confirmStopped(sessionIds) {
      const confirmed = await invoke<unknown>("dictation_confirm_stopped", {
        sessionIds: [...sessionIds],
      });
      return Array.isArray(confirmed)
        ? confirmed.filter((sessionId): sessionId is string => typeof sessionId === "string")
        : [];
    },
    haptic(pattern) {
      // Fire-and-forget: AppKit ignores unsupported hardware and a missing
      // command must never block or fail the dictation state machine.
      void invoke<void>("trigger_haptic_feedback", { pattern }).catch(() => {});
    },
    openSystemSettings(target) {
      // Fire-and-forget like haptics: opening System Settings must never block
      // or fail the dictation state machine and only whitelisted targets cross IPC.
      void invoke<void>("dictation_open_system_settings", { target }).catch(() => {});
    },
    async downloadResources({ requestId, locale, onProgress }) {
      const channel = new Channel<unknown>((payload) => {
        const progress = normalizeDictationResourceProgress(payload);
        if (progress) onProgress(progress);
      });
      await invoke<void>("dictation_download_resources", {
        requestId,
        locale,
        onEvent: channel,
      });
    },
    async cancelDownloadResources({ requestId }) {
      await invoke<void>("dictation_cancel_resource_download", { requestId });
    },
  };
}
