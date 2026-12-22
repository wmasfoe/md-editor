/**
 * @file operation-feedback.spec.ts
 * @description 真实宿主与真实 HTMLAudioElement（元素在 src/play 前静音）回归：
 * - Desktop 续写/修复实际落字 → Key soft / Snap in place；0→1 开启 AI → Soft thump；
 * - 云/本地两卡先聚焦开关再点击 label 文字的 blur 容忍、可信指针触感与负例；
 * - 真实设置关闭后静默、重新启用不补播；另用确定性在播中断覆盖真实 stop/clear 路径。
 * Chromium 全量 e2e 与 bounded WebKit e2e 均运行本文件；不传引擎专属启动参数，
 * 静音由构造媒体元素时即设置 muted/defaultMuted 保证（WebKit 与 Chromium 通用）。
 */
import { expect, test, type Page } from "@playwright/test";
import { loadDoc, openFullApp, readDoc, setCaret } from "./editor-e2e-helpers";

test.describe.configure({ mode: "serial" });

interface ProbeEvent {
  readonly type: string;
  readonly cue: string | null;
  readonly muted: boolean;
  readonly volume: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly error: number | null;
  readonly src: string;
  readonly playbackRate: number;
}

interface PauseSample {
  readonly src: string;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly currentTime: number;
  readonly muted: boolean;
  readonly volume: number;
  readonly playbackRate: number;
  readonly eventIndex: number;
}

interface ProbeState {
  created: number;
  initial: Array<{ muted: boolean; defaultMuted: boolean; hasSrc: boolean }>;
  events: ProbeEvent[];
  pauseSamples: PauseSample[];
  invokes: Array<{ cmd: string; args: unknown }>;
}

interface MediaInspect {
  readonly src: string;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly currentTime: number;
  readonly muted: boolean;
  readonly volume: number;
  readonly playbackRate: number;
  readonly readyState: number;
}

type TestWindow = Window & {
  __opFeedbackProbe?: ProbeState;
  __opFeedbackProbeSetNextPlaybackRate?: (rate: number | null) => void;
  __opFeedbackProbeInspectMedia?: () => MediaInspect | null;
  isTauri?: boolean;
  __TAURI_INTERNALS__?: unknown;
};

async function installProbes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(navigator, "platform", { get: () => "MacIntel", configurable: true });
    } catch {
      // keep platform when non-configurable
    }
    const probeState = { created: 0, initial: [], events: [], pauseSamples: [], invokes: [] };
    const w = window as TestWindow;
    w.__opFeedbackProbe = probeState;
    let lastAudio: HTMLAudioElement | null = null;
    let nextPlaybackRate: number | null = null;
    w.__opFeedbackProbeSetNextPlaybackRate = (rate) => {
      nextPlaybackRate = rate;
    };
    w.__opFeedbackProbeInspectMedia = () => {
      if (!lastAudio) return null;
      return {
        src: lastAudio.currentSrc || lastAudio.src || "",
        paused: lastAudio.paused,
        ended: lastAudio.ended,
        currentTime: lastAudio.currentTime,
        muted: lastAudio.muted,
        volume: lastAudio.volume,
        playbackRate: lastAudio.playbackRate,
        readyState: lastAudio.readyState,
      };
    };
    try {
      document.hasFocus = () => true;
    } catch {
      // ignore
    }
    const NativeAudio = window.Audio;
    window.Audio = new Proxy(NativeAudio, {
      construct(target, args) {
        const el = Reflect.construct(target, args, target) as HTMLAudioElement;
        lastAudio = el;
        probeState.created++;
        // Must be silent before app sets src or calls play().
        el.muted = true;
        el.defaultMuted = true;
        el.setAttribute("muted", "");
        probeState.initial.push({
          muted: el.muted,
          defaultMuted: el.defaultMuted,
          hasSrc: el.hasAttribute("src"),
        });
        const nativePlay = el.play;
        Object.defineProperty(el, "play", {
          configurable: true,
          value: () => {
            if (nextPlaybackRate !== null) {
              el.playbackRate = nextPlaybackRate;
              nextPlaybackRate = null;
            }
            return nativePlay.call(el);
          },
        });
        const nativePause = el.pause;
        Object.defineProperty(el, "pause", {
          configurable: true,
          value: () => {
            probeState.pauseSamples.push({
              src: el.currentSrc || el.src || "",
              paused: el.paused,
              ended: el.ended,
              currentTime: el.currentTime,
              muted: el.muted,
              volume: el.volume,
              playbackRate: el.playbackRate,
              eventIndex: probeState.events.length,
            });
            return nativePause.call(el);
          },
        });
        let lastCue: string | null = null;
        for (const type of [
          "loadstart",
          "loadedmetadata",
          "canplay",
          "play",
          "playing",
          "pause",
          "ended",
          "error",
          "emptied",
        ]) {
          el.addEventListener(type, () => {
            const src = el.currentSrc || el.src || "";
            const directCue = src.includes("key-soft")
              ? "key-soft"
              : src.includes("snap-in-place")
                ? "snap-in-place"
                : src.includes("soft-thump")
                  ? "soft-thump"
                  : null;
            if (directCue) lastCue = directCue;
            probeState.events.push({
              type,
              cue: directCue ?? lastCue,
              muted: el.muted,
              volume: el.volume,
              paused: el.paused,
              ended: el.ended,
              error: el.error ? el.error.code : null,
              src,
              playbackRate: el.playbackRate,
            });
          });
        }
        return el;
      },
    });
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "md-editor-settings",
      JSON.stringify({ operationSoundEnabled: true, activationHapticEnabled: true }),
    );
  });
}

async function probe(page: Page): Promise<ProbeState> {
  const state = await page.evaluate(() => (window as TestWindow).__opFeedbackProbe);
  if (!state) throw new Error("operation feedback probe missing");
  return state;
}

async function inspectMedia(page: Page): Promise<MediaInspect | null> {
  return page.evaluate(() => (window as TestWindow).__opFeedbackProbeInspectMedia?.() ?? null);
}

async function countEvents(
  page: Page,
  type: "play" | "playing" | "pause" | "ended" | "emptied",
  cue: string,
): Promise<number> {
  return (await probe(page)).events.filter((event) => event.type === type && event.cue === cue)
    .length;
}

async function waitForEnded(page: Page, cue: string, minCount: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (await probe(page)).events.filter((e) => e.type === "ended" && e.cue === cue).length,
      { timeout: 8_000 },
    )
    .toBeGreaterThanOrEqual(minCount);
}

async function installHapticProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as TestWindow;
    w.isTauri = true;
    w.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "settings" },
        currentWebview: { label: "settings" },
      },
      invoke: async (cmd: string, args: unknown) => {
        w.__opFeedbackProbe?.invokes.push({ cmd, args });
        if (cmd === "mcp_bridge_status") {
          return { running: false, endpoint: null, token: null, error: null };
        }
        if (cmd === "get_local_ai_runtime_status") {
          return {
            platform: "macos",
            status: "installed",
            installedVersion: "0.1.0",
            latestVersion: "0.1.0",
            hasUpdate: false,
            archiveSizeBytes: 0,
            downloadedBytes: 0,
            installedSizeBytes: 0,
            cliContractVersion: 1,
            errorCode: null,
            errorMessage: null,
          };
        }
        if (cmd === "get_all_local_ai_models_status") {
          return {};
        }
        return undefined;
      },
      transformCallback: () => 0,
      unregisterCallback: () => {},
      convertFileSrc: (path: string) => path,
    };
  });
}

async function clickLabelText(page: Page, label: ReturnType<Page["locator"]>): Promise<void> {
  const box = await label.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + Math.min(80, box!.width * 0.4), box!.y + 20);
}

test.describe("operation feedback host and real media", () => {
  test.setTimeout(60_000);

  test("maps real writes, focused label clicks on both cards, haptics, and natural-end sound toggle", async ({
    page,
  }) => {
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      if ((message.location().url ?? "").includes("cdn.jsdelivr.net")) return;
      browserErrors.push(message.text());
    });
    await installProbes(page);
    await openFullApp(page);

    // 1) Real completion write -> Key soft, real playback lifecycle.
    await loadDoc(page, "我门今天去公园");
    await setCaret(page, 7);
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.showSuggestion({
        items: [{ from: 7, to: 7, text: "散步。" }],
        activeIndex: 0,
      });
    });
    await expect(page.locator(".cm-md-ai-ghost-text")).toBeVisible();
    await page.keyboard.press("Tab");
    await waitForEnded(page, "key-soft", 1);
    expect(await readDoc(page)).toBe("我门今天去公园散步。");

    // 2) Real fix write -> Snap in place on the same singleton element.
    await loadDoc(page, "我门今天去公园");
    await setCaret(page, 0);
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.showSuggestion({
        items: [{ from: 0, to: 2, text: "我们", originalText: "我门", kind: "fix" }],
        activeIndex: 0,
      });
    });
    await expect(page.locator(".cm-md-ai-badge").first()).toBeVisible();
    await page.keyboard.press("Tab");
    await waitForEnded(page, "snap-in-place", 1);
    expect(await readDoc(page)).toBe("我们今天去公园");

    let state = await probe(page);
    expect(state.created).toBe(1);
    expect(state.initial).toHaveLength(1);
    expect(state.initial[0]).toEqual({ muted: true, defaultMuted: true, hasSrc: false });
    expect(state.events.filter((e) => e.error !== null)).toHaveLength(0);
    for (const event of state.events) {
      expect(event.muted).toBe(true);
      expect(event.volume).toBeCloseTo(0.6, 5);
    }
    const keySoftEnded = state.events.find((e) => e.type === "ended" && e.cue === "key-soft");
    const snapEnded = state.events.find((e) => e.type === "ended" && e.cue === "snap-in-place");
    expect(keySoftEnded?.src).toContain("key-soft");
    expect(snapEnded?.src).toContain("snap-in-place");

    // 3) Open embedded settings, then enable simulated Tauri haptic probe before the lazy panel mounts.
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await installHapticProbe(page);
    await expect(page.getByTestId("editor-operation-sound-switch")).toBeVisible();
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(page.getByTestId("ai-cloud-toggle")).toBeVisible();
    const cloudToggle = page.getByTestId("ai-cloud-toggle");
    const cloudLabel = page.locator('[data-ai-engine-card="cloud"] label').first();
    const hapticCount = async () =>
      (await probe(page)).invokes.filter((entry) => entry.cmd === "trigger_ai_activation_haptic")
        .length;

    // Focused switch blur between pointerdown and label click must still trigger exactly once.
    await cloudToggle.focus();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "ai-cloud-toggle",
    );
    await clickLabelText(page, cloudLabel);
    await expect(cloudToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 1);
    expect(await hapticCount()).toBe(1);

    // Click text again turns off: no sound/haptic replay.
    await clickLabelText(page, cloudLabel);
    await expect(cloudToggle).not.toBeChecked();
    await page.waitForTimeout(150);
    expect(await hapticCount()).toBe(1);
    expect(await countEvents(page, "play", "soft-thump")).toBe(1);

    // Click the switch itself: trusted pointer toggles 0→1 and triggers once.
    await cloudToggle.click();
    await expect(cloudToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 2);
    expect(await hapticCount()).toBe(2);
    await cloudToggle.click(); // off, silent
    await expect(cloudToggle).not.toBeChecked();

    // Keyboard Space from both off: sound plays, haptic must not.
    await cloudToggle.focus();
    await page.keyboard.press("Space");
    await expect(cloudToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 3);
    expect(await hapticCount()).toBe(2);
    await page.keyboard.press("Space");
    await expect(cloudToggle).not.toBeChecked();
    await page.waitForTimeout(100);

    // Script click: sound plays, haptic must not.
    await page.evaluate(() => {
      (document.querySelector('[data-testid="ai-cloud-toggle"]') as HTMLInputElement).click();
    });
    await expect(cloudToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 4);
    expect(await hapticCount()).toBe(2);
    await page.evaluate(() => {
      (document.querySelector('[data-testid="ai-cloud-toggle"]') as HTMLInputElement).click();
    });
    await expect(cloudToggle).not.toBeChecked();
    await page.waitForTimeout(100);

    // Local card: focused switch + label click also triggers sound/haptic exactly once.
    const localToggle = page.getByTestId("ai-local-toggle");
    const localLabel = page.locator('[data-ai-engine-card="local"] label').first();
    await localToggle.focus();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "ai-local-toggle",
    );
    await clickLabelText(page, localLabel);
    await expect(localToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 5);
    expect(await hapticCount()).toBe(3);
    await clickLabelText(page, localLabel);
    await expect(localToggle).not.toBeChecked();
    await page.waitForTimeout(150);
    expect(await hapticCount()).toBe(3);
    expect(await countEvents(page, "play", "soft-thump")).toBe(5);
    expect(
      (await probe(page)).invokes.some((entry) => entry.cmd === "download_local_ai_runtime"),
    ).toBe(false);

    // Cancel cloud pointer gesture by dragging off label; subsequent keyboard must not reuse it.
    const box = await cloudLabel.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + Math.min(80, box!.width * 0.4), box!.y + 20);
    await page.mouse.down();
    await page.mouse.move(2, 2);
    await page.mouse.up();
    expect(await cloudToggle.isChecked()).toBe(false);
    await cloudToggle.focus();
    await page.keyboard.press("Space");
    await expect(cloudToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 6);
    expect(await hapticCount()).toBe(3);

    // 4) Natural-end / slow tab-switch path: cue finishes before we disable sound.
    await page.getByRole("tab", { name: "编辑器", exact: true }).click();
    const soundSwitch = page.getByTestId("editor-operation-sound-switch");
    await expect(soundSwitch).toBeVisible();
    await expect(soundSwitch).toBeChecked();
    state = await probe(page);
    const baseline = {
      play: state.events.filter((e) => e.type === "play" && e.cue === "soft-thump").length,
      playing: state.events.filter((e) => e.type === "playing" && e.cue === "soft-thump").length,
      ended: state.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length,
    };
    expect(baseline.ended).toBe(6);
    await soundSwitch.click();
    await expect(soundSwitch).not.toBeChecked();
    await page.waitForTimeout(200);
    state = await probe(page);
    expect(state.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length).toBe(
      baseline.ended,
    );
    expect(state.events.filter((e) => e.type === "error")).toHaveLength(0);
    await page.waitForTimeout(1_500);
    state = await probe(page);
    expect({
      play: state.events.filter((e) => e.type === "play" && e.cue === "soft-thump").length,
      playing: state.events.filter((e) => e.type === "playing" && e.cue === "soft-thump").length,
      ended: state.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length,
    }).toEqual(baseline);
    await soundSwitch.click(); // re-enable: no queued replay
    await expect(soundSwitch).toBeChecked();
    await page.waitForTimeout(350);
    state = await probe(page);
    expect({
      play: state.events.filter((e) => e.type === "play" && e.cue === "soft-thump").length,
      playing: state.events.filter((e) => e.type === "playing" && e.cue === "soft-thump").length,
      ended: state.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length,
    }).toEqual(baseline);
    expect(state.created).toBe(1);

    // Final invariants: one singleton element, every event muted at 0.6 gain.
    for (const event of state.events) {
      expect(event.muted).toBe(true);
      expect(event.volume).toBeCloseTo(0.6, 5);
      expect(event.error).toBeNull();
    }
    expect(browserErrors).toEqual([]);
  });

  test("deterministically interrupts active playback on real disable and does not replay on re-enable", async ({
    page,
  }) => {
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      if ((message.location().url ?? "").includes("cdn.jsdelivr.net")) return;
      browserErrors.push(message.text());
    });
    await installProbes(page);
    await openFullApp(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await expect(page.getByTestId("editor-operation-sound-switch")).toBeVisible();
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(page.getByTestId("ai-cloud-toggle")).toBeVisible();
    const cloudToggle = page.getByTestId("ai-cloud-toggle");

    // Slow only this one real playback so switching to the Editor tab stays mid-playback.
    await page.evaluate(() => (window as TestWindow).__opFeedbackProbeSetNextPlaybackRate?.(0.25));
    const before = await probe(page);
    const roundStartIndex = before.events.length;
    const baseEnded = before.events.filter(
      (e) => e.type === "ended" && e.cue === "soft-thump",
    ).length;
    const basePlay = before.events.filter(
      (e) => e.type === "play" && e.cue === "soft-thump",
    ).length;
    const basePlaying = before.events.filter(
      (e) => e.type === "playing" && e.cue === "soft-thump",
    ).length;

    await cloudToggle.click();
    await expect(cloudToggle).toBeChecked();
    await expect
      .poll(() => countEvents(page, "playing", "soft-thump"), { timeout: 5_000 })
      .toBe(basePlaying + 1);

    await page.getByRole("tab", { name: "编辑器", exact: true }).click();
    const soundSwitch = page.getByTestId("editor-operation-sound-switch");
    await expect(soundSwitch).toBeVisible();
    await expect(soundSwitch).toBeChecked();

    // Verify actual media is still playing at the moment just before real UI close.
    const mediaBeforeClose = await inspectMedia(page);
    expect(mediaBeforeClose).not.toBeNull();
    expect(mediaBeforeClose!.src).toContain("soft-thump");
    expect(mediaBeforeClose!.paused).toBe(false);
    expect(mediaBeforeClose!.ended).toBe(false);
    expect(mediaBeforeClose!.currentTime).toBeGreaterThan(0);
    expect(mediaBeforeClose!.muted).toBe(true);
    expect(mediaBeforeClose!.volume).toBeCloseTo(0.6, 5);
    expect(mediaBeforeClose!.playbackRate).toBeCloseTo(0.25, 5);
    const beforeClose = await probe(page);
    const closeStartIndex = beforeClose.events.length;
    const pauseSamplesBefore = beforeClose.pauseSamples.length;

    await soundSwitch.click();
    await expect(soundSwitch).not.toBeChecked();
    await expect
      .poll(async () => {
        const types = (await probe(page)).events
          .slice(closeStartIndex)
          .filter((event) => event.cue === "soft-thump")
          .map((event) => event.type);
        return types.includes("emptied");
      })
      .toBe(true);

    const afterDisable = await probe(page);
    const closeEvents = afterDisable.events.slice(closeStartIndex);
    const closeTypes = (type: string) =>
      closeEvents.filter((event) => event.type === type && event.cue === "soft-thump").length;
    expect(closeTypes("pause") + closeTypes("emptied")).toBeGreaterThanOrEqual(1);
    expect(closeTypes("emptied")).toBeGreaterThanOrEqual(1);
    expect(closeTypes("ended")).toBe(0);
    expect(closeTypes("play")).toBe(0);
    expect(closeTypes("playing")).toBe(0);
    expect(closeTypes("error")).toBe(0);

    const newPauseSamples = afterDisable.pauseSamples.slice(pauseSamplesBefore);
    const activePauseSample = newPauseSamples.find(
      (sample) => sample.src.includes("soft-thump") && !sample.paused && !sample.ended,
    );
    expect(newPauseSamples.length).toBeGreaterThan(0);
    expect(activePauseSample).toBeDefined();
    expect(activePauseSample!.currentTime).toBeGreaterThan(0);
    expect(activePauseSample!.muted).toBe(true);
    expect(activePauseSample!.volume).toBeCloseTo(0.6, 5);

    const roundEvents = afterDisable.events.slice(roundStartIndex);
    const roundTypes = (type: string) =>
      roundEvents.filter((event) => event.type === type && event.cue === "soft-thump").length;
    expect(roundTypes("play")).toBe(1);
    expect(roundTypes("playing")).toBe(1);
    expect(roundTypes("ended")).toBe(0);
    expect(roundTypes("error")).toBe(0);
    expect(
      afterDisable.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length,
    ).toBe(baseEnded);
    const mediaAfterClose = await inspectMedia(page);
    expect(mediaAfterClose?.paused).toBe(true);
    expect(mediaAfterClose?.ended).toBe(false);

    // Re-enable: no queued play/playing/ended from the interrupted round.
    const afterDisableIndex = afterDisable.events.length;
    await soundSwitch.click();
    await expect(soundSwitch).toBeChecked();
    await page.waitForTimeout(350);
    const afterEnable = await probe(page);
    const extra = afterEnable.events.slice(afterDisableIndex);
    expect(
      extra.filter(
        (event) =>
          event.cue === "soft-thump" &&
          (event.type === "play" || event.type === "playing" || event.type === "ended"),
      ),
    ).toHaveLength(0);
    expect({
      play: afterEnable.events.filter((e) => e.type === "play" && e.cue === "soft-thump").length,
      playing: afterEnable.events.filter((e) => e.type === "playing" && e.cue === "soft-thump")
        .length,
      ended: afterEnable.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length,
    }).toEqual({ play: basePlay + 1, playing: basePlaying + 1, ended: baseEnded });
    expect(afterEnable.created).toBe(1);
    for (const event of afterEnable.events) {
      expect(event.muted).toBe(true);
      expect(event.volume).toBeCloseTo(0.6, 5);
      expect(event.error).toBeNull();
    }
    expect(browserErrors).toEqual([]);
  });
});
