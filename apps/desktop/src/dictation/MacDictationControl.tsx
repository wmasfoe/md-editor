/**
 * @fileoverview macOS title-bar voice-input control.
 *
 * Loaded lazily only for Tauri macOS main windows. It owns the injected
 * controller, the trigger button/popover, the body/button hold recognizer and
 * the non-blocking preview portal. Partial/level updates are isolated inside
 * DictationPreview so the title bar does not re-render on every audio level.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicrophoneIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { DictationController } from "./controller.ts";
import type { DictationEditorAdapter } from "./editor-adapter.ts";
import type { DictationBridge, DictationFormatter } from "./types.ts";
import { DictationGesture } from "./gesture.ts";
import { DictationPopover, type DictationPopoverCloseReason } from "./DictationPopover.tsx";
import { DictationPreview } from "./DictationPreview.tsx";
import { useDictationSelector } from "./use-dictation-selector.ts";
import { isSamePermissionSlice } from "./view-state.ts";
import { watchVisibleDialogs } from "./blocking-dialogs.ts";
import { TitleBarHintBubble, useTitleBarHint } from "../components/TitleBarHint.tsx";

export interface MacDictationControlProps {
  readonly bridge: DictationBridge;
  readonly formatter: DictationFormatter;
  readonly editor: DictationEditorAdapter;
  readonly triggerClassName: string;
  readonly initialUiLocale?: string;
  readonly readSelectionKey?: () => string | null;
  readonly readDocumentKey?: () => string;
  readonly subscribeDocumentChange?: (listener: () => void) => () => void;
  readonly isBlocked?: () => boolean;
  readonly subscribeBlockingUi?: (listener: () => void) => () => void;
}

const samePermission = isSamePermissionSlice;

export function MacDictationControl({
  bridge,
  formatter,
  editor,
  triggerClassName,
  initialUiLocale,
  readSelectionKey,
  readDocumentKey,
  subscribeDocumentChange,
  isBlocked,
  subscribeBlockingUi,
}: MacDictationControlProps) {
  const { t, i18n } = useTranslation();
  const openMenuRef = useRef<(() => void) | null>(null);
  const [controller] = useState(
    () =>
      new DictationController({
        bridge,
        format: formatter,
        editor,
        uiLocale: initialUiLocale ?? i18n.language ?? "zh",
        onRequestMenu: () => openMenuRef.current?.(),
      }),
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverOpenRef = useRef(false);
  const suppressArmRef = useRef(false);
  const suppressArmTimerRef = useRef<number | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const setPopoverOpenSync = useCallback((open: boolean) => {
    popoverOpenRef.current = open;
    setPopoverOpen(open);
  }, []);

  const phase = useDictationSelector(controller, (state) => state.phase);
  const recording = phase === "preparing" || phase === "listening" || phase === "finalizing";
  const locale = useDictationSelector(controller, (state) => state.locale);
  const permission = useDictationSelector(
    controller,
    (state) => ({
      permissionStatus: state.permissionStatus,
      permissionErrorCode: state.permissionErrorCode,
      enabled: state.enabled,
      permissionNotice: state.permissionNotice,
      permissionRequested: state.permissionRequested,
      enablePending: state.enablePending,
    }),
    samePermission,
  );

  useEffect(() => {
    controller.setUiLocale(i18n.language || initialUiLocale || "zh");
  }, [controller, i18n.language, initialUiLocale]);

  useEffect(() => {
    if (controller.getState().enabled) {
      void controller.refreshPermission(false);
    }
    return () => {
      controller.dispose();
    };
  }, [controller]);

  const activeSession = phase === "preparing" || phase === "listening" || phase === "finalizing";
  const transientVisible =
    phase === "hint" || phase === "error" || phase === "canceled" || phase === "no-speech";

  // Active session guards cover the part after release (finalizing) where the
  // pointer recognizer has already removed its temporary listeners.
  useEffect(() => {
    if (!activeSession) return;
    const cancelIfBlocked = () => {
      if (isBlocked?.()) controller.cancelActive("blocked");
    };
    const unsubscribeBlocking = subscribeBlockingUi?.(cancelIfBlocked);
    cancelIfBlocked();
    const unsubscribeDocument = (subscribeDocumentChange ?? (() => () => {}))(() => {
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
      unsubscribeBlocking?.();
      unsubscribeDocument();
      document.removeEventListener("selectionchange", onSelectionChange, true);
      window.removeEventListener("blur", onBlur, false);
      document.removeEventListener("visibilitychange", onVisibility, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [activeSession, controller, isBlocked, subscribeBlockingUi, subscribeDocumentChange]);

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

  const closePopover = useCallback(
    (reason: DictationPopoverCloseReason) => {
      setPopoverOpenSync(false);
      if (reason === "outside") {
        suppressArmRef.current = true;
        if (suppressArmTimerRef.current !== null) {
          window.clearTimeout(suppressArmTimerRef.current);
        }
        suppressArmTimerRef.current = window.setTimeout(() => {
          suppressArmTimerRef.current = null;
          suppressArmRef.current = false;
        }, 0);
      }
      if (reason === "escape") {
        triggerRef.current?.focus({ preventScroll: true });
      }
    },
    [setPopoverOpenSync],
  );

  const openMenu = useCallback(() => {
    if (popoverOpenRef.current) return;
    // Opening the menu cancels any active/transient dictation state first.
    controller.cancelActive("escape");
    setPopoverOpenSync(true);
    void controller.refreshPermission(false);
  }, [controller, setPopoverOpenSync]);
  const handleTriggerClick = useCallback(() => {
    if (popoverOpenRef.current) {
      closePopover("trigger");
      return;
    }
    openMenu();
  }, [closePopover, openMenu]);
  const handleTriggerClickRef = useRef(handleTriggerClick);
  // Refs that events read are updated after render, never during render.
  useEffect(() => {
    handleTriggerClickRef.current = handleTriggerClick;
  }, [handleTriggerClick]);
  useEffect(() => {
    openMenuRef.current = openMenu;
  }, [openMenu]);

  const handleSelectLocale = useCallback(
    (next: typeof locale) => {
      controller.setLocale(next);
    },
    [controller],
  );
  const handleToggleEnabled = useCallback(
    (next: boolean) => {
      controller.setEnabled(next);
    },
    [controller],
  );
  const handleRequestAccess = useCallback(() => {
    void controller.refreshPermission(true);
  }, [controller]);

  // Body + button hold recognizer. Re-attached only when the editor host mounts
  // (or when the host supplies new stable helpers); no persistent window listeners.
  useEffect(() => {
    let destroyed = false;
    let frame = 0;
    let gesture: DictationGesture | null = null;
    const readDocument = readDocumentKey ?? (() => "");
    const readSelection = readSelectionKey ?? (() => null);
    const subscribeDocument = subscribeDocumentChange ?? (() => () => {});
    const attach = () => {
      if (destroyed) return;
      const editorRoot = document.querySelector<HTMLElement>("[data-dictation-editor-root]");
      const button = triggerRef.current;
      if (!editorRoot || !button) {
        frame = requestAnimationFrame(attach);
        return;
      }
      gesture = new DictationGesture({
        editorRoot,
        button,
        environment: {
          canArm(_source, _event) {
            if (popoverOpenRef.current || suppressArmRef.current) return false;
            return controller.canArm(_source);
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
          onShortPress() {
            handleTriggerClickRef.current();
          },
          readDocumentKey: readDocument,
          readSelectionKey: readSelection,
          subscribeDocumentChange: subscribeDocument,
        },
      });
    };
    attach();
    return () => {
      destroyed = true;
      cancelAnimationFrame(frame);
      gesture?.destroy();
      if (suppressArmTimerRef.current !== null) {
        window.clearTimeout(suppressArmTimerRef.current);
        suppressArmTimerRef.current = null;
      }
      suppressArmRef.current = false;
    };
  }, [controller, readDocumentKey, readSelectionKey, subscribeDocumentChange]);

  // Recording and transient feedback own the lower visual layer; never float
  // the title-bar tooltip above them.
  const hintEnabled = !popoverOpen && phase === "idle";
  const { visible: hintVisible, handlers: hintHandlers } = useTitleBarHint(hintEnabled);
  const popover = useMemo(
    () => (
      <DictationPopover
        open={popoverOpen}
        triggerRef={triggerRef}
        locale={locale}
        enabled={permission.enabled}
        permissionStatus={permission.permissionStatus}
        permissionErrorCode={permission.permissionErrorCode}
        permissionNotice={permission.permissionNotice}
        permissionRequested={permission.permissionRequested}
        enablePending={permission.enablePending}
        onSelectLocale={handleSelectLocale}
        onToggleEnabled={handleToggleEnabled}
        onRequestAccess={handleRequestAccess}
        onClose={closePopover}
      />
    ),
    [
      closePopover,
      handleRequestAccess,
      handleSelectLocale,
      handleToggleEnabled,
      locale,
      permission.enablePending,
      permission.enabled,
      permission.permissionErrorCode,
      permission.permissionNotice,
      permission.permissionRequested,
      permission.permissionStatus,
      popoverOpen,
    ],
  );

  return (
    <>
      <div
        data-testid="dictation-control"
        className="relative flex shrink-0 items-center"
        {...hintHandlers}
      >
        {/*
          Active recording state is driven only by the coarse phase slice, so the
          per-level re-render stays inside DictationPreview. The button opens a
          dialog, so `aria-pressed` would conflict with the menu semantics: the
          dynamic accessible name carries the recording state instead.
        */}
        <button
          ref={triggerRef}
          type="button"
          data-testid="dictation-trigger"
          data-recording={recording ? "true" : undefined}
          className={`${triggerClassName} ${
            recording
              ? "!bg-[var(--theme-primary-soft)] !text-[var(--theme-primary)]"
              : "aria-expanded:bg-[var(--theme-control-hover)] aria-expanded:text-[var(--theme-title)]"
          }`}
          aria-label={
            recording
              ? t("editor.dictation.triggerRecordingLabel")
              : t("editor.dictation.triggerLabel")
          }
          aria-haspopup="dialog"
          aria-expanded={popoverOpen}
          aria-controls={popoverOpen ? "dictation-popover" : undefined}
          onClick={handleTriggerClick}
        >
          <MicrophoneIcon aria-hidden="true" />
        </button>
        {hintVisible ? (
          <TitleBarHintBubble
            text={t("editor.dictation.triggerHint")}
            testId="dictation-trigger-hint"
          />
        ) : null}
        {popover}
      </div>
      <DictationPreview controller={controller} />
    </>
  );
}
