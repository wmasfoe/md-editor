// @vitest-environment jsdom
/**
 * @file ai-settings-beam-lifecycle.test.tsx
 * @description AI 设置卡片光晕生命周期：1→2 完成后清空、卸载重挂不重播、关闭单个引擎即清空、切换标签清空。
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  updateCloudAiEnabled,
  updateLocalAiEnabled,
  type AiSettings,
} from "@md-editor/ai";
import { changeLanguage } from "@md-editor/i18n";
import type { AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";
import type { AiSettingsBeamController } from "../../../src/app/ai/use-ai-settings-beam";
import type { AiEngineId, AiEngineToggleSource } from "../../../src/app/ai/ai-settings-beam-types";

const beamStub = vi.hoisted(() => ({
  completions: new Map<string, (triggerId: string) => void>(),
}));
const soundMock = vi.hoisted(() => ({ play: vi.fn() }));
const hapticMock = vi.hoisted(() => ({ trigger: vi.fn() }));
const pointerMock = vi.hoisted(() => ({
  tracker: {
    recordClick: vi.fn(),
    cancel: vi.fn(),
    consume: vi.fn(() => true),
  },
}));

function BeamStub({
  trigger,
  onComplete,
}: {
  readonly trigger?: AiActivationBeamTrigger | null;
  readonly onComplete?: (triggerId: string) => void;
}) {
  if (trigger && onComplete) beamStub.completions.set(trigger.id, onComplete);
  return createElement("div", {
    "data-ai-beam-stub": "",
    "data-trigger-id": trigger?.id ?? "",
    "data-trigger-intensity": trigger?.intensity ?? "",
  });
}

vi.mock("@md-editor/app-ui/ai-beam", () => ({
  AiActivationBeamOverlay: BeamStub,
}));
vi.mock("@md-editor/app-ui/sound", () => ({
  playOperationSound: soundMock.play,
}));
vi.mock("../../../src/app/haptic/activation-haptic", () => ({
  triggerActivationHaptic: hapticMock.trigger,
}));
vi.mock("../../../src/app/haptic/pointer-gesture", () => ({
  createTrustedPointerGestureTracker: () => pointerMock.tracker,
}));
vi.mock("../../../src/desktop/ai-activation-beam", () => ({
  emitCrossWindowAiBeam: vi.fn(),
  emitCrossWindowAiBeamCancel: vi.fn(),
  warmCrossWindowAiBeamSender: vi.fn(() => () => {}),
}));
vi.mock("../../../src/app/ai/desktop-ai-service", () => ({
  desktopAiService: { testConnection: vi.fn() },
}));
vi.mock("../../../src/components/settings/style-learning/StyleLearningSettings", () => ({
  StyleLearningSettings: () => createElement("div", { "data-style-learning-stub": "" }),
}));

import { AiSettingsPanel } from "../../../src/components/settings/AiSettingsPanel";
import { useAiSettingsBeam } from "../../../src/app/ai/use-ai-settings-beam";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = vi.fn();
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let latestBeam!: AiSettingsBeamController;

function Harness({ showPanel }: { readonly showPanel: boolean }) {
  const aiBeam = useAiSettingsBeam({ surface: "main" });
  latestBeam = aiBeam;
  const [settings, setSettings] = useState<AiSettings>(DEFAULT_AI_SETTINGS);

  const toggle = (engine: AiEngineId, enabled: boolean, source: AiEngineToggleSource): void => {
    const previousActiveCount = Number(settings.cloudEnabled) + Number(settings.localModel.enabled);
    const nextActiveCount =
      engine === "cloud"
        ? Number(enabled) + Number(settings.localModel.enabled)
        : Number(settings.cloudEnabled) + Number(enabled);
    aiBeam.notifyEngineToggle({
      engine,
      enabled,
      previousActiveCount,
      nextActiveCount,
      source,
    });
    setSettings((current) =>
      engine === "cloud"
        ? updateCloudAiEnabled(current, enabled)
        : updateLocalAiEnabled(current, enabled),
    );
  };

  return createElement(
    "div",
    null,
    showPanel
      ? createElement(AiSettingsPanel, {
          aiSettingsDraft: settings,
          isLocalModelActionPending: false,
          onChangeAiSettings: setSettings,
          onDownloadLocalModel: noop,
          onCancelLocalModelDownload: noop,
          onDeleteLocalModel: noop,
          onToggleCloudAi: (enabled, source) => toggle("cloud", enabled, source),
          onToggleLocalAi: (enabled, source) => toggle("local", enabled, source),
          cloudBeamTrigger: aiBeam.cloudTrigger,
          localBeamTrigger: aiBeam.localTrigger,
          beamCancelToken: aiBeam.cancelToken,
          onCloudBeamComplete: aiBeam.handleCloudComplete,
          onLocalBeamComplete: aiBeam.handleLocalComplete,
        })
      : null,
  );
}

function renderHarness(showPanel = true): void {
  act(() => root?.render(createElement(Harness, { showPanel })));
}

async function clickToggle(testId: "ai-cloud-toggle" | "ai-local-toggle"): Promise<void> {
  const input = container!.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  if (!input) throw new Error(`missing toggle ${testId}`);
  await act(async () => {
    input.click();
    await Promise.resolve();
  });
}

function cardBeam(card: "cloud" | "local"): HTMLElement {
  const element = container!.querySelector<HTMLElement>(
    `[data-ai-engine-card="${card}"] [data-ai-beam-stub]`,
  );
  if (!element) throw new Error(`missing beam stub for ${card}`);
  return element;
}

beforeEach(async () => {
  beamStub.completions.clear();
  noop.mockClear();
  soundMock.play.mockClear();
  hapticMock.trigger.mockClear();
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.clearAllMocks();
});

describe("AI settings card beam lifecycle", () => {
  it("clears a 1 → 2 card trigger on complete so unmounting and remounting the panel does not replay it", async () => {
    renderHarness(true);
    await clickToggle("ai-local-toggle");
    await clickToggle("ai-cloud-toggle");

    const cloudBeam = cardBeam("cloud");
    const triggerId = cloudBeam.getAttribute("data-trigger-id") ?? "";
    expect(triggerId).not.toBe("");
    expect(cloudBeam.getAttribute("data-trigger-intensity")).toBe("subtle");
    const onComplete = beamStub.completions.get(triggerId);
    expect(onComplete).toBeDefined();

    act(() => onComplete?.(triggerId));
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");

    // 模拟切走标签卸载 AI 面板，再切回重挂：残留的旧 trigger 不得重新播放。
    renderHarness(false);
    renderHarness(true);
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
  });

  it("immediately clears the card trigger of a single disabled engine", async () => {
    renderHarness(true);
    await clickToggle("ai-local-toggle");
    await clickToggle("ai-cloud-toggle");
    expect(cardBeam("cloud").getAttribute("data-trigger-intensity")).toBe("subtle");

    await clickToggle("ai-cloud-toggle");
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");

    // 只开启云端后点亮本地（1 → 2），关闭本地时同样立即清空本地卡 trigger，云端卡保持原状。
    await clickToggle("ai-local-toggle");
    await clickToggle("ai-cloud-toggle");
    await clickToggle("ai-local-toggle");
    expect(cardBeam("local").getAttribute("data-trigger-intensity")).toBe("subtle");
    await clickToggle("ai-local-toggle");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
  });

  it("clears pending card triggers before leaving the AI tab and never replays after remounting", async () => {
    renderHarness(true);
    await clickToggle("ai-local-toggle");
    await clickToggle("ai-cloud-toggle");
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).not.toBe("");

    // SettingsDialog 在 onSelectTab / selectTabById 中调用 clearCardTriggers。
    act(() => latestBeam.clearCardTriggers());
    renderHarness(false);
    renderHarness(true);
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
  });

  it("does not replay glow, sound, or haptic after closing or leaving and returning to the AI tab", async () => {
    renderHarness(true);
    await clickToggle("ai-cloud-toggle");

    const firstSound = soundMock.play.mock.calls[0];
    expect(firstSound?.[0]).toBe("soft-thump");
    const firstActionId = (firstSound?.[1] as { actionId?: string } | undefined)?.actionId;
    expect(firstActionId).toMatch(/^ai-settings-beam-/);
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);
    expect(hapticMock.trigger).toHaveBeenCalledWith({
      actionId: firstActionId,
      trustedPointerClick: true,
    });
    expect(latestBeam.fullTrigger?.id).toBe(firstActionId);
    act(() => latestBeam.handleFullComplete(firstActionId!));
    expect(latestBeam.fullTrigger).toBeNull();

    // 1 → 2 仅卡片呼应，不重播声音或触感；关闭卡片立即清残留。
    await clickToggle("ai-local-toggle");
    expect(cardBeam("local").getAttribute("data-trigger-intensity")).toBe("subtle");
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);

    await clickToggle("ai-local-toggle");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
    await clickToggle("ai-local-toggle");
    expect(cardBeam("local").getAttribute("data-trigger-id")).not.toBe("");

    // 切走标签：SettingsDialog 的 handleSelectTab 会清空卡片 trigger，再切回重挂不得补播。
    act(() => latestBeam.clearCardTriggers());
    renderHarness(false);
    renderHarness(true);
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    expect(latestBeam.fullTrigger).toBeNull();
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);

    // 关掉全部引擎并关闭/重开设置页：无残留光晕，不补声、不补震。
    await clickToggle("ai-cloud-toggle");
    await clickToggle("ai-local-toggle");
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    act(() => latestBeam.clearCardTriggers());
    renderHarness(false);
    renderHarness(true);
    expect(cardBeam("local").getAttribute("data-trigger-id")).toBe("");
    expect(cardBeam("cloud").getAttribute("data-trigger-id")).toBe("");
    expect(latestBeam.fullTrigger).toBeNull();
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);
  });
});
