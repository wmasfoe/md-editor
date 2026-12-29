/**
 * @file style-learning-data-sync.ts
 * @description
 * 同步风格学习画像与排除列表的跨窗口监听逻辑，供设置窗口 hook 与主窗口按需运行时复用。
 */
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { StyleExclusionsDocument, StyleProfileDocument } from "@md-editor/ai/style";
import { safeUnlisten } from "../../../desktop/safe-unlisten";
import {
  STYLE_EXCLUSIONS_CHANGED_EVENT,
  STYLE_PROFILE_CHANGED_EVENT,
  loadStyleExclusions,
  loadStyleProfile,
} from "./style-learning-host";
import { clearPendingEditFeedback } from "./edit-feedback-buffer";
import { notifyStyleLearningChanged } from "./style-exclusions";
import { useStyleLearningStore } from "./style-learning-store";

export function syncStyleLearningData(enabled: boolean): () => void {
  if (!isTauri() || !enabled) return () => undefined;
  let cancelled = false;
  void Promise.all([loadStyleProfile(), loadStyleExclusions()])
    .then(([profile, exclusions]) => {
      if (cancelled) return;
      useStyleLearningStore.getState().setProfile(profile);
      useStyleLearningStore.getState().setExclusions(exclusions);
    })
    .catch(() => undefined);

  const unlisteners: Array<Promise<() => void>> = [
    listen<StyleProfileDocument | null>(STYLE_PROFILE_CHANGED_EVENT, (event) => {
      const current = useStyleLearningStore.getState().profile;
      // 其他窗口清除了数据：本窗口内存中暂存的 AI 原文一并丢弃。
      if (!event.payload || (current && event.payload.epoch !== current.epoch)) {
        clearPendingEditFeedback();
      }
      useStyleLearningStore.getState().setProfile(event.payload);
    }).catch(() => () => undefined),
    listen<StyleExclusionsDocument>(STYLE_EXCLUSIONS_CHANGED_EVENT, (event) => {
      useStyleLearningStore.getState().setExclusions(event.payload);
      // 设置窗口的排除/恢复也要唤醒学习（主窗口的本地修改已经通知过协调器）。
      notifyStyleLearningChanged();
    }).catch(() => () => undefined),
  ];
  return () => {
    cancelled = true;
    for (const unlisten of unlisteners) {
      void unlisten.then((dispose) => safeUnlisten(dispose)).catch(() => undefined);
    }
  };
}
