/**
 * @file dictation-audio-mute.ts
 * @description 听写期间的跨窗静音通道。
 *
 * 主窗口在收音真正开始前（长按阈值 / 原生 start 之前）发布 `active: true`，
 * 直到麦克风实际停止（原生 final/error 或 stop 完成后）才发布 `active: false`。
 * 所有窗口收到后都会停掉正在播放的提示音并丢弃待播；解除后不补播。
 */

import { emit, listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { setOperationSoundsSuspended } from "@md-editor/app-ui/sound";
import { safeUnlisten } from "../../desktop/safe-unlisten";

export const DICTATION_AUDIO_MUTE_EVENT = "md-editor-dictation-audio-mute";

interface DictationAudioMutePayload {
  readonly active: boolean;
  readonly emittedAt: number;
}

function normalizePayload(raw: unknown): boolean | null {
  if (typeof raw !== "object" || raw === null) return null;
  const active = (raw as { readonly active?: unknown }).active;
  return typeof active === "boolean" ? active : null;
}

/** 立即本地静音并广播到所有窗口（发送窗自身也收到同值事件，幂等）。 */
export function publishDictationAudioMute(active: boolean): void {
  const value = active === true;
  setOperationSoundsSuspended(value);
  const payload: DictationAudioMutePayload = { active: value, emittedAt: Date.now() };
  if (isTauri()) {
    void emit<DictationAudioMutePayload>(DICTATION_AUDIO_MUTE_EVENT, payload).catch(() => {
      // 广播失败不阻断听写状态机。
    });
    return;
  }
  try {
    window.dispatchEvent(new CustomEvent(DICTATION_AUDIO_MUTE_EVENT, { detail: payload }));
  } catch {
    // 非浏览器环境忽略。
  }
}

/** 监听跨窗静音状态（主编辑窗与独立设置窗都挂载）。 */
export function listenToDictationAudioMute(): (() => void) | undefined {
  if (typeof window === "undefined") return undefined;

  if (isTauri()) {
    let unlisten: (() => void | Promise<void>) | undefined;
    let disposed = false;
    void listen<unknown>(DICTATION_AUDIO_MUTE_EVENT, (event) => {
      const active = normalizePayload(event.payload);
      if (active !== null) setOperationSoundsSuspended(active);
    })
      .then((dispose) => {
        if (disposed) {
          safeUnlisten(dispose);
          return;
        }
        unlisten = dispose;
      })
      .catch((error: unknown) => {
        console.debug("[tauri] listen to dictation audio mute failed:", error);
      });
    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
    };
  }

  const listener = (event: Event) => {
    const active = normalizePayload((event as CustomEvent<unknown>).detail);
    if (active !== null) setOperationSoundsSuspended(active);
  };
  window.addEventListener(DICTATION_AUDIO_MUTE_EVENT, listener);
  return () => window.removeEventListener(DICTATION_AUDIO_MUTE_EVENT, listener);
}
