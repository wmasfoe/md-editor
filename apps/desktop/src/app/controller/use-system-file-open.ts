import { useEffect, useRef } from "react";
import { listenToDesktopFileOpens } from "../../desktop/file-open-events";

export function useSystemFileOpen(
  openRecentFile: (path: string) => Promise<void>,
  showToast: (message: string) => void,
): void {
  // Keep the OS listener stable across renders, including while an unsaved-file
  // confirmation is pending. Opening uses the existing protected document action.
  const current = useRef({ openRecentFile, showToast });
  current.current = { openRecentFile, showToast };
  useEffect(
    () =>
      listenToDesktopFileOpens(
        (path) => current.current.openRecentFile(path),
        (error) =>
          current.current.showToast(error instanceof Error ? error.message : String(error)),
      ),
    [],
  );
}
