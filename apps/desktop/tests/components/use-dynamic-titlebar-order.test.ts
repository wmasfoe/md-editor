import { describe, expect, it } from "vitest";
import { advanceDynamicTitleBarOrder } from "../../src/components/useDynamicTitleBarOrder";

describe("dynamic title-bar order", () => {
  it("renders the earliest-triggered dynamic icon rightmost", () => {
    const updateOnly = advanceDynamicTitleBarOrder([], { update: true, ai: false });
    expect(updateOnly.ordered).toEqual(["update"]);

    const both = advanceDynamicTitleBarOrder(updateOnly.firstSeen, { update: true, ai: true });
    // 先出现的 update 在右，后出现的 ai 插在它左边。
    expect(both.ordered).toEqual(["ai", "update"]);
  });

  it("removes hidden icons and re-appends them at the newest position", () => {
    const both = advanceDynamicTitleBarOrder(["update"], { update: true, ai: true });

    const aiOnly = advanceDynamicTitleBarOrder(both.firstSeen, { update: false, ai: true });
    expect(aiOnly.ordered).toEqual(["ai"]);

    const updateBack = advanceDynamicTitleBarOrder(aiOnly.firstSeen, { update: true, ai: true });
    expect(updateBack.ordered).toEqual(["update", "ai"]);
  });
});
