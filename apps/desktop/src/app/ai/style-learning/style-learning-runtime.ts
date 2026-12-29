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
import { listenToFolderChanged } from "../../../desktop/folder-watcher-events";
import { createDesktopStyleLearningHost, updateStyleProfile } from "./style-learning-host";
import { syncStyleLearningData } from "./style-learning-data-sync";
import {
  excludeStylePath,
  listenToStyleOpenSource,
  moveStyleExclusions,
  onStyleLearningChanged,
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

export async function recordAcceptedAiTextSideEffect(
  workspaceId: string,
  relPath: string,
  text: string,
): Promise<void> {
  rememberAcceptedAiText(workspaceId, relPath, text);
  await updateStyleProfile((latest) => recordAcceptedAiText(latest, workspaceId, relPath, text))
    .then((next) => useStyleLearningStore.getState().setProfile(next))
    .catch(() => undefined);
}

type Translate = (key: "styleLearning.relinkedToast" | "styleLearning.undoRelink") => string;

export interface StyleLearningRuntimeController {
  syncDataEnabled: (enabled: boolean) => void;
  syncWorkspaceScope: (enabled: boolean, rootPath: string | null, workspaceSession: number) => void;
  updatePrerequisites: (aiSettings: AiSettings, rootPath: string | null) => void;
  dispose: () => void;
}

/** 文档保存后，把采纳 AI 文本之后的修改特征写入画像（只写特征，不写原文） */
function flushEditFeedbackOnSave(): void {
  const snapshot = runtime.document.getSnapshot();
  const rootPath = useFileTreeStore.getState().folder?.rootPath;
  const { profile, setProfile } = useStyleLearningStore.getState();
  const workspace = findLinkedWorkspaceProfile(profile, rootPath);
  const relPath =
    rootPath && snapshot.filePath ? workspaceRelativePath(rootPath, snapshot.filePath) : null;
  if (!profile || !workspace || !relPath) return;
  const features = takeEditFeatures(
    workspace.id,
    relPath,
    snapshot.markdown,
    new Date().toISOString(),
  );
  if (features.length === 0) return;
  void updateStyleProfile((latest) => withEditFeatures(latest, workspace.id, features))
    .then(setProfile)
    .catch(() => undefined);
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
  readonly openDocumentFromTree: (path: string) => Promise<unknown>;
}): StyleLearningRuntimeController {
  const { t, openDocumentFromTree } = options;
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
      schedulerMetrics: () => desktopAiService.scheduler.waitMetrics,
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

  const unsubscribeDocument = runtime.document.subscribeTransitions((event) => {
    if (event.transition.kind === "content") {
      coordinator.noteUserInput();
    } else if (event.transition.kind === "save-settled") {
      flushEditFeedbackOnSave();
      coordinator.noteWorkspaceChanged();
    }
  });
  const unlistenFolder = listenToFolderChanged((owner) => {
    if (folderWatchLifecycle.owns(owner)) coordinator.noteWorkspaceChanged();
  });
  const unlistenLocalAi = onLocalAiUse(() => coordinator.noteLocalAiUse());
  const unlistenExclusions = onStyleLearningChanged(() => coordinator.noteWorkspaceChanged());
  let unlistenOpenSource: (() => void) | undefined;
  void listenToStyleOpenSource((absolutePath) => {
    void openDocumentFromTree(absolutePath).catch(() => undefined);
  })
    .then((dispose) => {
      unlistenOpenSource = dispose;
    })
    .catch(() => undefined);
  const onVisibility = () => coordinator.noteVisibilityChanged();
  document.addEventListener("visibilitychange", onVisibility);

  let cleanupDataSync: (() => void) | null = null;
  let cleanupScope: (() => void) | null = null;
  let prerequisitesRunId = 0;

  return {
    syncDataEnabled: (enabled) => {
      cleanupDataSync?.();
      cleanupDataSync = null;
      if (!enabled) {
        clearPendingEditFeedback();
        return;
      }
      cleanupDataSync = syncStyleLearningData(true);
    },
    syncWorkspaceScope: (enabled, rootPath, workspaceSession) => {
      cleanupScope?.();
      cleanupScope = null;
      useStyleLearningStore.getState().setVerifiedRoot(null);
      if (!enabled || !rootPath) return;

      let controller: AbortController | null = null;
      const runVerify = () => {
        controller?.abort();
        const next = new AbortController();
        controller = next;
        void verifyStyleWorkspace(rootPath, next.signal)
          .then((linked) => {
            if (!next.signal.aborted) {
              useStyleLearningStore.getState().setVerifiedRoot(linked ? rootPath : null);
            }
          })
          .catch(() => undefined);
      };

      const unsubscribe = folderWatchLifecycle.subscribeToScopeAuthorized((authorized) => {
        if (authorized.rootPath === rootPath && authorized.workspaceSession === workspaceSession) {
          runVerify();
        }
      });

      const currentAuthorized = folderWatchLifecycle.authorizedScope();
      if (
        currentAuthorized &&
        currentAuthorized.rootPath === rootPath &&
        currentAuthorized.workspaceSession === workspaceSession
      ) {
        runVerify();
      }

      cleanupScope = () => {
        unsubscribe();
        controller?.abort();
      };
    },
    updatePrerequisites: (aiSettings, rootPath) => {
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
      cleanupDataSync?.();
      cleanupScope?.();
      unsubscribeDocument();
      unlistenFolder?.();
      unlistenLocalAi();
      unlistenExclusions();
      unlistenOpenSource?.();
      document.removeEventListener("visibilitychange", onVisibility);
      coordinator.dispose();
    },
  };
}
