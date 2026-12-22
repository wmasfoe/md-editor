/**
 * @file operation-feedback.spec.ts
 * @description 真实宿主与真实 HTMLAudioElement（元素在 src/play 前静音）回归：
 * - Desktop 续写/修复实际落字 → Key soft / Snap in place；0→1 开启 AI → Soft thump；
 * - WebKit 点击卡片行文字/开关、键盘、脚本、取消场景的模拟原生触感探针（无实震）；
 * - 关闭操作音效即时停尾音且不补播、单音频元素复用。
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
}

interface ProbeState {
  created: number;
  initial: Array<{ muted: boolean; defaultMuted: boolean; hasSrc: boolean }>;
  events: ProbeEvent[];
  invokes: Array<{ cmd: string; args: unknown }>;
}

type TestWindow = Window & {
  __opFeedbackProbe?: ProbeState;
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
    const probeState = { created: 0, initial: [], events: [], invokes: [] };
    (window as TestWindow).__opFeedbackProbe = probeState;
    try {
      document.hasFocus = () => true;
    } catch {
      // ignore
    }
    const NativeAudio = window.Audio;
    window.Audio = new Proxy(NativeAudio, {
      construct(target, args) {
        const el = Reflect.construct(target, args, target) as HTMLAudioElement;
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
        return undefined;
      },
      transformCallback: () => 0,
      unregisterCallback: () => {},
      convertFileSrc: (path: string) => path,
    };
  });
}

test.describe("operation feedback host and real media", () => {
  test.setTimeout(60_000);

  test("maps real writes, real enable, WebKit trusted label/switch clicks, keyboard/cancel and stop-clears-tail", async ({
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
      expect(event.volume).toBe(0.6);
    }
    const keySoftEnded = state.events.find((e) => e.type === "ended" && e.cue === "key-soft");
    const snapEnded = state.events.find((e) => e.type === "ended" && e.cue === "snap-in-place");
    expect(keySoftEnded?.src).toContain("key-soft");
    expect(snapEnded?.src).toContain("snap-in-place");

    // 3) Open embedded settings, then enable simulated Tauri haptic probe (macOS settings surface).
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await expect(page.getByTestId("editor-operation-sound-switch")).toBeVisible();
    await installHapticProbe(page);
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(page.getByTestId("ai-cloud-toggle")).toBeVisible();
    const cloudToggle = page.getByTestId("ai-cloud-toggle");
    const cloudLabel = page.locator('[data-ai-engine-card="cloud"] label').first();
    const hapticCount = async () =>
      (await probe(page)).invokes.filter((entry) => entry.cmd === "trigger_ai_activation_haptic")
        .length;

    // Click label TEXT (not the switch): WebKit emits detail=1 then forwarded detail=0 clicks.
    const box = await cloudLabel.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + Math.min(80, box!.width * 0.4), box!.y + 20);
    await expect(cloudToggle).toBeChecked();
    await waitForEnded(page, "soft-thump", 1);
    expect(await hapticCount()).toBe(1);

    // Click text again turns off: no sound/haptic replay.
    await page.mouse.click(box!.x + Math.min(80, box!.width * 0.4), box!.y + 20);
    await expect(cloudToggle).not.toBeChecked();
    await page.waitForTimeout(150);
    expect(await hapticCount()).toBe(1);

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

    // Cancel pointer gesture by dragging off label; subsequent keyboard must not reuse it.
    await page.mouse.move(box!.x + Math.min(80, box!.width * 0.4), box!.y + 20);
    await page.mouse.down();
    await page.mouse.move(2, 2);
    await page.mouse.up();
    expect(await cloudToggle.isChecked()).toBe(false);
    await cloudToggle.focus();
    await page.keyboard.press("Space");
    await expect(cloudToggle).toBeChecked();
    await expect
      .poll(
        async () =>
          (await probe(page)).events.filter((e) => e.type === "playing" && e.cue === "soft-thump")
            .length,
        { timeout: 5_000 },
      )
      .toBeGreaterThanOrEqual(5);
    expect(await hapticCount()).toBe(2);

    // 4) Stop while playing: turn operation sound off from the Editor tab and verify no ended/replay.
    await page.getByRole("tab", { name: "编辑器", exact: true }).click();
    const soundSwitch = page.getByTestId("editor-operation-sound-switch");
    await expect(soundSwitch).toBeVisible();
    await expect(soundSwitch).toBeChecked();
    await soundSwitch.click(); // disable while soft-thump is playing
    await expect(soundSwitch).not.toBeChecked();
    await page.waitForTimeout(200);
    state = await probe(page);
    const endedAfterClear = state.events.filter(
      (e) => e.type === "ended" && e.cue === "soft-thump",
    ).length;
    expect(endedAfterClear).toBe(4);
    expect(state.events.some((e) => e.type === "pause" && e.cue === "soft-thump")).toBe(true);
    expect(state.events.filter((e) => e.type === "error")).toHaveLength(0);
    await page.waitForTimeout(1_500);
    state = await probe(page);
    expect(state.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length).toBe(4);
    await soundSwitch.click(); // re-enable: no queued replay
    await expect(soundSwitch).toBeChecked();
    await page.waitForTimeout(350);
    state = await probe(page);
    expect(state.events.filter((e) => e.type === "ended" && e.cue === "soft-thump").length).toBe(4);
    expect(state.created).toBe(1);

    // Final invariants: one singleton element, every event muted at 0.6 gain.
    for (const event of state.events) {
      expect(event.muted).toBe(true);
      expect(event.volume).toBe(0.6);
      expect(event.error).toBeNull();
    }
    expect(browserErrors).toEqual([]);
  });
});
