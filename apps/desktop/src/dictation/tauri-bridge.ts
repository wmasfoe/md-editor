/**
 * @fileoverview Real Tauri 2 bridge for macOS dictation.
 * Loaded lazily only when the macOS desktop control is actually shown.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { DictationBridge, DictationEvent } from "./types.ts";
import { normalizeDictationEvent, normalizeDictationPrepareStatus } from "./errors.ts";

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
      await invoke<void>("dictation_stop", { sessionId, cancel });
    },
    haptic(pattern) {
      // Fire-and-forget: AppKit ignores unsupported hardware and a missing
      // command must never block or fail the dictation state machine.
      void invoke<void>("trigger_haptic_feedback", { pattern }).catch(() => {});
    },
  };
}
