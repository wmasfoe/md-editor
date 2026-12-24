import { describe, expect, it } from "vitest";
import { MicStopGate } from "../../src/dictation/mic-stop-retry";

/**
 * MicStopGate 代际回归：
 * - 条目被确认移除后，同一 session 对象因迟到 start 再次静音时必须拿到单调递增的
 *   新代际；旧 stop Promise、旧恢复查询快照、旧原生 stopped 都不得解除新门。
 * - 只有“当前代”的 stop 确认 / stopped 通知 / 恢复查询才允许解禁。
 * - 重试耗尽后，当前代的原生清理迟到完成仍应解禁（安全恢复路径）。
 */

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class ManualTimers {
  now = 0;
  #nextId = 1;
  readonly #timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  readonly setTimer = (run: () => void, ms: number): number => {
    const id = this.#nextId++;
    this.#timers.set(id, { at: this.now + ms, run });
    return id;
  };
  readonly clearTimer = (handle: unknown): void => {
    this.#timers.delete(handle as number);
  };
  advance(ms: number): void {
    const target = this.now + ms;
    for (let guard = 0; guard < 100; guard += 1) {
      let nextId: number | null = null;
      let nextAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.#timers) {
        if (timer.at <= target && timer.at < nextAt) {
          nextAt = timer.at;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const timer = this.#timers.get(nextId)!;
      this.#timers.delete(nextId);
      this.now = timer.at;
      timer.run();
    }
    this.now = target;
  }
  pendingCount(): number {
    return this.#timers.size;
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function setup(confirmStopped?: (ids: readonly string[]) => Promise<readonly string[]>) {
  const timers = new ManualTimers();
  const active: boolean[] = [];
  const stops: Deferred<boolean>[] = [];
  const gate = new MicStopGate<{ readonly id: string }>({
    stop: () => {
      const pending = deferred<boolean>();
      stops.push(pending);
      return pending.promise;
    },
    ...(confirmStopped ? { confirmStopped } : {}),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    delaysMs: [500, 1_000, 2_000],
    onActiveChange: (value) => active.push(value),
  });
  return { gate, timers, active, stops };
}

describe("MicStopGate generation guard", () => {
  it("ignores an old stop confirmation after removal and same-object re-arm", async () => {
    const { gate, timers, active, stops } = setup();
    const session = { id: "s1" };

    gate.begin(session);
    gate.requestStop(session, true);
    await flushMicrotasks();
    expect(stops).toHaveLength(1);
    expect(timers.pendingCount()).toBe(1);

    timers.advance(500);
    await flushMicrotasks();
    expect(stops).toHaveLength(2);

    // 当前代（重试）确认：条目移除、门解除。
    stops[1]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false]);
    expect(timers.pendingCount()).toBe(0);

    // 迟到 start 让同一对象重新静音，代际必须单调递增。
    const rearmedGeneration = gate.begin(session);
    expect(rearmedGeneration).toBe(2);
    expect(active).toEqual([true, false, true]);

    // 旧一代的 stop Promise 迟到 resolve(true)：绝不允许解除新门。
    stops[0]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false, true]);

    // 重新发起 stop，当前代确认后才解禁。
    gate.requestStop(session, true);
    await flushMicrotasks();
    expect(stops).toHaveLength(3);
    stops[2]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false, true, false]);
  });

  it("ignores a stopped event from the pre-rearm channel but releases on the current generation", async () => {
    const { gate, timers, active, stops } = setup();
    const session = { id: "s2" };

    const channelGeneration = gate.begin(session);
    gate.requestStop(session, true);
    await flushMicrotasks();
    timers.advance(500);
    await flushMicrotasks();
    stops[1]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false]);

    gate.begin(session);
    expect(active).toEqual([true, false, true]);

    // 旧原生通道的 stopped（冻结的旧代际）不得解除重新静音的门。
    gate.handleNativeStopped(session, "s2", channelGeneration);
    expect(active).toEqual([true, false, true]);

    // 当前代的原生 stopped 才解禁。
    gate.handleNativeStopped(session, "s2", 2);
    expect(active).toEqual([true, false, true, false]);
    expect(timers.pendingCount()).toBe(0);
  });

  it("does not let a stale recovery-query snapshot block or release the re-armed gate", async () => {
    const queries: string[][] = [];
    const resolvers: Array<(ids: readonly string[]) => void> = [];
    const confirmStopped = (ids: readonly string[]) => {
      queries.push([...ids]);
      return new Promise<readonly string[]>((resolve) => {
        resolvers.push(resolve);
      });
    };
    const { gate, active, stops } = setup(confirmStopped);
    const session = { id: "s3" };

    gate.begin(session);
    gate.requestStop(session, true);
    await flushMicrotasks();

    const first = gate.reconcile();
    const second = gate.reconcile();
    await flushMicrotasks();
    expect(stops).toHaveLength(1);
    expect(queries).toEqual([["s3"]]);

    // 条目被当前代 stopped 移除后，同一对象重新静音。
    gate.handleNativeStopped(session, "s3", 1);
    expect(active).toEqual([true, false]);
    expect(gate.begin(session)).toBe(2);
    expect(active).toEqual([true, false, true]);
    gate.requestStop(session, true);
    await flushMicrotasks();
    expect(stops).toHaveLength(2);

    // 旧查询仍在途时，新一轮对账必须发出自己的快照查询，不能复用旧 Promise。
    const current = gate.reconcile();
    await flushMicrotasks();
    expect(queries).toEqual([["s3"], ["s3"]]);
    expect(resolvers).toHaveLength(2);

    // 当前查询先返回时只解禁当前代；旧查询稍后到达不得再改变状态。
    resolvers[1]!(["s3"]);
    await current;
    expect(active).toEqual([true, false, true, false]);
    resolvers[0]!(["s3"]);
    await Promise.all([first, second]);
    expect(active).toEqual([true, false, true, false]);
  });

  it("ignores stale stop, stopped and query confirmations arriving out of order after removal and re-arm", async () => {
    const resolvers: Array<(ids: readonly string[]) => void> = [];
    const confirmStopped = () =>
      new Promise<readonly string[]>((resolve) => {
        resolvers.push(resolve);
      });
    const { gate, timers, active, stops } = setup(confirmStopped);
    const session = { id: "s6" };

    expect(gate.begin(session)).toBe(1);
    gate.requestStop(session, true);
    await flushMicrotasks();
    timers.advance(500);
    await flushMicrotasks();
    timers.advance(1_000);
    await flushMicrotasks();
    expect(stops).toHaveLength(3);
    const staleQuery = gate.reconcile();
    await flushMicrotasks();
    expect(resolvers).toHaveLength(1);

    // 当前代 confirmed 移除条目，旧的多个 stop Promise 仍悬空。
    gate.handleNativeStopped(session, "s6", 1);
    expect(active).toEqual([true, false]);
    expect(timers.pendingCount()).toBe(0);

    // 同一对象迟到 re-begin：代际 2，重新静音并等待当前 stop。
    expect(gate.begin(session)).toBe(2);
    expect(active).toEqual([true, false, true]);
    gate.requestStop(session, true);
    await flushMicrotasks();
    expect(stops).toHaveLength(4);

    // 旧 stop Promise / 旧 stopped / 旧查询乱序到达，均不得解禁新一代。
    stops[0]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false, true]);
    gate.handleNativeStopped(session, "s6", 1);
    expect(active).toEqual([true, false, true]);
    stops[1]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false, true]);
    resolvers[0]!(["s6"]);
    await staleQuery;
    expect(active).toEqual([true, false, true]);
    stops[2]!.resolve(false);
    await flushMicrotasks();
    expect(active).toEqual([true, false, true]);

    // 只有当前代的确认才解禁。
    stops[3]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false, true, false]);
    expect(timers.pendingCount()).toBe(0);
  });

  it("releases the current generation when late native cleanup arrives after retry exhaustion", async () => {
    const { gate, timers, active, stops } = setup();
    const session = { id: "s4" };

    const generation = gate.begin(session);
    gate.requestStop(session, true);
    await flushMicrotasks();
    for (const delay of [500, 1_000, 2_000]) {
      timers.advance(delay);
      await flushMicrotasks();
    }
    expect(stops).toHaveLength(4);
    expect(timers.pendingCount()).toBe(0);
    expect(active).toEqual([true]);

    // 重试已耗尽：旧代际的 stopped 不会误判，当前代迟到清理仍可恢复。
    gate.handleNativeStopped(session, "s4", generation - 1);
    expect(active).toEqual([true]);
    gate.handleNativeStopped(session, "s4", generation);
    expect(active).toEqual([true, false]);
  });

  it("coalesces duplicate retry schedules and clears timers on release", async () => {
    const { gate, timers, active, stops } = setup();
    const session = { id: "s5" };

    gate.begin(session);
    gate.requestStop(session, true);
    gate.requestStop(session, true);
    await flushMicrotasks();
    expect(timers.pendingCount()).toBe(1);
    expect(stops).toHaveLength(2);

    stops[0]!.resolve(true);
    await flushMicrotasks();
    expect(active).toEqual([true, false]);
    expect(timers.pendingCount()).toBe(0);

    timers.advance(60_000);
    await flushMicrotasks();
    expect(stops).toHaveLength(2);
    expect(active).toEqual([true, false]);
  });
});
