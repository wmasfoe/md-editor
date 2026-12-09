import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { safeUnlisten } from "./safe-unlisten";
import { isSettingsWindowSurface, resolveDesktopWindowSurface } from "./window-labels";

export { SETTINGS_WINDOW_LABEL } from "./window-labels";

export const SETTINGS_WINDOW_SHOWN_EVENT = "md-editor:settings-window-shown";

async function waitForNextPaintFrames(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") {
    return;
  }

  // 等待两帧合成提交，确保 WebKit 完成首帧光栅化后再把原生窗口置为可见，消除白/黑闪帧。
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

export function isSettingsWindow(): boolean {
  return isSettingsWindowSurface(resolveDesktopWindowSurface());
}

export async function syncNativeWindowTheme(mode: string): Promise<void> {
  if (!isTauri()) {
    return;
  }

  try {
    await invoke("sync_window_theme", { mode });
  } catch {
    // 非 Tauri 或测试环境忽略原生窗口主题同步失败
  }
}

export async function openSettingsWindow(): Promise<boolean> {
  if (!isTauri()) {
    return false;
  }

  // 设置窗口由 Rust 侧创建单例，避免主窗口和设置窗口各自竞态创建重复窗口。
  await invoke("open_settings_window");
  return true;
}

export async function revealCurrentSettingsWindow(): Promise<boolean> {
  if (!isSettingsWindow() || !isTauri()) {
    return false;
  }

  const window = getCurrentWindow();
  // 主题变量和自定义 style 已同步写入；强制完成样式计算并等待两帧提交后再让原生窗口产生首帧。
  void document.documentElement.offsetWidth;
  await waitForNextPaintFrames();
  await window.show();
  await window.setFocus();
  return true;
}

export async function hideCurrentSettingsWindow(): Promise<boolean> {
  if (!isSettingsWindow() || !isTauri()) {
    return false;
  }

  // 热复用模式：关闭或保存时仅隐藏设置窗口，保留已加载的 WebView 供下次瞬开。
  await invoke("close_settings_window");
  return true;
}

export async function closeCurrentSettingsWindow(): Promise<boolean> {
  return hideCurrentSettingsWindow();
}

export async function destroyCurrentSettingsWindow(): Promise<boolean> {
  if (!isSettingsWindow() || !isTauri()) {
    return false;
  }

  // 原生关闭事件里已经 preventDefault；这里直接销毁，避免再次触发 close-requested 形成关闭循环。
  await getCurrentWindow().destroy();
  return true;
}

export function listenToSettingsWindowShown(handler: () => void): (() => void) | undefined {
  if (!isSettingsWindow() || !isTauri()) {
    return undefined;
  }

  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;

  void listen(SETTINGS_WINDOW_SHOWN_EVENT, () => {
    handler();
  })
    .then((dispose) => {
      if (disposed) {
        safeUnlisten(dispose);
        return;
      }
      unlisten = dispose;
    })
    .catch((error: unknown) => {
      console.debug("[tauri] listen to settings-window-shown failed:", error);
    });

  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = undefined;
    safeUnlisten(fn);
  };
}
