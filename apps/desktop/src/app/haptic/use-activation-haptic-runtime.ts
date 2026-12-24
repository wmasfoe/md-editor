/**
 * @file use-activation-haptic-runtime.ts
 * @description 桌面端「开启 AI 时提供触感反馈」运行时：同步持久化设置与草稿跨窗预览。
 *
 * 只同步开关状态，绝不在这里或同步/恢复/重载时触发任何原生触感。
 */

import { useEffect } from "react";
import { setActivationHapticEnabled } from "./activation-haptic";
import { listenToActivationHapticPreviewChanged } from "../settings/activation-haptic-preview";

export function useActivationHapticRuntime(activationHapticEnabled: boolean): void {
  useEffect(() => {
    setActivationHapticEnabled(activationHapticEnabled);
  }, [activationHapticEnabled]);

  useEffect(() => {
    return listenToActivationHapticPreviewChanged((enabled) => {
      setActivationHapticEnabled(enabled);
    });
  }, []);

  useEffect(() => {
    return () => {
      setActivationHapticEnabled(false);
    };
  }, []);
}
