import { beforeEach, describe, expect, it } from "vitest";
import { trackAiWork, useAiActivityStore } from "../../../src/app/ai/ai-activity";

beforeEach(() => {
  useAiActivityStore.setState({ active: 0 });
});

describe("AI activity counter", () => {
  it("counts overlapping work and settles each unit once", () => {
    const first = useAiActivityStore.getState().begin();
    const second = useAiActivityStore.getState().begin();
    expect(useAiActivityStore.getState().active).toBe(2);

    first();
    first();
    expect(useAiActivityStore.getState().active).toBe(1);

    second();
    expect(useAiActivityStore.getState().active).toBe(0);
  });

  it("tracks async methods and nested objects, but not sync methods", async () => {
    const service = trackAiWork({
      async run() {
        return 7;
      },
      sync() {
        return 1;
      },
      scheduler: {
        async schedule() {
          return "done";
        },
      },
    });

    expect(service.sync()).toBe(1);
    expect(useAiActivityStore.getState().active).toBe(0);

    const pending = service.run();
    expect(useAiActivityStore.getState().active).toBe(1);
    await expect(pending).resolves.toBe(7);
    expect(useAiActivityStore.getState().active).toBe(0);

    const scheduled = service.scheduler.schedule();
    expect(useAiActivityStore.getState().active).toBe(1);
    await scheduled;
    expect(useAiActivityStore.getState().active).toBe(0);
  });

  it("settles the counter even when the AI call rejects", async () => {
    const service = trackAiWork({
      async fail() {
        throw new Error("model offline");
      },
    });

    await expect(service.fail()).rejects.toThrow("model offline");
    expect(useAiActivityStore.getState().active).toBe(0);
  });

  it("returns the same proxy for the same object and stable wrapped methods", () => {
    const target = { async run() {} };
    const proxy = trackAiWork(target);
    expect(proxy).toBe(trackAiWork(target));
    expect(proxy.run).toBe(proxy.run);
  });

  it("keeps private accessors working through the proxy", () => {
    class Service {
      readonly #secret = "kept";
      get secret(): string {
        return this.#secret;
      }
      async run(): Promise<string> {
        return this.secret;
      }
    }
    const proxy = trackAiWork(new Service());
    expect(proxy.secret).toBe("kept");
    return expect(proxy.run()).resolves.toBe("kept");
  });
});
