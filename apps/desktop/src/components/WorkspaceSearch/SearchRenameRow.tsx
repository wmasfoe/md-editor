import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { isComposingKeyboardEvent } from "../../lib/keyboard";

export type SearchRenameResult =
  | { readonly kind: "applied"; readonly workspaceSession: number; readonly affectedPath: string }
  | {
      readonly kind: "unchanged" | "cancelled" | "busy" | "stale";
      readonly workspaceSession: number;
    }
  | { readonly kind: "failed"; readonly workspaceSession: number; readonly message: string };

export interface SearchRenameRowProps {
  readonly workspaceSession: number;
  readonly sourcePath: string;
  readonly originalName: string;
  readonly label: string;
  readonly busyMessage: string;
  readonly staleMessage: string;
  readonly renameResultItem: (input: {
    workspaceSession: number;
    sourcePath: string;
    newName: string;
  }) => Promise<SearchRenameResult>;
  readonly sourceIsCurrent: (session: number, path: string) => boolean;
  readonly interactionIsCurrent: (session: number) => boolean;
  readonly sessionIsCurrent: (session: number) => boolean;
  readonly onFailureAfterExit: (message: string) => void;
  readonly onComplete: (result: SearchRenameResult, restoreFocus: boolean) => void;
  readonly onCancel: (restoreFocus: boolean) => void;
}

/** Search owns this editor; it never writes the hidden tree's editing state. */
export function SearchRenameRow(props: SearchRenameRowProps) {
  const {
    workspaceSession,
    sourcePath,
    originalName,
    label,
    busyMessage,
    staleMessage,
    renameResultItem,
    sourceIsCurrent,
    interactionIsCurrent,
    sessionIsCurrent,
    onFailureAfterExit,
    onComplete,
    onCancel,
  } = props;
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const focusEpoch = useRef(0);
  const cancelled = useRef(false);
  const [value, setValue] = useState(originalName);
  const latestValue = useRef(originalName);
  const editRevision = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The parent keys this editor by session and source path; later rerenders must not steal focus.
  const initial = useRef({ sourceIsCurrent, workspaceSession, sourcePath, onCancel, originalName });
  useLayoutEffect(() => {
    const start = initial.current;
    if (!start.sourceIsCurrent(start.workspaceSession, start.sourcePath)) {
      start.onCancel(false);
      return;
    }
    const element = input.current;
    if (!element) return;
    element.focus();
    const suffix = start.originalName.lastIndexOf(".");
    element.setSelectionRange(0, suffix > 0 ? suffix : start.originalName.length);
  }, []);
  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  async function submit() {
    if (pending.current || cancelled.current) return;
    if (!sourceIsCurrent(workspaceSession, sourcePath)) {
      setError(staleMessage);
      return;
    }
    pending.current = true;
    setSaving(true);
    setError(null);
    const epoch = focusEpoch.current;
    const submittedRevision = editRevision.current;
    let result: SearchRenameResult;
    try {
      result = await renameResultItem({ workspaceSession, sourcePath, newName: value });
    } catch {
      result = { kind: "failed", workspaceSession, message: staleMessage };
    }
    pending.current = false;
    if (cancelled.current || !interactionIsCurrent(workspaceSession)) {
      if (
        result.kind === "failed" &&
        result.workspaceSession === workspaceSession &&
        sessionIsCurrent(workspaceSession)
      )
        onFailureAfterExit(result.message);
      return;
    }
    setSaving(false);
    if (
      result.workspaceSession !== workspaceSession ||
      (result.kind === "applied" && !result.affectedPath)
    ) {
      setError(staleMessage);
      return;
    }
    if (result.kind === "failed" || result.kind === "busy" || result.kind === "stale") {
      if (editRevision.current !== submittedRevision) return;
      setError(
        result.kind === "failed"
          ? result.message
          : result.kind === "busy"
            ? busyMessage
            : staleMessage,
      );
      return;
    }
    onComplete(result, focusEpoch.current === epoch && document.activeElement === input.current);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKeyboardEvent(event.nativeEvent)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelled.current = true;
      onCancel(document.activeElement === input.current && interactionIsCurrent(workspaceSession));
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void submit();
    }
  }
  return (
    <div className="px-2 py-1">
      <input
        ref={input}
        aria-label={label}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        aria-busy={saving}
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          if (latestValue.current !== next) {
            editRevision.current++;
            setError(null);
          }
          latestValue.current = next;
          setValue(next);
        }}
        onBlur={() => {
          focusEpoch.current++;
        }}
        onKeyDown={onKeyDown}
        className="h-7 w-full min-w-0 rounded-lg border-0 bg-[var(--theme-surface)] px-2 text-[13px] text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-[var(--theme-primary)]"
      />
      {error && (
        <p
          id={errorId}
          role="alert"
          className="m-0 pt-1 text-[12px] text-[var(--theme-danger-text)]"
        >
          {error}
        </p>
      )}
    </div>
  );
}
