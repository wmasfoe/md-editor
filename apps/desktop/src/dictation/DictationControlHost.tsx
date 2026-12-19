/**
 * @fileoverview Production adapter for the lazily loaded macOS dictation UI.
 * Kept in its own dynamic chunk so other platforms never download dictation code.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { getCurrentLocale } from "@md-editor/i18n";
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
import { MacDictationControl } from "./MacDictationControl.tsx";
import type { DictationBridge } from "./types.ts";

export interface DictationControlHostProps {
  readonly triggerClassName: string;
}

export function DictationControlHost({ triggerClassName }: DictationControlHostProps) {
  const { getRendererPorts } = useEditorUiActions();
  const [bridge, setBridge] = useState<DictationBridge | null>(null);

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

  const readSelectionKey = useCallback(() => {
    const access = getRendererPorts();
    return access.status === "available" ? readDesktopSelectionKey(access.ports) : null;
  }, [getRendererPorts]);

  if (!bridge) return null;

  return (
    <MacDictationControl
      bridge={bridge}
      formatter={formatDictation}
      editor={editor}
      triggerClassName={triggerClassName}
      initialUiLocale={getCurrentLocale()}
      readSelectionKey={readSelectionKey}
      readDocumentKey={readDesktopDocumentKey}
      subscribeDocumentChange={subscribeDesktopDocumentChanges}
      isBlocked={isDesktopDictationBlocked}
      subscribeBlockingUi={subscribeDesktopDictationBlocking}
    />
  );
}

export default DictationControlHost;
