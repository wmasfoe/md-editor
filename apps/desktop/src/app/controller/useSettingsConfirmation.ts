/**
 * @file useSettingsConfirmation.ts
 * @description 设置页内部 Promise 式确认对话框状态（例如保存前后台目的地切换确认）。
 */

import { useCallback, useRef, useState } from "react";
import type { ConfirmationChoice, ConfirmationState } from "@md-editor/app-ui";

export interface SettingsConfirmationController {
  readonly pendingConfirmation: ConfirmationState | null;
  readonly requestConfirmation: (state: ConfirmationState) => Promise<ConfirmationChoice>;
  readonly resolvePendingConfirmation: (choice: ConfirmationChoice) => void;
}

export function useSettingsConfirmation(): SettingsConfirmationController {
  const [pendingConfirmation, setPendingConfirmation] = useState<ConfirmationState | null>(null);
  const resolverRef = useRef<((choice: ConfirmationChoice) => void) | null>(null);

  const requestConfirmation = useCallback((state: ConfirmationState) => {
    return new Promise<ConfirmationChoice>((resolve) => {
      const previous = resolverRef.current;
      resolverRef.current = resolve;
      setPendingConfirmation(state);
      previous?.("cancel");
    });
  }, []);

  const resolvePendingConfirmation = useCallback((choice: ConfirmationChoice) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPendingConfirmation(null);
    resolve?.(choice);
  }, []);

  return { pendingConfirmation, requestConfirmation, resolvePendingConfirmation };
}
