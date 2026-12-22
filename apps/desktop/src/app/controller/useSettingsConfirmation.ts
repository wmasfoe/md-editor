/**
 * @file useSettingsConfirmation.ts
 * @description 设置页内部 Promise 式确认对话框状态（例如保存前后台目的地切换确认）。
 */

import { useCallback, useRef, useState } from "react";
import type { ConfirmationChoice, ConfirmationState } from "@md-editor/app-ui";

export interface SettingsConfirmationOptions {
  /** 任一挂起确认以 cancel 结束时回调（如清空保存中状态）。 */
  readonly onCancel?: () => void;
}

export interface SettingsConfirmationController {
  readonly pendingConfirmation: ConfirmationState | null;
  readonly requestConfirmation: (state: ConfirmationState) => Promise<ConfirmationChoice>;
  readonly resolvePendingConfirmation: (choice: ConfirmationChoice) => void;
  /** 以 cancel 结束挂起确认并清空弹窗态；返回是否确实存在挂起确认。 */
  readonly cancelPendingConfirmation: () => boolean;
}

export function useSettingsConfirmation(
  options: SettingsConfirmationOptions = {},
): SettingsConfirmationController {
  const [pendingConfirmation, setPendingConfirmation] = useState<ConfirmationState | null>(null);
  const resolverRef = useRef<((choice: ConfirmationChoice) => void) | null>(null);
  const onCancelRef = useRef(options.onCancel);
  onCancelRef.current = options.onCancel;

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
    if (choice === "cancel") onCancelRef.current?.();
    resolve?.(choice);
  }, []);

  const cancelPendingConfirmation = useCallback((): boolean => {
    const resolve = resolverRef.current;
    if (!resolve) return false;
    resolverRef.current = null;
    setPendingConfirmation(null);
    onCancelRef.current?.();
    resolve("cancel");
    return true;
  }, []);

  return {
    pendingConfirmation,
    requestConfirmation,
    resolvePendingConfirmation,
    cancelPendingConfirmation,
  };
}
