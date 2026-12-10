// @vitest-environment node
/**
 * @file pausable-timer.test.ts
 * @description
 * 可暂停放弃计时器的行为契约（链接修复入口的「悬停暂停、离开续时」靠它）。
 *
 * 用注入的假时钟替身，而不是 `vi.useFakeTimers()`：这里要验证的正是
 * 「剩余时间 = 原时长 − 已流逝」，需要能自己决定时间跳到哪里。
 */
import { describe, expect, it } from "vitest";
import { createPausableTimer } from "../../../src/app/stores/pausable-timer";

interface ScheduledTimer {
  readonly callback: () => void;
  readonly delayMs: number;
}

function createClock() {
  let current = 0;
  let pending: ScheduledTimer | null = null;
  const clock = {
    now: () => current,
    setTimeout: (callback: () => void, delayMs: number) => {
      pending = { callback, delayMs };
      return callback;
    },
    clearTimeout: (handle: unknown) => {
      if (pending?.callback === handle) pending = null;
    },
  };
  return {
    clock,
    advance(ms: number) {
      current += ms;
    },
    get pending() {
      return pending;
    },
    fire() {
      const timer = pending;
      if (!timer) throw new Error("no armed timer");
      pending = null;
      timer.callback();
    },
  };
}

describe("createPausableTimer", () => {
  it("到点触发一次", () => {
    const fake = createClock();
    const timer = createPausableTimer(fake.clock);
    let fired = 0;

    timer.arm(12_000, () => {
      fired += 1;
    });
    expect(fake.pending?.delayMs).toBe(12_000);
    timer.pause();
    timer.arm(12_000, () => {
      fired += 1;
    });

    fake.fire();
    expect(fired).toBe(1);
    expect(timer.isRunning()).toBe(false);
  });

  it("暂停期间不触发；恢复后在剩余时间上继续（而不是重新计满）", () => {
    const fake = createClock();
    const timer = createPausableTimer(fake.clock);
    let fired = 0;

    timer.arm(10_000, () => {
      fired += 1;
    });
    fake.advance(3_000);
    timer.pause();
    expect(timer.isRunning()).toBe(false);
    expect(fake.pending).toBeNull();

    // 暂停期间时间继续流逝，但计时器不跑。
    fake.advance(30_000);
    timer.resume();
    expect(fake.pending?.delayMs).toBe(7_000);

    fake.advance(6_999);
    expect(timer.isRunning()).toBe(true);
    fake.fire();
    expect(fired).toBe(1);
  });

  it("重复暂停 / 重复恢复正常幂等（悬停事件会重复触发）", () => {
    const fake = createClock();
    const timer = createPausableTimer(fake.clock);

    timer.arm(10_000, () => {});
    fake.advance(4_000);
    timer.pause();
    timer.pause();
    timer.resume();
    const firstDelay = fake.pending?.delayMs;
    timer.resume();
    expect(fake.pending?.delayMs).toBe(firstDelay);
    expect(firstDelay).toBe(6_000);
  });

  it("clear 作废计时与回调：不会把已经收起的入口再触发一次超时", () => {
    const fake = createClock();
    const timer = createPausableTimer(fake.clock);
    let fired = 0;

    timer.arm(1_000, () => {
      fired += 1;
    });
    timer.clear();
    expect(timer.isRunning()).toBe(false);
    expect(fake.pending).toBeNull();
    timer.resume();
    expect(fake.pending).toBeNull();
    expect(fired).toBe(0);
  });

  it("重新 arm 会替换上一次（同一条提示被重算时不会叠两个计时器）", () => {
    const fake = createClock();
    const timer = createPausableTimer(fake.clock);
    let first = 0;
    let second = 0;

    timer.arm(5_000, () => {
      first += 1;
    });
    timer.arm(8_000, () => {
      second += 1;
    });
    expect(fake.pending?.delayMs).toBe(8_000);
    fake.fire();
    expect(first).toBe(0);
    expect(second).toBe(1);
  });
});
