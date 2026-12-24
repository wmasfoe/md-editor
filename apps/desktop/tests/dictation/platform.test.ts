import { beforeEach, describe, expect, it, vi } from "vitest";

const isTauriMock = vi.fn(() => false);
const isMacPlatformMock = vi.fn(() => true);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => isTauriMock(),
  Channel: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("../../src/app/AppWindowChrome", () => ({
  isMacPlatform: () => isMacPlatformMock(),
}));

import {
  installDictationTestBridge,
  isDictationPlatformSupported,
} from "../../src/dictation/platform";

describe("dictation platform gate", () => {
  beforeEach(() => {
    isTauriMock.mockReset();
    isMacPlatformMock.mockReset();
  });

  it("requires both Tauri and macOS in production-like builds", () => {
    isTauriMock.mockReturnValue(true);
    isMacPlatformMock.mockReturnValue(true);
    expect(isDictationPlatformSupported()).toBe(true);

    isMacPlatformMock.mockReturnValue(false);
    expect(isDictationPlatformSupported()).toBe(false);

    isTauriMock.mockReturnValue(false);
    isMacPlatformMock.mockReturnValue(true);
    expect(isDictationPlatformSupported()).toBe(false);
    expect(isDictationPlatformSupported()).toBe(false);
  });

  it("ignores test-bridge installation outside the e2e build", () => {
    installDictationTestBridge({
      prepare: async () => "ready",
      start: async () => {},
      stop: async () => true,
    });
    isTauriMock.mockReturnValue(false);
    isMacPlatformMock.mockReturnValue(true);
    expect(isDictationPlatformSupported()).toBe(false);
    isTauriMock.mockReturnValue(true);
    isMacPlatformMock.mockReturnValue(false);
    expect(isDictationPlatformSupported()).toBe(false);
  });
});
