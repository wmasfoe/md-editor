/**
 * @file operation-sounds.test.ts
 * @description AI 操作音效播放器的无音频输出单测：懒加载、增益、停止/静音、动作 ID 去重与失败降级。
 */

import { describe, expect, it } from "vitest";
import {
  OPERATION_SOUND_GAIN,
  createOperationSoundEngine,
  resolveOperationSoundCueForAiSuggestion,
  type OperationSoundAudio,
} from "../src/sound/operation-sounds";

interface FakeAudio extends OperationSoundAudio {
  readonly events: string[];
  readonly srcHistory: string[];
  ended: boolean;
  playImpl?: () => Promise<void> | void;
  pauseImpl?: () => void;
  loadImpl?: () => void;
  removeImpl?: (name: string) => void;
  readyState: number;
  listeners: Map<string, Set<(event: Event) => void>>;
}

function createFakeAudio(): FakeAudio {
  const events: string[] = [];
  const srcHistory: string[] = [];
  let currentSrc = "";
  const audio: FakeAudio = {
    events,
    srcHistory,
    ended: false,
    volume: 1,
    currentTime: 0,
    readyState: 0,
    listeners: new Map(),
    addEventListener(type, listener) {
      let set = audio.listeners.get(type);
      if (!set) {
        set = new Set();
        audio.listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      audio.listeners.get(type)?.delete(listener);
    },
    get src() {
      return currentSrc;
    },
    set src(value: string) {
      currentSrc = value;
      srcHistory.push(value);
      events.push(`src:${value}`);
    },
    play() {
      events.push("play");
      return audio.playImpl?.();
    },
    pause() {
      events.push("pause");
      audio.pauseImpl?.();
    },
    load() {
      events.push("load");
      audio.loadImpl?.();
    },
    removeAttribute(name: string) {
      events.push(`remove:${name}`);
      audio.removeImpl?.(name);
    },
  };
  return audio;
}

function setup() {
  const audios: FakeAudio[] = [];
  const createAudio = () => {
    const audio = createFakeAudio();
    audios.push(audio);
    return audio;
  };
  const engine = createOperationSoundEngine({
    createAudio,
    resolveCueUrl: (cue) => `/assets/${cue}.wav`,
  });
  return { engine, audios };
}

describe("operation sound engine", () => {
  it("defaults to disabled and does not create/unlock audio on enable", () => {
    const { engine, audios } = setup();
    expect(engine.isEnabled()).toBe(false);
    expect(engine.play("key-soft")).toBe(false);
    expect(audios).toHaveLength(0);

    engine.setEnabled(true);
    expect(engine.isEnabled()).toBe(true);
    expect(audios).toHaveLength(0);
  });

  it("plays the original cue at 60% gain only when an action calls play", () => {
    const { engine, audios } = setup();
    engine.setEnabled(true);
    expect(engine.play("key-soft")).toBe(true);
    expect(audios).toHaveLength(1);
    const audio = audios[0]!;
    expect(audio.src).toBe("/assets/key-soft.wav");
    expect(audio.volume).toBe(OPERATION_SOUND_GAIN);
    expect(audio.volume).toBe(0.6);
    expect(audio.events).toContain("play");

    expect(engine.play("snap-in-place")).toBe(true);
    expect(audios).toHaveLength(1);
    expect(audio.src).toBe("/assets/snap-in-place.wav");
    expect(audio.events.filter((event) => event === "pause").length).toBeGreaterThanOrEqual(2);
  });

  it("reloads a naturally ended element before replaying the same cue", () => {
    const { engine, audios } = setup();
    engine.setEnabled(true);
    expect(engine.play("soft-thump")).toBe(true);
    const audio = audios[0]!;
    audio.readyState = 4;
    audio.ended = true;
    audio.events.length = 0;

    expect(engine.play("soft-thump")).toBe(true);
    // WebKitGTK may not restart a source that already reached EOS by only
    // resetting currentTime; an explicit load() resets the media pipeline.
    expect(audio.events).toContain("load");
    expect(audio.events.indexOf("load")).toBeLessThan(audio.events.indexOf("play"));
    expect(audio.currentTime).toBe(0);
    expect(audio.events.filter((event) => event === "play")).toHaveLength(1);
  });

  it("keeps the fast path without reloading when the same cue is still mid-playback", () => {
    const { engine, audios } = setup();
    engine.setEnabled(true);
    expect(engine.play("soft-thump")).toBe(true);
    const audio = audios[0]!;
    audio.readyState = 4;
    audio.ended = false;
    audio.currentTime = 0.9;
    audio.events.length = 0;

    expect(engine.play("soft-thump")).toBe(true);
    expect(audio.events).not.toContain("load");
    expect(audio.events).toContain("play");
    expect(audio.currentTime).toBe(0);
  });

  it("dedupes repeated action ids but still plays per-action without an id", () => {
    const { engine } = setup();
    engine.setEnabled(true);
    expect(engine.play("soft-thump", { actionId: "beam-1" })).toBe(true);
    expect(engine.play("soft-thump", { actionId: "beam-1" })).toBe(false);
    expect(engine.play("soft-thump", { actionId: "beam-2" })).toBe(true);
    expect(engine.play("soft-thump")).toBe(true);
    expect(engine.play("soft-thump")).toBe(true);
  });

  it("stops tail and drops pending when disabled, without replay after re-enable", () => {
    const { engine, audios } = setup();
    engine.setEnabled(true);
    engine.play("soft-thump");
    const audio = audios[0]!;
    audio.events.length = 0;

    engine.setEnabled(false);
    expect(engine.isEnabled()).toBe(false);
    expect(audio.events).toContain("pause");
    expect(audio.events).toContain("remove:src");
    expect(audio.events).toContain("load");
    expect(audio.currentTime).toBe(0);
    expect(engine.play("key-soft")).toBe(false);

    engine.setEnabled(true);
    expect(audio.events.filter((event) => event === "play")).toHaveLength(0);
  });

  it("mutes across dictation start/stop and never replays after unmute", () => {
    const { engine, audios } = setup();
    engine.setEnabled(true);
    engine.play("key-soft");
    const audio = audios[0]!;
    audio.events.length = 0;

    engine.setSuspended(true);
    expect(engine.isSuspended()).toBe(true);
    expect(audio.events).toContain("pause");
    expect(audio.events).toContain("remove:src");
    expect(engine.play("snap-in-place")).toBe(false);

    engine.setSuspended(false);
    expect(engine.isSuspended()).toBe(false);
    expect(audio.events.filter((event) => event === "play")).toHaveLength(0);
  });

  it("silently absorbs play rejection and synchronous failures", () => {
    const { engine, audios } = setup();
    engine.setEnabled(true);
    engine.play("key-soft");
    audios[0]!.playImpl = () => {
      throw new Error("blocked");
    };
    expect(engine.play("key-soft")).toBe(false);

    const rejected = setup();
    rejected.engine.setEnabled(true);
    rejected.engine.play("soft-thump");
    rejected.audios[0]!.playImpl = () => Promise.reject(new Error("NotAllowedError"));
    expect(rejected.engine.play("soft-thump")).toBe(true);
  });

  it("degrades to silence when no audio element can be created", () => {
    const engine = createOperationSoundEngine({ createAudio: () => null });
    engine.setEnabled(true);
    expect(engine.play("key-soft")).toBe(false);
    expect(() => engine.stop()).not.toThrow();
  });
});

describe("AI suggestion cue classification", () => {
  it("maps accepted continuation to Key soft and writes replacing text to Snap in place", () => {
    expect(resolveOperationSoundCueForAiSuggestion({ from: 10, to: 10 })).toBe("key-soft");
    expect(resolveOperationSoundCueForAiSuggestion({ from: 10, to: 14 })).toBe("snap-in-place");
    expect(resolveOperationSoundCueForAiSuggestion({ from: 10, to: 10, kind: "fix" })).toBe(
      "snap-in-place",
    );
    expect(resolveOperationSoundCueForAiSuggestion({ from: 10, to: 12, kind: "style" })).toBe(
      "snap-in-place",
    );
  });
});
