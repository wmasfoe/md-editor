import { describe, expect, it, vi } from "vitest";
import { commitWorkspaceNavigation } from "../../../src/app/controller/workspace-navigation-commit";

describe("prepared workspace navigation commit", () => {
  it("does not replace when the guard is busy", () => {
    const replace = vi.fn(() => true);
    expect(
      commitWorkspaceNavigation({
        expectedWorkspaceSession: 2,
        tryAcquire: () => null,
        isCurrent: () => true,
        replace,
      }),
    ).toBe("busy");
    expect(replace).not.toHaveBeenCalled();
  });
  it("checks identity under the guard and always releases on stale or rejected work", () => {
    const release = vi.fn();
    const replace = vi.fn(() => false);
    const tryAcquire = vi.fn(() => release);
    expect(
      commitWorkspaceNavigation({
        expectedWorkspaceSession: 7,
        tryAcquire,
        isCurrent: () => false,
        replace,
      }),
    ).toBe("stale");
    expect(tryAcquire).toHaveBeenCalledWith(7);
    expect(replace).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(
      commitWorkspaceNavigation({
        expectedWorkspaceSession: 7,
        tryAcquire,
        isCurrent: () => true,
        replace,
      }),
    ).toBe("rejected");
    expect(release).toHaveBeenCalledTimes(2);
  });
  it("releases the guard if replacement throws", () => {
    const release = vi.fn();
    expect(() =>
      commitWorkspaceNavigation({
        expectedWorkspaceSession: 4,
        tryAcquire: () => release,
        isCurrent: () => true,
        replace: () => {
          throw new Error("refused");
        },
      }),
    ).toThrow("refused");
    expect(release).toHaveBeenCalledOnce();
  });
  it("applies synchronously while the guard is held", () => {
    const order: string[] = [];
    expect(
      commitWorkspaceNavigation({
        expectedWorkspaceSession: 1,
        tryAcquire: () => {
          order.push("acquire");
          return () => order.push("release");
        },
        isCurrent: () => {
          order.push("validate");
          return true;
        },
        replace: () => {
          order.push("replace");
          return true;
        },
      }),
    ).toBe("applied");
    expect(order).toEqual(["acquire", "validate", "replace", "release"]);
  });
});

describe("shared callback guard", () => {
  it("distinguishes busy, stale, rejected and applied without nested acquisition", () => {
    const replace = vi.fn(() => true);
    const guard = vi.fn((action: () => boolean) => action());
    const common = { expectedWorkspaceSession: 1, replace };
    expect(
      commitWorkspaceNavigation({ ...common, commit: () => false, isCurrent: () => true }),
    ).toBe("busy");
    expect(commitWorkspaceNavigation({ ...common, commit: guard, isCurrent: () => false })).toBe(
      "stale",
    );
    expect(
      commitWorkspaceNavigation({
        ...common,
        commit: guard,
        isCurrent: () => true,
        replace: () => false,
      }),
    ).toBe("rejected");
    expect(commitWorkspaceNavigation({ ...common, commit: guard, isCurrent: () => true })).toBe(
      "applied",
    );
    expect(replace).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledTimes(3);
  });
});
