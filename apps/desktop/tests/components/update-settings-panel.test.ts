// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import type { AppUpdateSettings, UpdateStatus } from "../../src/app/settings/app-settings";
import { UpdateSettingsPanel } from "../../src/components/settings/UpdateSettingsPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STATUS: UpdateStatus = { currentVersion: "0.30.0", state: "idle" };

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("UpdateSettingsPanel automatic download disclosure", () => {
  it("collapses auto-download when auto-check turns off and preserves the original preference", () => {
    let latest: AppUpdateSettings = { automaticCheck: true, automaticDownload: true };
    const changes: AppUpdateSettings[] = [];
    function Harness() {
      const [settings, setSettings] = useState<AppUpdateSettings>(latest);
      return createElement(UpdateSettingsPanel, {
        updateStatus: STATUS,
        isSkippedVersion: false,
        updateSettingsDraft: settings,
        isCheckingForUpdates: false,
        lastCheckedAt: null,
        onChangeUpdateSettings: (next) => {
          latest = next;
          changes.push(next);
          setSettings(next);
        },
        onCheckForUpdates: vi.fn(),
        onInstallUpdate: vi.fn(),
        onSkipVersion: vi.fn(),
        onOpenChangelog: vi.fn(),
        onOpenEnglishChangelog: vi.fn(),
      });
    }
    act(() => root.render(createElement(Harness)));

    const disclosure = container.querySelector<HTMLElement>(
      "[data-testid='update-auto-download-disclosure']",
    )!;
    expect(disclosure.dataset.state).toBe("open");
    const autoCheck = container.querySelector<HTMLInputElement>(
      "label:nth-of-type(1) input[type='checkbox']",
    )!;
    act(() => autoCheck.click());
    expect(changes.at(-1)).toEqual({ automaticCheck: false, automaticDownload: true });
    expect(disclosure.dataset.state).toBe("closed");
    expect(disclosure.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(true);
    expect(disclosure.className).toContain("ink-disclosure");

    // 重新打开自动检测：之前保留的自动下载偏好仍在（不需要重新勾选）。
    const autoCheckAgain = container.querySelector<HTMLInputElement>(
      "label:nth-of-type(1) input[type='checkbox']",
    )!;
    act(() => autoCheckAgain.click());
    expect(latest).toEqual({ automaticCheck: true, automaticDownload: true });
    expect(
      container.querySelector<HTMLElement>("[data-testid='update-auto-download-disclosure']")!
        .dataset.state,
    ).toBe("open");
  });

  it("keeps an explicit auto-download opt-out when auto-check is toggled off and back on", () => {
    let latest: AppUpdateSettings = { automaticCheck: true, automaticDownload: false };
    function Harness() {
      const [settings, setSettings] = useState<AppUpdateSettings>(latest);
      return createElement(UpdateSettingsPanel, {
        updateStatus: STATUS,
        isSkippedVersion: false,
        updateSettingsDraft: settings,
        isCheckingForUpdates: false,
        lastCheckedAt: null,
        onChangeUpdateSettings: (next) => {
          latest = next;
          setSettings(next);
        },
        onCheckForUpdates: vi.fn(),
        onInstallUpdate: vi.fn(),
        onSkipVersion: vi.fn(),
        onOpenChangelog: vi.fn(),
        onOpenEnglishChangelog: vi.fn(),
      });
    }
    act(() => root.render(createElement(Harness)));
    const autoCheck = container.querySelector<HTMLInputElement>(
      "label:nth-of-type(1) input[type='checkbox']",
    )!;
    act(() => autoCheck.click());
    expect(latest).toEqual({ automaticCheck: false, automaticDownload: false });
    act(() => autoCheck.click());
    expect(latest).toEqual({ automaticCheck: true, automaticDownload: false });
  });
});
