/**
 * @file use-style-learning.ts
 * @description
 * 在主窗口挂载风格学习：首帧只保留轻量条件监听，重依赖协调器与学习宿主按需加载。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "@md-editor/i18n";
import { listenToFolderChanged } from "../../../desktop/folder-watcher-events";
import { runtime } from "../../runtime/editor-runtime";
import { useAppSettings } from "../../settings-context";
import {
  getFileTreeWorkspace,
  isCurrentFileTreeWorkspace,
  useFileTreeStore,
} from "../../stores/file-tree-store";
import { folderWatchLifecycle } from "../../stores/folder-watch-lifecycle";
import type { DesktopEditorActions } from "../../context/DesktopEditorActionsContext";
import { listenToStyleEvent, listenToStyleLearningData } from "./style-learning-data-sync";
import { STYLE_OPEN_SOURCE_EVENT } from "./style-learning-events";
import { subscribeToStyleExclusions } from "./style-learning-store";
import type * as StyleRuntime from "./style-learning-runtime";

let runtimeImport: Promise<typeof StyleRuntime> | undefined;
/** 输入时间、来源路径，或保存/目录变化的重新扫描通知。 */
type PendingEvent = number | string | null;

/**
 * @param actions 主窗口的编辑器动作。由调用方显式传入：`useStyleLearning` 挂在
 * `DesktopEditorActionsContext` 的 Provider 之上，不能从 context 里读（读到的永远是 null）。
 */
export function useStyleLearning(
  actions: Pick<DesktopEditorActions, "openDocumentFromTree">,
): void {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const workspaceSession = useFileTreeStore((state) => state.workspaceSession);
  const runtimeRef = useRef<StyleRuntime.StyleLearningRuntimeController | null>(null);
  const { ai } = settings;
  const { enabled, autoRelink, cloudConsent } = ai.styleLearning;
  const consentAt = cloudConsent?.grantedAt;
  const consentOrigin = cloudConsent?.origin;
  const consentProvider = cloudConsent?.provider;
  const localEnabled = ai.localModel.enabled;
  const { cloudEnabled } = ai;
  const bindings = { t, actions, ai };
  const latest = useRef(bindings);
  latest.current = bindings;

  useLayoutEffect(() => {
    if (!isTauri() || !enabled) return;
    const workspace = getFileTreeWorkspace();
    let disposed = false;
    let pending: PendingEvent[] | null = [];
    const active = () => !disposed && isCurrentFileTreeWorkspace(workspace);

    const deliver = (
      controller: StyleRuntime.StyleLearningRuntimeController,
      event: PendingEvent,
    ) => {
      if (typeof event === "string") {
        void latest.current.actions.openDocumentFromTree(event).catch(() => undefined);
      } else if (event === null) {
        controller.noteWorkspaceChanged();
      } else {
        controller.noteUserInput(event);
      }
    };
    const dispatch = (event: PendingEvent) => {
      if (!active()) return;
      if (pending) pending.push(event);
      else if (runtimeRef.current) deliver(runtimeRef.current, event);
    };

    const unsubscribeDocument = runtime.document.subscribeTransitions(
      ({ snapshot, transition }) => {
        if (transition.kind === "content") {
          dispatch(Date.now());
        } else if (transition.kind === "save-settled" && active()) {
          // 只有实时反馈需要落盘正文；冷启动队列只保留保存通知。
          if (!pending) {
            runtimeRef.current?.flushEditFeedback(transition.filePath, snapshot.savedMarkdown);
          }
          dispatch(null);
        }
      },
    );
    const unlistenFolder = listenToFolderChanged((owner) => {
      if (folderWatchLifecycle.owns(owner)) dispatch(null);
    });
    const unlistenSource = listenToStyleEvent<string>(STYLE_OPEN_SOURCE_EVENT, ({ payload }) =>
      dispatch(payload),
    );
    const discardPending = () => {
      if (pending) pending.length = 0;
      runtimeRef.current?.clearPendingEditFeedback();
    };
    const unlistenData = listenToStyleLearningData(discardPending);
    const unsubscribeExclusions = subscribeToStyleExclusions(() => {
      discardPending();
      dispatch(null);
    });

    const loading = (runtimeImport ??= import("./style-learning-runtime"));
    const disposeRuntime = () => {
      pending = null;
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
    };
    void loading
      .then(({ createStyleLearningRuntime }) => {
        if (!active() || !pending) return;
        const controller = createStyleLearningRuntime({
          t: (key) => latest.current.t(key),
          ...workspace,
        });
        runtimeRef.current = controller;
        controller.updatePrerequisites(latest.current.ai);
        // 回放中同步到达的事件继续排队；切换范围后余下的事件失效。
        for (const event of pending) {
          if (!active()) break;
          deliver(controller, event);
        }
        pending = null;
      })
      .catch(() => {
        // 停止本范围的暂存，重新开启或切换范围时允许再次尝试。
        if (runtimeImport === loading) runtimeImport = undefined;
        if (!disposed) {
          console.debug("[Style Learning] runtime startup failed");
          disposeRuntime();
        }
      });
    return () => {
      disposed = true;
      disposeRuntime();
      unsubscribeDocument();
      unlistenFolder?.();
      unlistenSource();
      unlistenData();
      unsubscribeExclusions();
    };
  }, [
    enabled,
    autoRelink,
    consentAt,
    consentOrigin,
    consentProvider,
    cloudEnabled,
    localEnabled,
    workspaceSession,
  ]);

  useEffect(() => {
    runtimeRef.current?.updatePrerequisites(ai);
  }, [ai]);
}
