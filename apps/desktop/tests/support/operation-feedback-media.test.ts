/**
 * @file operation-feedback-media.test.ts
 * @description Deterministic regression for the operation-feedback E2E event classifier:
 * one late same-round playing notification after pause is tolerated, while any real second
 * playback still fails the strict uniqueness count.
 */

import { describe, expect, it } from "vitest";
import {
  countClassifiedEvents,
  createPlayingPauseBoundary,
  isEffectivePlayingEvent,
  type PlayingBoundaryEvent,
  type PlayingEvent,
} from "../../e2e/operation-feedback-media";

const PAUSE_AT = 100;

function playingEvent(overrides: Partial<PlayingEvent> = {}): PlayingEvent {
  return {
    type: "playing",
    cue: "soft-thump",
    roundId: 1,
    at: 120,
    paused: true,
    readyState: 0,
    currentTime: 0,
    srcAttribute: null,
    ...overrides,
  };
}

function playEvent(
  at: number,
  roundId: number | null = null,
): PlayingBoundaryEvent & { roundId: number | null } {
  return { type: "play", cue: "soft-thump", at, roundId };
}

function initialRound(): PlayingEvent[] {
  return [playingEvent({ at: 40, paused: false, readyState: 4, currentTime: 0.2 })];
}

function countPlaying(events: PlayingEvent[]): number {
  const boundary = createPlayingPauseBoundary(events, "soft-thump", 1, PAUSE_AT);
  return countClassifiedEvents(events, "playing", "soft-thump", boundary);
}

describe("operation feedback playing event classification", () => {
  it("tolerates one late same-round paused/cleared notification after pause while keeping the initial playing unique", () => {
    const initial = initialRound();
    const late = playingEvent();
    const events = [playEvent(10), ...initial, late];

    expect(countPlaying(events)).toBe(1);
    expect(
      countClassifiedEvents(
        [late],
        "playing",
        "soft-thump",
        createPlayingPauseBoundary(events, "soft-thump", 1, PAUSE_AT),
      ),
    ).toBe(0);
    const boundary = createPlayingPauseBoundary(events, "soft-thump", 1, PAUSE_AT);
    expect(boundary.hasNewPlayAfterPause).toBe(false);
    expect(isEffectivePlayingEvent(initial[0]!, boundary)).toBe(true);
    expect(isEffectivePlayingEvent(late, boundary)).toBe(false);
  });

  it("fails strict playing uniqueness when a real second playback reaches a new round", () => {
    const events = [
      playEvent(10),
      ...initialRound(),
      playingEvent({
        roundId: 2,
        at: 140,
        paused: false,
        readyState: 4,
        currentTime: 0.1,
      }),
      playEvent(130, 2),
    ];

    expect(countPlaying(events)).toBe(2);
  });

  it("fails strict playing uniqueness when a new play occurs after pause even with stale-looking media state", () => {
    const events = [playEvent(10), ...initialRound(), playEvent(110), playingEvent({ at: 120 })];

    const boundary = createPlayingPauseBoundary(events, "soft-thump", 1, PAUSE_AT);
    expect(boundary.hasNewPlayAfterPause).toBe(true);
    expect(countClassifiedEvents(events, "playing", "soft-thump", boundary)).toBe(2);
  });

  it.each([
    ["a different round", { roundId: 2 }],
    ["unpaused media", { paused: false }],
    ["media with a usable readyState", { readyState: 2 }],
    ["elapsed playback time", { currentTime: 0.01 }],
    ["a source that was not cleared", { srcAttribute: "/assets/soft-thump.wav" }],
    ["an event before the pause boundary", { at: PAUSE_AT - 1 }],
  ])("keeps strict failure for %s", (_label, overrides) => {
    const events = [playEvent(10), ...initialRound(), playingEvent(overrides)];
    expect(countPlaying(events)).toBe(2);
  });
});
