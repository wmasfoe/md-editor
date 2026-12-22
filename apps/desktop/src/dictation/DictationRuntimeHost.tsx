/**
 * @fileoverview 听写运行宿主（无顶栏 DOM、无弹窗、无快捷键）。
 *
 * 只在「有活动正文文档 + 非资源预览 + 平台支持 + 设置里已开启语音输入」时被懒加载挂载，
 * 因此未开启听写时是**零 chunk 加载、零 DOM 监听、零交互开销**。挂载后它只做四件事：
 * 1. 持有 `DictationController`（会话状态机与权限探测）；
 * 2. 持有 `DictationGesture`（唯一的触发入口：正文长按）；
 * 3. 渲染 `<DictationPreview />`（底部非阻塞浮条 + 权限错误态的「打开设置」）；
 * 4. 把「正在使用麦克风」这一布尔值同步给顶栏动态状态图标。
 *
 * 触发入口刻意只有一个：顶栏常驻按钮、Space 长按、首次提示都已下线。用户要开启听写
 * 只能走「设置 → 编辑器 → 语音输入」，因此这里不需要任何引导型 UI。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { getCurrentLocale, useTranslation } from "@md-editor/i18n";
import { formatDictation } from "./format-dictation.ts";
import { createDesktopDictationEditor } from "./editor-adapter.ts";
import {
  isDesktopDictationBlocked,
  readDesktopDocumentKey,
  readDesktopSelectionKey,
  subscribeDesktopDictationBlocking,
  subscribeDesktopDocumentChanges,
} from "./desktop-editor.ts";
import { runtime } from "../app/runtime/editor-runtime";
import { loadDictationBridge } from "./platform.ts";
import { DictationController, type DictationExternalConfig } from "./controller.ts";
import { DictationGesture } from "./gesture.ts";
import { DictationPreview } from "./DictationPreview.tsx";
import { useDictationSelector } from "./use-dictation-selector.ts";
import { setDictationActive } from "./activity-store.ts";
import { publishDictationAudioMute } from "../app/sound/dictation-audio-mute";
import { watchVisibleDialogs } from "./blocking-dialogs.ts";
import type { DictationBridge, DictationPhase, DictationSystemSettingsTarget } from "./types.ts";
import { openSettingsTarget } from "../app/settings/settings-target-navigation";
import { useAppSettings } from "../app/settings-context";

/** 正在使用麦克风的三个阶段；顶栏动态状态图标只关心这一个布尔值。 */
const RECORDING_PHASES: ReadonlySet<DictationPhase> = new Set([
  "preparing",
  "listening",
  "finalizing",
]);

export interface DictationRuntimeHostProps {
  /** 设置里的听写配置；宿主只读取，不写回。 */
  readonly config: DictationExternalConfig;
}

export function DictationRuntimeHost({ config }: DictationRuntimeHostProps) {
  const { getRendererPorts } = useEditorUiActions();
  const { i18n } = useTranslation();
  const { openSettings } = useAppSettings();
  const [bridge, setBridge] = useState<DictationBridge | null>(null);

  // 桥只在 Tauri macOS 下真正可用；e2e 由测试注入。加载失败就什么都不做。
  useEffect(() => {
    let cancelled = false;
    void loadDictationBridge()
      .then((loaded) => {
        if (!cancelled) setBridge(loaded);
      })
      .catch(() => {
        if (!cancelled) setBridge(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const editor = useMemo(
    () =>
      createDesktopDictationEditor({
        getRendererPorts: () => {
          const access = getRendererPorts();
          return access.status === "available"
            ? { status: "available", ports: access.ports }
            : { status: "unavailable" };
        },
        getSnapshot: () => runtime.document.getSnapshot(),
        isBlocked: isDesktopDictationBlocked,
      }),
    [getRendererPorts],
  );

  if (!bridge) return null;

  return (
    <DictationRuntime
      bridge={bridge}
      editor={editor}
      getRendererPorts={getRendererPorts}
      config={config}
      uiLocale={i18n.language || getCurrentLocale()}
      openSettings={openSettings}
    />
  );
}

interface DictationRuntimeProps {
  readonly bridge: DictationBridge;
  readonly editor: ReturnType<typeof createDesktopDictationEditor>;
  readonly getRendererPorts: ReturnType<typeof useEditorUiActions>["getRendererPorts"];
  readonly config: DictationExternalConfig;
  readonly uiLocale: string;
  readonly openSettings: () => void;
}

function DictationRuntime({
  bridge,
  editor,
  getRendererPorts,
  config,
  uiLocale,
  openSettings,
}: DictationRuntimeProps) {
  const [controller] = useState(
    () =>
      new DictationController({
        bridge,
        format: formatDictation,
        editor,
        uiLocale,
        config,
        // 听写开始前停余音并跨窗静音，直到麦克风实际停止才解除。
        onMicrophoneActiveChange: (active) => publishDictationAudioMute(active),
      }),
  );

  const phase = useDictationSelector(controller, (state) => state.phase);
  const recording = RECORDING_PHASES.has(phase);

  // 顶栏动态状态图标：只有真的在用麦克风时才亮，结束/取消/失败立刻熄灭。
  // 用 ref 记住上次写入值，避免每帧电平变化都走一次 store 写入。
  const reportedRef = useRef(false);
  useEffect(() => {
    if (reportedRef.current === recording) return;
    reportedRef.current = recording;
    setDictationActive(recording);
  }, [recording]);
  useEffect(() => {
    return () => {
      reportedRef.current = false;
      setDictationActive(false);
    };
  }, []);

  // 界面语言变化：只影响「跟随界面语言」时的实际听写语言。
  useEffect(() => {
    controller.setUiLocale(uiLocale);
  }, [controller, uiLocale]);

  // 设置变化（含跨窗口同步）：是否开启与语言都单向流入控制器。
  useEffect(() => {
    controller.syncExternalConfig(config);
  }, [controller, config]);

  // 挂载即被动探测一次：宿主只在「设置已开启」时才会被加载，因此这一次探测就是
  // 「打开应用后的初始权限结论」，长按正文时据此判断是直接启动还是先给原因浮条。
  useEffect(() => {
    if (controller.getState().enabled) {
      void controller.refreshPermission(false);
    }
  }, [controller]);

  // 回到主窗口 / 重新显示时被动重查一次权限，并合并对账错过的原生停止确认。
  useEffect(() => {
    const reconcile = () => {
      void controller.reconcileStoppedSessions();
    };
    const refreshIfNeeded = () => {
      reconcile();
      if (controller.getState().permissionStatus !== "ready") {
        void controller.refreshPermission(false);
      }
    };
    window.addEventListener("focus", refreshIfNeeded, false);
    window.addEventListener("pointerdown", reconcile, { capture: true, passive: true });
    window.addEventListener("keydown", reconcile, { capture: true });
    return () => {
      window.removeEventListener("focus", refreshIfNeeded, false);
      window.removeEventListener("pointerdown", reconcile, true);
      window.removeEventListener("keydown", reconcile, true);
    };
  }, [controller]);

  // 卸载即彻底停：dispose 会取消在途会话并补发 cancel，麦克风不会留在后台。
  useEffect(() => {
    return () => {
      controller.dispose();
    };
  }, [controller]);

  // 正文长按识别器：只绑定 editorRoot，没有任何顶栏按钮或键盘绑定。
  useEffect(() => {
    let destroyed = false;
    let frame = 0;
    let gesture: DictationGesture | null = null;
    const attach = () => {
      if (destroyed) return;
      const editorRoot = document.querySelector<HTMLElement>("[data-dictation-editor-root]");
      if (!editorRoot) {
        frame = requestAnimationFrame(attach);
        return;
      }
      gesture = new DictationGesture({
        editorRoot,
        environment: {
          canArm(source, _event) {
            return controller.canArm(source);
          },
          onHoldStart(source) {
            return controller.handleHoldStart(source);
          },
          onRelease(source) {
            controller.handleRelease(source);
          },
          onCancel(_source, reason) {
            controller.cancelActive(reason);
          },
          readDocumentKey: readDesktopDocumentKey,
          readSelectionKey: () => {
            const access = getRendererPorts();
            return access.status === "available" ? readDesktopSelectionKey(access.ports) : null;
          },
          subscribeDocumentChange: subscribeDesktopDocumentChanges,
        },
      });
    };
    attach();
    return () => {
      destroyed = true;
      cancelAnimationFrame(frame);
      gesture?.destroy();
    };
  }, [controller, getRendererPorts]);

  // 会话进行中的打断守卫：弹窗、文档/选区变化、失焦、隐藏、Esc 都会取消。
  const activeSession = recording;
  useEffect(() => {
    if (!activeSession) return;
    const cancelIfBlocked = () => {
      if (isDesktopDictationBlocked()) controller.cancelActive("blocked");
    };
    const unsubscribeBlocking = subscribeDesktopDictationBlocking(cancelIfBlocked);
    cancelIfBlocked();
    const unsubscribeDocument = subscribeDesktopDocumentChanges(() => {
      if (controller.isApplying) return;
      if (!controller.isActiveTargetValid()) controller.cancelActive("document");
    });
    const onSelectionChange = () => {
      if (controller.isApplying) return;
      if (!controller.isActiveTargetValid()) controller.cancelActive("selection");
    };
    const onBlur = () => controller.cancelActive("blur");
    const onVisibility = () => {
      if (document.visibilityState === "hidden" || document.hidden) {
        controller.cancelActive("hidden");
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      controller.cancelActive("escape");
    };
    document.addEventListener("selectionchange", onSelectionChange, true);
    window.addEventListener("blur", onBlur, false);
    document.addEventListener("visibilitychange", onVisibility, true);
    window.addEventListener("keydown", onKeyDown, true);
    const stopDialogWatch = watchVisibleDialogs(() => {
      controller.cancelActive("dialog");
    });
    return () => {
      stopDialogWatch();
      unsubscribeBlocking();
      unsubscribeDocument();
      document.removeEventListener("selectionchange", onSelectionChange, true);
      window.removeEventListener("blur", onBlur, false);
      document.removeEventListener("visibilitychange", onVisibility, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [activeSession, controller]);

  // 瞬态反馈（已取消 / 无语音 / 错误）也要能用 Esc 关掉。
  const transientVisible = phase === "error" || phase === "canceled" || phase === "no-speech";
  useEffect(() => {
    if (!transientVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      controller.cancelActive("escape");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [transientVisible, controller]);

  const handleOpenSettings = useCallback(() => {
    openSettingsTarget("editor-dictation", openSettings);
  }, [openSettings]);

  const handleOpenSystemSettings = useCallback(
    (target: DictationSystemSettingsTarget) => {
      try {
        const result = bridge.openSystemSettings?.(target);
        if (result !== undefined && typeof result.catch === "function") {
          void result.catch(() => {});
        }
      } catch {
        // Opening System Settings is best-effort and must never throw into the UI.
      }
    },
    [bridge],
  );

  return (
    <DictationPreview
      controller={controller}
      onOpenSettings={handleOpenSettings}
      onOpenSystemSettings={bridge.openSystemSettings ? handleOpenSystemSettings : undefined}
    />
  );
}

export default DictationRuntimeHost;
