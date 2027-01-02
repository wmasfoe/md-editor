import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const MAIN_WINDOW_LABEL = "main";
export const SETTINGS_WINDOW_LABEL = "settings";
export const ABOUT_WINDOW_LABEL = "about";
export type EditorWindowLabel = typeof MAIN_WINDOW_LABEL | `editor-${string}`;

export function isEditorWindowLabel(label: string): label is EditorWindowLabel {
  return (
    label === MAIN_WINDOW_LABEL ||
    /^editor-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(label)
  );
}

export type DesktopWindowSurface =
  | EditorWindowLabel
  | typeof SETTINGS_WINDOW_LABEL
  | typeof ABOUT_WINDOW_LABEL
  | { readonly kind: "unknown"; readonly label: string };

export function resolveDesktopWindowSurface(search = window.location.search): DesktopWindowSurface {
  const label = isTauri()
    ? getCurrentWindow().label
    : (new URLSearchParams(search).get("window") ?? MAIN_WINDOW_LABEL);

  if (
    isEditorWindowLabel(label) ||
    label === SETTINGS_WINDOW_LABEL ||
    label === ABOUT_WINDOW_LABEL
  ) {
    return label;
  }

  return Object.freeze({ kind: "unknown" as const, label });
}

export function isSettingsWindowSurface(
  surface: DesktopWindowSurface = resolveDesktopWindowSurface(),
): boolean {
  return surface === SETTINGS_WINDOW_LABEL;
}
