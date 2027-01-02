import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CodeMirrorEditor, type CodeMirrorEditorProps } from "@md-editor/editor/react";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { useTranslation } from "@md-editor/i18n";
import { useOptionalEditorUiActions } from "../hooks/useEditorUi";
import {
  requestEditorMessageRefresh,
  subscribeEditorTranslations,
  type EditorTranslationHost,
  type EditorTranslationSubscription,
} from "./editor-translation-refresh";

export type AppEditorProps = CodeMirrorEditorProps;

/** Connect application outline, language and command access to the standalone React editor. */
export function AppEditor({
  onCursorLineChange,
  onRendererPortsChange,
  language,
  translateEditorMessage,
  ...props
}: AppEditorProps) {
  const actions = useOptionalEditorUiActions();
  const { i18n } = useTranslation();
  const [ports, setPorts] = useState<CodeMirrorEditorPorts | null>(null);
  // Rotated only by real dictionary/language/instance changes so the editor's
  // translator-input field refreshes projection and labels without input.
  const [translationRevision, setTranslationRevision] = useState(0);
  const callbacks = useRef({ onCursorLineChange, onRendererPortsChange });
  callbacks.current = { onCursorLineChange, onRendererPortsChange };

  // Stable across ordinary React renders; reads the live instance `t` on every call.
  const defaultTranslateEditorMessage = useMemo(() => {
    void translationRevision;
    return (key: string, fallback: string) => {
      if (!i18n) return fallback;
      return i18n.t(key, { defaultValue: fallback }) as string;
    };
  }, [i18n, translationRevision]);
  const usesDefaultTranslator = translateEditorMessage === undefined;
  const effectiveTranslateEditorMessage = translateEditorMessage ?? defaultTranslateEditorMessage;
  const effectiveLanguage = language ?? i18n?.language;

  const explicitLanguageRef = useRef(language);
  explicitLanguageRef.current = language;
  const committedLanguageRef = useRef(effectiveLanguage);
  const refreshPendingRef = useRef(false);
  // Monotonic mirror of `translationRevision` requests; pending is consumed only
  // after the render carrying that revision passes the callback to the child.
  const pendingRevisionRef = useRef(0);
  const subscriptionRef = useRef<EditorTranslationSubscription | null>(null);
  const previousI18nRef = useRef<typeof i18n | null>(null);
  const previousUsedDefaultRef = useRef<boolean | null>(null);

  const requestTranslationRefresh = useCallback(() => {
    refreshPendingRef.current = true;
    pendingRevisionRef.current += 1;
    setTranslationRevision((revision) => revision + 1);
  }, []);

  useLayoutEffect(() => {
    const previousI18n = previousI18nRef.current;
    const previousUsedDefault = previousUsedDefaultRef.current;
    const currentI18n = i18n ?? null;
    previousI18nRef.current = currentI18n;
    previousUsedDefaultRef.current = usesDefaultTranslator;
    const switchedToDefault = previousUsedDefault === false;
    const instanceChanged = previousUsedDefault !== null && previousI18n !== currentI18n;
    // A language change is already delivered through CodeMirrorEditor's language
    // effect with the callback from this render; rotating it again would leave
    // an unconsumed callback identity for the next ordinary input transaction.
    const languageWillChange =
      (explicitLanguageRef.current ?? i18n?.language) !== committedLanguageRef.current;
    if (usesDefaultTranslator && (switchedToDefault || instanceChanged) && !languageWillChange) {
      requestTranslationRefresh();
    }
    if (!usesDefaultTranslator || !i18n) return;
    const subscription = subscribeEditorTranslations(i18n as unknown as EditorTranslationHost, {
      getExplicitLanguage: () => explicitLanguageRef.current,
      requestRefresh: requestTranslationRefresh,
    });
    subscriptionRef.current = subscription;
    return () => {
      if (subscriptionRef.current === subscription) subscriptionRef.current = null;
      subscription.dispose();
    };
  }, [i18n, usesDefaultTranslator, requestTranslationRefresh]);

  useLayoutEffect(() => {
    const languageChanged = effectiveLanguage !== committedLanguageRef.current;
    committedLanguageRef.current = effectiveLanguage;
    if (!usesDefaultTranslator) {
      refreshPendingRef.current = false;
      return;
    }
    if (!refreshPendingRef.current) return;
    // Consume pending only once the render carrying the rotated callback has
    // committed; the child has already written that callback into its ref.
    if (translationRevision < pendingRevisionRef.current) return;
    if (languageChanged) {
      // CodeMirrorEditor's existing language effect already dispatched setLanguage
      // with the updated translator ref during this commit; avoid a duplicate.
      refreshPendingRef.current = false;
      return;
    }
    if (!ports) return;
    refreshPendingRef.current = false;
    requestEditorMessageRefresh(ports);
  }, [usesDefaultTranslator, ports, effectiveLanguage, translationRevision]);

  const handlePortsChange = useCallback((next: CodeMirrorEditorPorts | null) => {
    setPorts(next);
    callbacks.current.onRendererPortsChange?.(next);
  }, []);

  useLayoutEffect(() => {
    if (ports && actions) return actions.registerRendererPorts(ports);
  }, [actions, ports]);

  // useTranslation already subscribes to language changes; the child refreshes lint once.
  return (
    <CodeMirrorEditor
      {...props}
      language={effectiveLanguage}
      translateEditorMessage={effectiveTranslateEditorMessage}
      onCursorLineChange={(line) => {
        callbacks.current.onCursorLineChange?.(line);
        actions?.updateActiveOutlineForLine(line);
      }}
      onRendererPortsChange={handlePortsChange}
    />
  );
}
