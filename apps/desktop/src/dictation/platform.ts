/**
 * @fileoverview Platform gate and bridge loader.
 *
 * Production support is exactly "Tauri + macOS". The e2e hook below is replaced
 * at compile time (`import.meta.env.MODE === "e2e"`) and is present only in the
 * e2e build, so neither a URL flag nor a global switch can bypass production
 * platform or permission checks.
 */
import type { DictationBridge } from "./types.ts";
import { isTauri } from "@tauri-apps/api/core";
import { isMacPlatform } from "../app/AppWindowChrome.tsx";

let e2eBridge: DictationBridge | null = null;

export function installDictationTestBridge(bridge: DictationBridge | null): void {
  if (import.meta.env.MODE !== "e2e") return;
  e2eBridge = bridge;
}

export function isDictationPlatformSupported(): boolean {
  if (import.meta.env.MODE === "e2e") {
    return e2eBridge !== null;
  }
  return isTauri() && isMacPlatform();
}

export async function loadDictationBridge(): Promise<DictationBridge> {
  if (import.meta.env.MODE === "e2e" && e2eBridge) {
    return e2eBridge;
  }
  const { createTauriDictationBridge } = await import("./tauri-bridge.ts");
  return createTauriDictationBridge();
}
