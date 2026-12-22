// @vitest-environment jsdom
/**
 * @file activation-haptic-support.test.ts
 * @description 实际平台门面：仅 macOS Tauri 的 settings 窗口可见/可用，Web/uTools/main/Windows hidden。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tauri: true,
  label: "settings",
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => mocks.tauri,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: mocks.label }),
}));

import { isActivationHapticSupported } from "../../../src/app/haptic/activation-haptic";

function setPlatform(platform: string, userAgent: string): void {
  Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
  Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });
}

afterEach(() => {
  mocks.tauri = true;
  mocks.label = "settings";
  setPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
});

describe("isActivationHapticSupported platform scope", () => {
  it("is true only for macOS Tauri inside the trusted settings window", () => {
    setPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    mocks.tauri = true;
    mocks.label = "settings";
    expect(isActivationHapticSupported()).toBe(true);

    mocks.label = "main";
    expect(isActivationHapticSupported()).toBe(false);
    mocks.label = "about";
    expect(isActivationHapticSupported()).toBe(false);

    mocks.label = "settings";
    mocks.tauri = false;
    expect(isActivationHapticSupported()).toBe(false);

    mocks.tauri = true;
    setPlatform("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(isActivationHapticSupported()).toBe(false);
  });
});
