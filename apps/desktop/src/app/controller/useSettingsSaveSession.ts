import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useSettingsConfirmation } from "./useSettingsConfirmation";

/** An IPC request id identifies the reply, but only the current draft session
 * and its latest save attempt may still commit that reply or update the UI. */
export function useSettingsSaveSession() {
  const session = useRef({ attempt: 0 });
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const { cancelPendingConfirmation, ...confirmation } = useSettingsConfirmation({
    onCancel: () => setIsSavingSettings(false),
  });

  const resetSession = useCallback(() => {
    const next = { attempt: 0 };
    session.current = next;
    cancelPendingConfirmation();
    setIsSavingSettings(false);
    // A subsequent save also supersedes an unfinished read or rollback.
    return () => session.current === next && next.attempt === 0;
  }, [cancelPendingConfirmation]);

  // Invalidate during unmount, before a promise can resume ahead of passive cleanup.
  useLayoutEffect(
    () => () => {
      resetSession();
    },
    [resetSession],
  );

  const beginSave = useCallback(() => {
    const current = session.current;
    const attempt = ++current.attempt;
    cancelPendingConfirmation();
    setIsSavingSettings(true);
    const isCurrent = () => session.current === current && current.attempt === attempt;
    return {
      isCurrent,
      finish() {
        if (isCurrent()) setIsSavingSettings(false);
      },
    };
  }, [cancelPendingConfirmation]);

  return { ...confirmation, isSavingSettings, resetSession, beginSave };
}
