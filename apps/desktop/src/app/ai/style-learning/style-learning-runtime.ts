/**
 * @file style-learning-runtime.ts
 * @description
 * 风格学习重依赖运行时：按需加载协调器、宿主读写、排除监听与模型调度，
 * 避免在应用冷启动包体中静态携带整套风格学习引擎与宿主模块。
 */
import { STANDARD_LOCAL_MODEL_ID, type AiSettings } from "@md-editor/ai";
import { desktopAiService } from "../desktop-ai-service";
import { desktopLocalAiBridge, onLocalAiUse, readLocalAiModelStatus } from "../local-ai-model";
import { runtime } from "../../runtime/editor-runtime";
import { useFileTreeStore } from "../../stores/file-tree-store";
import { folderWatchLifecycle } from "../../stores/folder-watch-lifecycle";
import { useToastStore } from "../../stores/toast-store";
import {
  createDesktopStyleLearningHost,
  hydrateStyleLearningData,
  updateLocalStyleProfile,
} from "./style-learning-host";
import {
  excludeStylePath,
  moveStyleExclusions,
  restoreStylePath,
  syncStyleLearningRename,
  undoStyleRelinkTo,
} from "./style-exclusions";
import { StyleLearningCoordinator, recordAcceptedAiText } from "./style-learning-coordinator";
import {
  clearPendingEditFeedback,
  rememberAcceptedAiText,
  takeEditFeatures,
  withEditFeatures,
} from "./edit-feedback-buffer";
import { workspaceRelativePath } from "./paths";
import { findLinkedWorkspaceProfile, useStyleLearningStore } from "./style-learning-store";

export { excludeStylePath, restoreStylePath, syncStyleLearningRename };

export function recordAcceptedAiTextSideEffect(
  workspaceId: string,
  relPath: string,
  text: string,
): Promise<void> {
  rememberAcceptedAiText(workspaceId, relPath, text);
  return updateLocalStyleProfile((latest) =>
    recordAcceptedAiText(latest, workspaceId, relPath, text),
  );
}

type Translate = (key: "styleLearning.relinkedToast" | "styleLearning.undoRelink") => string;

export interface StyleLearningRuntimeController {
  noteUserInput: (at: number) => void;
  noteWorkspaceChanged: () => void;
  flushEditFeedback: (filePath: string, savedMarkdown: string) => void;
  clearPendingEditFeedback: () => void;
  updatePrerequisites: (aiSettings: AiSettings) => void;
  dispose: () => void;
}

/** 文档保存后，把采纳 AI 文本之后的修改特征写入画像（只写特征，不写原文） */
function flushEditFeedbackOnSave(
  rootPath: string | null,
  filePath: string,
  savedMarkdown: string,
): void {
  const { profile } = useStyleLearningStore.getState();
  const workspace = findLinkedWorkspaceProfile(profile, rootPath);
  const relPath = rootPath && workspaceRelativePath(rootPath, filePath);
  if (!workspace || !relPath) return;
  const features = takeEditFeatures(workspace.id, relPath, savedMarkdown, new Date().toISOString());
  if (features.length === 0) return;
  void updateLocalStyleProfile((latest) => withEditFeatures(latest, workspace.id, features)).catch(
    () => undefined,
  );
}

/** 创建当前工作区的学习引擎（引擎依赖 Markdown 解析器，按需加载） */
async function createStyleLearningEngine(rootPath: string) {
  const { StyleLearningEngine } = await import("@md-editor/ai/style-engine");
  return new StyleLearningEngine({
    host: createDesktopStyleLearningHost(rootPath),
    inference: {
      // 与续写、纠错共用同一个调度器，学习任务以独占方式派发并可被抢占。
      schedule: (options) => desktopAiService.scheduler.schedule(options),
      bridge: desktopLocalAiBridge,
    },
  });
}

async function verifyStyleWorkspace(rootPath: string, signal: AbortSignal): Promise<boolean> {
  return (await createStyleLearningEngine(rootPath)).verifyWorkspace(signal);
}

export function createStyleLearningRuntime(options: {
  readonly t: Translate;
  readonly rootPath: string | null;
  readonly workspaceSession: number;
}): StyleLearningRuntimeController {
  const { t, rootPath, workspaceSession } = options;
  const coordinator = new StyleLearningCoordinator(
    {
      now: () => Date.now(),
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (handle) => window.clearTimeout(handle as number),
      isDocumentDirty: () => runtime.document.getSnapshot().isDirty,
      isWindowVisible: () => document.visibilityState === "visible",
    },
    {
      run: async ({ rootPath: root, autoRelink, signal }) =>
        (await createStyleLearningEngine(root)).run({ autoRelink, signal }),
    },
    {
      onDocumentChanged: (document) => {
        const store = useStyleLearningStore.getState();
        store.setProfile(document);
        // 学习轮次写入前已做过身份校验，仍关联的工作区可以直接应用画像。
        const root = useFileTreeStore.getState().folder?.rootPath ?? null;
        store.setVerifiedRoot(findLinkedWorkspaceProfile(document, root) ? root : null);
      },
      ...(import.meta.env.DEV && {
        schedulerMetrics: () => desktopAiService.scheduler.waitMetrics,
      }),
      onRelinked: ({ fromRoot, toRoot, profileId }) => {
        void moveStyleExclusions(fromRoot, toRoot).catch(() => undefined);
        // 提示里直接提供“撤销”：不需要用户再去找设置页。
        useToastStore.getState().showToast(t("styleLearning.relinkedToast"), {
          label: t("styleLearning.undoRelink"),
          run: () => {
            void undoStyleRelinkTo(profileId, toRoot, fromRoot).catch(() => undefined);
          },
        });
      },
    },
  );

  const unlistenLocalAi = onLocalAiUse(() => coordinator.noteLocalAiUse());
  const onVisibility = () => coordinator.noteVisibilityChanged();
  document.addEventListener("visibilitychange", onVisibility);

  const cancelHydration = hydrateStyleLearningData();
  let verification: AbortController | undefined;
  const verifyScope = (authorized: { rootPath: string; workspaceSession: number }) => {
    if (authorized.rootPath !== rootPath || authorized.workspaceSession !== workspaceSession)
      return;
    verification?.abort();
    const next = new AbortController();
    verification = next;
    void verifyStyleWorkspace(rootPath, next.signal)
      .then((linked) => {
        if (!next.signal.aborted) {
          useStyleLearningStore.getState().setVerifiedRoot(linked ? rootPath : null);
        }
      })
      .catch(() => undefined);
  };
  const unlistenScope = folderWatchLifecycle.subscribeToScopeAuthorized(verifyScope);
  const authorized = folderWatchLifecycle.authorizedScope();
  if (authorized) verifyScope(authorized);
  let prerequisitesRunId = 0;

  return {
    noteUserInput: (at) => coordinator.noteUserInput(at),
    noteWorkspaceChanged: () => coordinator.noteWorkspaceChanged(),
    flushEditFeedback: (filePath, savedMarkdown) =>
      flushEditFeedbackOnSave(rootPath, filePath, savedMarkdown),
    clearPendingEditFeedback,
    updatePrerequisites: (aiSettings) => {
      const currentRun = ++prerequisitesRunId;
      void readLocalAiModelStatus(STANDARD_LOCAL_MODEL_ID)
        .then((status) => status.status === "available")
        .catch(() => false)
        .then((standardModelReady) => {
          if (currentRun !== prerequisitesRunId) return;
          coordinator.update({ settings: aiSettings, standardModelReady, rootPath });
        });
    },
    dispose: () => {
      prerequisitesRunId += 1;
      cancelHydration();
      unlistenScope();
      verification?.abort();
      useStyleLearningStore.getState().setVerifiedRoot(null);
      clearPendingEditFeedback();
      unlistenLocalAi();
      document.removeEventListener("visibilitychange", onVisibility);
      coordinator.dispose();
    },
  };
}
