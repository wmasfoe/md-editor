/**
 * @file use-operation-sound-runtime.ts
 * @description 桌面端「操作音效」运行时：同步持久化设置、草稿预览与跨窗听写静音。
 */

import { useEffect } from "react";
import { setOperationSoundEnabled, stopOperationSounds } from "@md-editor/app-ui/sound";
import { listenToOperationSoundPreviewChanged } from "../settings/operation-sound-preview";
import { listenToDictationAudioMute } from "./dictation-audio-mute";

export function useOperationSoundRuntime(operationSoundEnabled: boolean): void {
  // 持久化设置 / 跨窗保存广播 / 首次加载 / 热重载：只同步开关，不播放任何提示音。
  useEffect(() => {
    setOperationSoundEnabled(operationSoundEnabled);
  }, [operationSoundEnabled]);

  // 设置窗或内嵌设置页的草稿拨动与取消回滚：所有窗口即时生效。
  useEffect(() => {
    return listenToOperationSoundPreviewChanged((enabled) => {
      setOperationSoundEnabled(enabled);
    });
  }, []);

  // 听写开始前至麦克风实际停止前跨窗静音；结束后不补播。
  useEffect(() => {
    return listenToDictationAudioMute();
  }, []);

  // 窗口卸载（含开发期 StrictMode 重放）时确保不留下余音/待播。
  useEffect(() => {
    return () => {
      stopOperationSounds();
    };
  }, []);
}
