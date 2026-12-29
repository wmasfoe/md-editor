/**
 * @file use-accepted-ai-text.ts
 * @description
 * 记录用户采纳的 AI 文本（只存句子 hash），学习时跳过这些句子，避免把模型措辞学成用户风格。
 */
import { useCallback } from "react";
import type { SuggestionAcceptedEvent } from "@md-editor/editor";
import { runtime } from "../../runtime/editor-runtime";
import { useAppSettings } from "../../settings-context";
import { useFileTreeStore } from "../../stores/file-tree-store";
import { workspaceRelativePath } from "./paths";
import { findLinkedWorkspaceProfile, useStyleLearningStore } from "./style-learning-store";

export function useAcceptedAiTextRecorder(): (event: SuggestionAcceptedEvent) => void {
  const { settings } = useAppSettings();
  const enabled = settings.ai?.styleLearning.enabled;

  return useCallback(
    (event: SuggestionAcceptedEvent) => {
      if (!enabled) return;
      const rootPath = useFileTreeStore.getState().folder?.rootPath;
      const filePath = runtime.document.getSnapshot().filePath;
      const { profile } = useStyleLearningStore.getState();
      const workspace = findLinkedWorkspaceProfile(profile, rootPath);
      if (!rootPath || !filePath || !profile || !workspace) return;
      const relPath = workspaceRelativePath(rootPath, filePath);
      if (!relPath) return;
      void import("./style-learning-runtime")
        .then(({ recordAcceptedAiTextSideEffect }) =>
          recordAcceptedAiTextSideEffect(workspace.id, relPath, event.text),
        )
        .catch(() => undefined);
    },
    [enabled],
  );
}
