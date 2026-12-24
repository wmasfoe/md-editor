/**
 * @file operation-feedback.spec.ts
 * @description 真实宿主与真实 HTMLAudioElement（元素在 src/play 前静音）回归：
 * - Desktop 续写/修复实际落字 → Key soft / Snap in place；0→1 开启 AI → Soft thump；
 * - 云/本地两卡先聚焦开关再点击 label 文字的 blur 容忍、可信指针触感与负例；
 * - 真实设置关闭后静默、重新启用不补播；正常速率下在 playing 时点击真实开关覆盖中断/清源，
 *   并按轮记录 play Promise、媒体事件与状态用于失败诊断。
 * Chromium 全量 e2e 与 bounded WebKit e2e 均运行本文件；不传引擎专属启动参数，
 * 静音由构造媒体元素时即设置 muted/defaultMuted 保证（WebKit 与 Chromium 通用）。
 */
import { expect, test, type Page } from "@playwright/test";
import { loadDoc, openFullApp, readDoc, setCaret } from "./editor-e2e-helpers";
import {
  countClassifiedEvents,
  createPlayingPauseBoundary,
  isEffectivePlayingEvent,
  type PlayingPauseBoundary,
} from "./operation-feedback-media";

test.describe.configure({ mode: "serial" });

interface MediaSnapshot {
  readonly src: string;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly currentTime: number;
  readonly muted: boolean;
  readonly volume: number;
  readonly playbackRate: number;
  readonly readyState: number;
  readonly error: number | null;
}

interface ProbeEvent {
  readonly type: string;
  readonly cue: string | null;
  readonly muted: boolean;
  readonly volume: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly error: number | null;
  readonly src: string;
  readonly srcAttribute: string | null;
  readonly playbackRate: number;
  readonly currentTime: number;
  readonly readyState: number;
  readonly roundId: number | null;
  readonly at: number;
}

interface PauseSample {
  readonly src: string;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly currentTime: number;
  readonly muted: boolean;
  readonly volume: number;
  readonly playbackRate: number;
  readonly readyState: number;
  readonly error: number | null;
  readonly eventIndex: number;
  readonly roundId: number | null;
  readonly at: number;
}

interface PlayPromiseOutcome {
  readonly state: "pending" | "fulfilled" | "rejected" | "sync-throw" | "non-promise";
  readonly error: string | null;
}

interface PlayRoundDiagnostic {
  readonly id: number;
  readonly cue: string | null;
  readonly startedAt: number;
  readonly src: string;
  readonly playbackRate: number;
  readonly userActivation: { readonly isActive: boolean; readonly hasBeenActive: boolean } | null;
  readonly initial: MediaSnapshot;
  playPromise: PlayPromiseOutcome;
  readonly events: ProbeEvent[];
  settledAt: number | null;
  final: MediaSnapshot | null;
}

interface StopOnPlayingTrigger {
  readonly cue: string;
  readonly clickedAt: number;
  readonly triggeringPlayingEventIndex: number;
  readonly eventIndex: number;
  readonly checkedBefore: boolean;
  readonly sourceToggleChecked: boolean | null;
  readonly wasPlaying: boolean;
  readonly beforeClose: MediaSnapshot;
}

interface ProbeState {
  created: number;
  initial: Array<{ muted: boolean; defaultMuted: boolean; hasSrc: boolean }>;
  events: ProbeEvent[];
  pauseSamples: PauseSample[];
  invokes: Array<{ cmd: string; args: unknown }>;
  rounds: PlayRoundDiagnostic[];
  stopOnPlayingTrigger: StopOnPlayingTrigger | null;
  stopOnPlayingError: string | null;
}

interface MediaInspect {
  readonly src: string;
  readonly srcAttribute: string | null;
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
  __opFeedbackProbeInspectMedia?: () => MediaInspect | null;
  __opFeedbackProbeStopOnNextPlaying?: (cue: string) => void;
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
    const probeState: ProbeState = {
      created: 0,
      initial: [],
      events: [],
      pauseSamples: [],
      invokes: [],
      rounds: [],
      stopOnPlayingTrigger: null,
      stopOnPlayingError: null,
    };
    const w = window as TestWindow;
    w.__opFeedbackProbe = probeState;
    let lastAudio: HTMLAudioElement | null = null;
    let currentRound: PlayRoundDiagnostic | null = null;
    let stopOnPlayingCue: string | null = null;
    w.__opFeedbackProbeStopOnNextPlaying = (cue) => {
      stopOnPlayingCue = cue;
    };
    // addInitScript only serializes this callback's own source; these helpers
    // must stay inline or they would be undefined in the page realm.
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const snapshotMedia = (el: HTMLAudioElement): MediaSnapshot => ({
      src: el.currentSrc || el.src || "",
      paused: el.paused,
      ended: el.ended,
      currentTime: el.currentTime,
      muted: el.muted,
      volume: el.volume,
      playbackRate: el.playbackRate,
      readyState: el.readyState,
      error: el.error ? el.error.code : null,
    });
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const describeError = (error: unknown): string => {
      if (error instanceof Error) return `${error.name}: ${error.message}`;
      if (typeof error === "object" && error !== null) {
        const name = (error as { readonly name?: unknown }).name;
        const message = (error as { readonly message?: unknown }).message;
        if (typeof name === "string" || typeof message === "string") {
          return `${typeof name === "string" ? name : "Error"}: ${
            typeof message === "string" ? message : ""
          }`;
        }
      }
      return String(error);
    };
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const cueFromSrc = (src: string): string | null =>
      src.includes("key-soft")
        ? "key-soft"
        : src.includes("snap-in-place")
          ? "snap-in-place"
          : src.includes("soft-thump")
            ? "soft-thump"
            : null;
    w.__opFeedbackProbeInspectMedia = () => {
      if (!lastAudio) return null;
      return {
        src: lastAudio.currentSrc || lastAudio.src || "",
        srcAttribute: lastAudio.getAttribute("src"),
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
            const activation = (
              navigator as Navigator & {
                readonly userActivation?: {
                  readonly isActive: boolean;
                  readonly hasBeenActive: boolean;
                };
              }
            ).userActivation;
            // `currentSrc` still points at the previous cue until the new source's
            // media load starts; classify the round by the requested src first.
            const requestedSrc = el.src || el.currentSrc || "";
            const initial = snapshotMedia(el);
            const round: PlayRoundDiagnostic = {
              id: probeState.rounds.length + 1,
              cue: cueFromSrc(requestedSrc),
              startedAt: performance.now(),
              src: requestedSrc,
              playbackRate: initial.playbackRate,
              userActivation: activation
                ? { isActive: activation.isActive, hasBeenActive: activation.hasBeenActive }
                : null,
              initial,
              playPromise: { state: "pending", error: null },
              events: [],
              settledAt: null,
              final: null,
            };
            probeState.rounds.push(round);
            currentRound = round;
            let result: Promise<void> | undefined;
            try {
              result = nativePlay.call(el);
            } catch (error) {
              round.playPromise = { state: "sync-throw", error: describeError(error) };
              throw error;
            }
            if (result && typeof result.then === "function") {
              void Promise.resolve(result).then(
                () => {
                  if (round.playPromise.state === "pending") {
                    round.playPromise = { state: "fulfilled", error: null };
                    round.settledAt = performance.now();
                  }
                },
                (error: unknown) => {
                  if (round.playPromise.state === "pending") {
                    round.playPromise = { state: "rejected", error: describeError(error) };
                    round.settledAt = performance.now();
                  }
                },
              );
            } else {
              round.playPromise = { state: "non-promise", error: null };
              round.settledAt = performance.now();
            }
            return result;
          },
        });
        const nativePause = el.pause;
        Object.defineProperty(el, "pause", {
          configurable: true,
          value: () => {
            const snap = snapshotMedia(el);
            probeState.pauseSamples.push({
              src: snap.src,
              paused: snap.paused,
              ended: snap.ended,
              currentTime: snap.currentTime,
              muted: snap.muted,
              volume: snap.volume,
              playbackRate: snap.playbackRate,
              readyState: snap.readyState,
              error: snap.error,
              eventIndex: probeState.events.length,
              roundId: currentRound?.id ?? null,
              at: performance.now(),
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
            const eventIndex = probeState.events.length;
            const snap = snapshotMedia(el);
            const requestedSrc = el.src || el.currentSrc || "";
            const directCue = cueFromSrc(requestedSrc);
            if (directCue) lastCue = directCue;
            const event: ProbeEvent = {
              type,
              cue: directCue ?? lastCue,
              muted: snap.muted,
              volume: snap.volume,
              paused: snap.paused,
              ended: snap.ended,
              error: snap.error,
              src: requestedSrc || snap.src,
              srcAttribute: el.getAttribute("src"),
              playbackRate: snap.playbackRate,
              currentTime: snap.currentTime,
              readyState: snap.readyState,
              roundId: currentRound?.id ?? null,
              at: performance.now(),
            };
            probeState.events.push(event);
            if (currentRound && event.roundId === currentRound.id) {
              currentRound.events.push(event);
              currentRound.final = snap;
            }
            if (type === "playing" && stopOnPlayingCue !== null && event.cue === stopOnPlayingCue) {
              const cue = stopOnPlayingCue;
              stopOnPlayingCue = null;
              // Deterministic normal-rate interruption: as soon as WebKit/Chromium emits
              // `playing`, switch to the real Editor settings tab and click the mounted
              // sound switch. No tab-switch race, playbackRate change, or engine API call.
              queueMicrotask(() => {
                try {
                  const sourceToggle = document.querySelector<HTMLInputElement>(
                    '[data-testid="ai-cloud-toggle"]',
                  );
                  const sourceToggleChecked = sourceToggle ? sourceToggle.checked : null;
                  const editorTab = Array.from(
                    document.querySelectorAll<HTMLElement>('[role="tab"]'),
                  ).find((tab) => tab.textContent?.trim() === "编辑器");
                  if (!editorTab) {
                    probeState.stopOnPlayingError = "editor settings tab not found";
                    return;
                  }
                  editorTab.click();
                  const clickRealSwitch = (): boolean => {
                    const sw = document.querySelector<HTMLInputElement>(
                      '[data-testid="editor-operation-sound-switch"]',
                    );
                    if (!sw) return false;
                    const beforeClose = snapshotMedia(el);
                    probeState.stopOnPlayingTrigger = {
                      cue,
                      clickedAt: performance.now(),
                      triggeringPlayingEventIndex: eventIndex,
                      eventIndex: probeState.events.length,
                      checkedBefore: sw.checked,
                      sourceToggleChecked,
                      wasPlaying: !beforeClose.paused && !beforeClose.ended,
                      beforeClose,
                    };
                    sw.click();
                    return true;
                  };
                  if (clickRealSwitch()) return;
                  if (!document.body) {
                    probeState.stopOnPlayingError = "document.body missing after tab switch";
                    return;
                  }
                  const observer = new MutationObserver(() => {
                    if (clickRealSwitch()) observer.disconnect();
                  });
                  observer.observe(document.body, { childList: true, subtree: true });
                } catch (error) {
                  probeState.stopOnPlayingError = describeError(error);
                }
              });
            }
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

function countSoftThumpEvents(
  events: ProbeEvent[],
  type: string,
  boundary: PlayingPauseBoundary,
): number {
  return countClassifiedEvents(events, type, "soft-thump", boundary);
}

function formatRoundDiagnostics(round: PlayRoundDiagnostic): Record<string, unknown> {
  return {
    id: round.id,
    cue: round.cue,
    src: round.src,
    playbackRate: round.playbackRate,
    userActivation: round.userActivation,
    playPromise: round.playPromise,
    settledAt: round.settledAt,
    initial: round.initial,
    final: round.final,
    events: round.events.map((event) => ({
      type: event.type,
      at: event.at,
      paused: event.paused,
      ended: event.ended,
      currentTime: event.currentTime,
      readyState: event.readyState,
      muted: event.muted,
      volume: event.volume,
      playbackRate: event.playbackRate,
      error: event.error,
      srcAttribute: event.srcAttribute,
    })),
  };
}

function formatProbeDiagnostics(state: ProbeState): string {
  return JSON.stringify(
    {
      created: state.created,
      rounds: state.rounds.map(formatRoundDiagnostics),
      pauseSamples: state.pauseSamples,
      stopOnPlayingTrigger: state.stopOnPlayingTrigger,
      stopOnPlayingError: state.stopOnPlayingError,
      recentEvents: state.events.slice(-16),
    },
    null,
    2,
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function waitForEnded(page: Page, cue: string, minCount: number): Promise<void> {
  try {
    await expect
      .poll(
        async () =>
          (await probe(page)).events.filter((e) => e.type === "ended" && e.cue === cue).length,
        { timeout: 8_000 },
      )
      .toBeGreaterThanOrEqual(minCount);
  } catch (error) {
    const state = await probe(page);
    const actual = state.events.filter((e) => e.type === "ended" && e.cue === cue).length;
    throw new Error(
      `waitForEnded(${cue}, >=${minCount}) timed out with ${actual} ended event(s): ${messageOf(
        error,
      )}\n${formatProbeDiagnostics(state)}`,
      { cause: error },
    );
  }
}

async function waitForPlayingStop(page: Page): Promise<ProbeState> {
  try {
    await expect
      .poll(
        async () => {
          const current = await probe(page);
          const trigger = current.stopOnPlayingTrigger;
          if (!trigger) return false;
          return current.events
            .slice(trigger.eventIndex)
            .some((event) => event.type === "emptied" && event.cue === "soft-thump");
        },
        { timeout: 8_000 },
      )
      .toBe(true);
  } catch (error) {
    const state = await probe(page);
    throw new Error(
      `waitForPlayingStop timed out: ${messageOf(error)}\n${formatProbeDiagnostics(state)}`,
      { cause: error },
    );
  }
  return probe(page);
}

function expectNaturalRound(round: PlayRoundDiagnostic): void {
  const context = JSON.stringify(formatRoundDiagnostics(round), null, 2);
  expect(round.playPromise.state, context).toBe("fulfilled");
  expect(
    round.events.some((event) => event.type === "playing"),
    context,
  ).toBe(true);
  expect(
    round.events.some((event) => event.type === "ended"),
    context,
  ).toBe(true);
  expect(
    round.events.filter((event) => event.type === "error"),
    context,
  ).toEqual([]);
  for (const event of round.events) {
    expect(event.muted, context).toBe(true);
    expect(event.volume, context).toBeCloseTo(0.6, 5);
  }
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

    // Script click: sound plays, haptic must not; keep the fourth replay's per-round
    // play Promise result and playing/ended/error snapshots for failure diagnostics.
    const scriptRoundId = (await probe(page)).rounds.length + 1;
    await page.evaluate(() => {
      (document.querySelector('[data-testid="ai-cloud-toggle"]') as HTMLInputElement).click();
    });
    try {
      await expect(cloudToggle).toBeChecked();
    } catch (error) {
      const diagnosticState = await probe(page);
      throw new Error(
        `script click failed to enable cloud AI: ${messageOf(
          error,
        )}\n${formatProbeDiagnostics(diagnosticState)}`,
        { cause: error },
      );
    }
    await waitForEnded(page, "soft-thump", 4);
    state = await probe(page);
    const scriptRound = state.rounds.find((round) => round.id === scriptRoundId);
    expect(scriptRound, formatProbeDiagnostics(state)).toBeDefined();
    expect(scriptRound!.cue).toBe("soft-thump");
    expect(scriptRound!.playPromise.state, formatProbeDiagnostics(state)).toBe("fulfilled");
    expect(scriptRound!.events.some((event) => event.type === "playing")).toBe(true);
    expect(scriptRound!.events.some((event) => event.type === "ended")).toBe(true);
    expect(scriptRound!.events.some((event) => event.type === "error")).toBe(false);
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

    // 4) Natural-end path: cue finishes before we disable sound.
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

    // Every natural round resolved play(), emitted playing + ended, and stayed muted at 0.6.
    expect(
      state.rounds.map((round) => round.cue),
      formatProbeDiagnostics(state),
    ).toEqual([
      "key-soft",
      "snap-in-place",
      "soft-thump",
      "soft-thump",
      "soft-thump",
      "soft-thump",
      "soft-thump",
      "soft-thump",
    ]);
    for (const round of state.rounds) expectNaturalRound(round);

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
    const soundSwitch = page.getByTestId("editor-operation-sound-switch");
    await expect(soundSwitch).toBeVisible();
    await expect(soundSwitch).toBeChecked();
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(page.getByTestId("ai-cloud-toggle")).toBeVisible();
    const cloudToggle = page.getByTestId("ai-cloud-toggle");

    const before = await probe(page);
    expect(before.rounds).toHaveLength(0);
    const roundStartIndex = before.events.length;
    const pauseSamplesBefore = before.pauseSamples.length;
    const baseEnded = before.events.filter(
      (e) => e.type === "ended" && e.cue === "soft-thump",
    ).length;
    const basePlay = before.events.filter(
      (e) => e.type === "play" && e.cue === "soft-thump",
    ).length;
    const basePlaying = before.events.filter(
      (e) => e.type === "playing" && e.cue === "soft-thump",
    ).length;

    // Normal playback rate throughout: at `playing`, the in-page probe clicks the real
    // Editor settings tab and the real mounted sound switch (not a player API call).
    await page.evaluate(() =>
      (window as TestWindow).__opFeedbackProbeStopOnNextPlaying?.("soft-thump"),
    );
    await cloudToggle.click();

    const afterDisable = await waitForPlayingStop(page);
    await expect(soundSwitch).toBeVisible();
    await expect(soundSwitch).not.toBeChecked();
    const trigger = afterDisable.stopOnPlayingTrigger;
    expect(trigger, formatProbeDiagnostics(afterDisable)).not.toBeNull();
    expect(afterDisable.stopOnPlayingError, formatProbeDiagnostics(afterDisable)).toBeNull();
    expect(trigger!.cue).toBe("soft-thump");
    expect(trigger!.sourceToggleChecked).toBe(true);
    expect(trigger!.checkedBefore).toBe(true);
    expect(trigger!.wasPlaying).toBe(true);
    // Record the triggering `playing` first, then take the close baseline after it.
    expect(trigger!.triggeringPlayingEventIndex).toBeLessThan(trigger!.eventIndex);
    const triggeringPlaying = afterDisable.events[trigger!.triggeringPlayingEventIndex];
    expect(triggeringPlaying, formatProbeDiagnostics(afterDisable)).toBeDefined();
    expect(triggeringPlaying!.type).toBe("playing");
    expect(triggeringPlaying!.cue).toBe("soft-thump");
    expect(triggeringPlaying!.paused).toBe(false);
    expect(triggeringPlaying!.ended).toBe(false);
    expect(triggeringPlaying!.readyState).toBeGreaterThanOrEqual(2);
    expect(triggeringPlaying!.at).toBeLessThanOrEqual(trigger!.clickedAt);
    expect(trigger!.beforeClose.src).toContain("soft-thump");
    expect(trigger!.beforeClose.paused).toBe(false);
    expect(trigger!.beforeClose.ended).toBe(false);
    expect(trigger!.beforeClose.currentTime).toBeGreaterThanOrEqual(0);
    expect(trigger!.beforeClose.readyState).toBeGreaterThanOrEqual(2);
    expect(trigger!.beforeClose.muted).toBe(true);
    expect(trigger!.beforeClose.volume).toBeCloseTo(0.6, 5);
    expect(trigger!.beforeClose.playbackRate).toBeCloseTo(1, 5);

    const closeEvents = afterDisable.events.slice(trigger!.eventIndex);
    const interruptedRound = afterDisable.rounds[0];
    expect(afterDisable.rounds, formatProbeDiagnostics(afterDisable)).toHaveLength(1);
    expect(interruptedRound, formatProbeDiagnostics(afterDisable)).toBeDefined();
    expect(interruptedRound!.cue).toBe("soft-thump");

    const newPauseSamples = afterDisable.pauseSamples.slice(pauseSamplesBefore);
    const activePauseSample = newPauseSamples.find(
      (sample) => sample.src.includes("soft-thump") && !sample.paused && !sample.ended,
    );
    expect(newPauseSamples.length).toBeGreaterThan(0);
    expect(activePauseSample, formatProbeDiagnostics(afterDisable)).toBeDefined();
    expect(activePauseSample!.roundId).toBe(interruptedRound!.id);
    expect(activePauseSample!.currentTime).toBeGreaterThanOrEqual(0);
    expect(activePauseSample!.readyState).toBeGreaterThanOrEqual(2);
    expect(activePauseSample!.muted).toBe(true);
    expect(activePauseSample!.volume).toBeCloseTo(0.6, 5);
    expect(activePauseSample!.playbackRate).toBeCloseTo(1, 5);

    // A WebKit `playing` queued by the first play() can be delivered after the native
    // pause(). Both close/round counts use the same classifier and real pause boundary:
    // only a same-round event arriving at/after pause with paused=true, readyState=0,
    // currentTime=0, cleared `src` attribute and no newer `play` is stale. Any other
    // playing event is treated as effective resumption and fails the strict counts.
    const playingBoundary = createPlayingPauseBoundary(
      afterDisable.events,
      "soft-thump",
      interruptedRound!.id,
      activePauseSample!.at,
    );
    const closeTypes = (type: string) => countSoftThumpEvents(closeEvents, type, playingBoundary);
    // WebKit can abort the queued pause event when removeAttribute/load follows
    // immediately; the native pause sample below still proves pause() happened while playing.
    expect(closeTypes("pause") + closeTypes("emptied")).toBeGreaterThanOrEqual(1);
    expect(closeTypes("emptied")).toBeGreaterThanOrEqual(1);
    expect(closeTypes("ended")).toBe(0);
    expect(closeTypes("play")).toBe(0);
    expect(closeTypes("error")).toBe(0);
    expect(closeTypes("playing")).toBe(0);
    const closePlayingEvents = closeEvents.filter(
      (event) => event.type === "playing" && event.cue === "soft-thump",
    );
    const effectiveClosePlayingEvents = closePlayingEvents.filter((event) =>
      isEffectivePlayingEvent(event, playingBoundary),
    );
    expect(effectiveClosePlayingEvents, formatProbeDiagnostics(afterDisable)).toHaveLength(0);

    const roundEvents = afterDisable.events.slice(roundStartIndex);
    const roundTypes = (type: string) => countSoftThumpEvents(roundEvents, type, playingBoundary);
    expect(roundTypes("play")).toBe(1);
    expect(roundTypes("playing"), formatProbeDiagnostics(afterDisable)).toBe(1);
    expect(roundTypes("ended")).toBe(0);
    expect(roundTypes("error")).toBe(0);
    expect(
      afterDisable.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length,
    ).toBe(baseEnded);
    expect(interruptedRound!.playPromise.state).toBe("fulfilled");
    expect(interruptedRound!.events.some((event) => event.type === "playing")).toBe(true);
    expect(interruptedRound!.events.some((event) => event.type === "emptied")).toBe(true);
    expect(interruptedRound!.events.some((event) => event.type === "ended")).toBe(false);
    expect(interruptedRound!.events.some((event) => event.type === "error")).toBe(false);
    const mediaAfterClose = await inspectMedia(page);
    expect(mediaAfterClose?.paused).toBe(true);
    expect(mediaAfterClose?.ended).toBe(false);
    // WebKit may keep the last currentSrc string until the next resource selection;
    // the actual `src` attribute is the source that must be cleared.
    expect(mediaAfterClose?.srcAttribute).toBeNull();
    expect(mediaAfterClose?.muted).toBe(true);
    expect(mediaAfterClose?.volume).toBeCloseTo(0.6, 5);
    expect(mediaAfterClose?.playbackRate).toBeCloseTo(1, 5);

    // Re-enable: no queued play/playing/ended from the interrupted round.
    const afterDisableIndex = afterDisable.events.length;
    await soundSwitch.click();
    await expect(soundSwitch).toBeChecked();
    await page.waitForTimeout(350);
    const afterEnable = await probe(page);
    const extra = afterEnable.events.slice(afterDisableIndex);
    const afterEnableBoundary = createPlayingPauseBoundary(
      afterEnable.events,
      "soft-thump",
      interruptedRound!.id,
      activePauseSample!.at,
    );
    expect(countSoftThumpEvents(extra, "play", afterEnableBoundary)).toBe(0);
    expect(
      countSoftThumpEvents(extra, "playing", afterEnableBoundary),
      formatProbeDiagnostics(afterEnable),
    ).toBe(0);
    expect(countSoftThumpEvents(extra, "ended", afterEnableBoundary)).toBe(0);
    expect({
      play: countSoftThumpEvents(afterEnable.events, "play", afterEnableBoundary),
      playing: countSoftThumpEvents(afterEnable.events, "playing", afterEnableBoundary),
      ended: countSoftThumpEvents(afterEnable.events, "ended", afterEnableBoundary),
    }).toEqual({ play: basePlay + 1, playing: basePlaying + 1, ended: baseEnded });
    expect(afterEnable.created).toBe(1);
    expect(afterEnable.rounds).toHaveLength(1);
    for (const event of afterEnable.events) {
      expect(event.muted).toBe(true);
      expect(event.volume).toBeCloseTo(0.6, 5);
      expect(event.error).toBeNull();
    }
    expect(browserErrors).toEqual([]);
  });
});
