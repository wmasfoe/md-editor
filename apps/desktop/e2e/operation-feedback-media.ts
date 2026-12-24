/**
 * @file operation-feedback-media.ts
 * @description
 * Pure media-event classification shared by the operation-feedback E2E and its deterministic
 * regression tests.
 *
 * WebKit can deliver a `playing` notification from the first play() after the native pause()
 * and removeAttribute("src")/load() cleanup have already run. That notification is not a
 * second playback when all of these hold:
 * - it belongs to the interrupted round;
 * - it arrives at or after the native pause boundary;
 * - the element is paused, has no ready media, is at time 0, and its `src` attribute is cleared;
 * - no new `play` occurred after the pause boundary.
 *
 * Any other `playing` event is effective playback and must keep the E2E uniqueness assertions
 * strict.
 */

export interface PlayingBoundaryEvent {
  readonly type: string;
  readonly cue: string | null;
  readonly at: number;
}

export interface PlayingEvent {
  readonly type: string;
  readonly cue: string | null;
  readonly roundId: number | null;
  readonly at: number;
  readonly paused: boolean;
  readonly readyState: number;
  readonly currentTime: number;
  readonly srcAttribute: string | null;
}

export interface PlayingPauseBoundary {
  readonly cue: string;
  readonly roundId: number | null;
  readonly pauseAt: number;
  readonly hasNewPlayAfterPause: boolean;
}

export function createPlayingPauseBoundary(
  events: readonly PlayingBoundaryEvent[],
  cue: string,
  roundId: number | null,
  pauseAt: number,
): PlayingPauseBoundary {
  return {
    cue,
    roundId,
    pauseAt,
    hasNewPlayAfterPause: events.some(
      (event) => event.type === "play" && event.cue === cue && event.at >= pauseAt,
    ),
  };
}

export function isEffectivePlayingEvent(
  event: PlayingEvent,
  boundary: PlayingPauseBoundary,
): boolean {
  if (event.type !== "playing" || event.cue !== boundary.cue) return false;
  if (boundary.hasNewPlayAfterPause) return true;
  const isStalePostPausePlaying =
    boundary.roundId !== null &&
    event.roundId === boundary.roundId &&
    event.at >= boundary.pauseAt &&
    event.paused &&
    event.readyState === 0 &&
    event.currentTime === 0 &&
    event.srcAttribute === null;
  return !isStalePostPausePlaying;
}

export function countClassifiedEvents<T extends PlayingEvent>(
  events: readonly T[],
  type: string,
  cue: string,
  boundary: PlayingPauseBoundary,
): number {
  return events.reduce((count, event) => {
    if (event.type !== type || event.cue !== cue) return count;
    if (type === "playing" && !isEffectivePlayingEvent(event, boundary)) return count;
    return count + 1;
  }, 0);
}
