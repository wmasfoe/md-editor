/**
 * @file use-style-learning.ts
 * @description
 * 在主窗口挂载风格学习：首帧只保留轻量条件监听，重依赖协调器与学习宿主按需加载。
 */
import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "@md-editor/i18n";
import { useAppSettings } from "../../settings-context";
import { useFileTreeStore } from "../../stores/file-tree-store";
import type { DesktopEditorActions } from "../../context/DesktopEditorActionsContext";
import type { StyleLearningRuntimeController } from "./style-learning-runtime";

/**
 * @param actions 主窗口的编辑器动作。由调用方显式传入：`useStyleLearning` 挂在
 * `DesktopEditorActionsContext` 的 Provider 之上，不能从 context 里读（读到的永远是 null）。
 */
export function useStyleLearning(
  actions: Pick<DesktopEditorActions, "openDocumentFromTree">,
): void {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const rootPath = useFileTreeStore((state) => state.folder?.rootPath ?? null);
  const workspaceSession = useFileTreeStore((state) => state.workspaceSession);
  const runtimeRef = useRef<StyleLearningRuntimeController | null>(null);
  const enabled = settings.ai.styleLearning.enabled;
  const openDocumentFromTree = actions.openDocumentFromTree;
  const latestStateRef = useRef({
    enabled,
    aiSettings: settings.ai,
    rootPath,
    workspaceSession,
  });
  latestStateRef.current = {
    enabled,
    aiSettings: settings.ai,
    rootPath,
    workspaceSession,
  };

  // 按需加载风格学习运行时：浏览器降级或冷启动解析前不阻塞首屏。
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let controller: StyleLearningRuntimeController | null = null;

    void import("./style-learning-runtime").then(({ createStyleLearningRuntime }) => {
      if (disposed) return;
      controller = createStyleLearningRuntime({ t, openDocumentFromTree });
      runtimeRef.current = controller;
      const latest = latestStateRef.current;
      controller.syncDataEnabled(latest.enabled);
      controller.syncWorkspaceScope(latest.enabled, latest.rootPath, latest.workspaceSession);
      controller.updatePrerequisites(latest.aiSettings, latest.rootPath);
    });

    return () => {
      disposed = true;
      controller?.dispose();
      runtimeRef.current = null;
    };
  }, [t, openDocumentFromTree]);

  useEffect(() => {
    runtimeRef.current?.syncDataEnabled(enabled);
  }, [enabled]);

  useEffect(() => {
    runtimeRef.current?.syncWorkspaceScope(enabled, rootPath, workspaceSession);
  }, [enabled, rootPath, workspaceSession]);

  useEffect(() => {
    runtimeRef.current?.updatePrerequisites(settings.ai, rootPath);
  }, [settings.ai, rootPath]);
}
