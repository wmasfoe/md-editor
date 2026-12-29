/**
 * @file use-style-learning-data.ts
 * @description
 * 让任意窗口（主窗口、独立设置窗口）都持有最新的画像与排除列表：
 * 开启风格学习时从本地读取一次，之后跟随其他窗口与学习轮次广播的变化。
 */
import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listenToStyleLearningData } from "./style-learning-data-sync";
import { hydrateStyleLearningData } from "./style-learning-host";
import { clearPendingEditFeedback } from "./edit-feedback-buffer";

export function useStyleLearningData(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    const unlisten = listenToStyleLearningData(clearPendingEditFeedback);
    const cancelHydration = hydrateStyleLearningData();
    return () => {
      unlisten();
      cancelHydration();
    };
  }, [enabled]);
}
