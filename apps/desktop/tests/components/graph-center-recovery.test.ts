import { describe, expect, it } from "vitest";
import { shouldResetGraphCenter } from "../../src/components/AppSidebar/graph-center-recovery";

const documents = [{ path: "/next/a.md" }, { path: "/next/b.md" }];

describe("shouldResetGraphCenter", () => {
  it("resets a local view whose center is gone after switching workspaces", () => {
    expect(
      shouldResetGraphCenter({
        mode: "local",
        centerPath: "/previous/a.md",
        indexStatus: "ready",
        documents,
      }),
    ).toBe(true);
  });

  it("keeps the center while it still exists", () => {
    expect(
      shouldResetGraphCenter({
        mode: "local",
        centerPath: "/next/a.md",
        indexStatus: "ready",
        documents,
      }),
    ).toBe(false);
  });

  it("does not reset during the first scan (center may not be indexed yet)", () => {
    expect(
      shouldResetGraphCenter({
        mode: "local",
        centerPath: "/previous/a.md",
        indexStatus: "scanning",
        documents,
      }),
    ).toBe(false);
  });

  it("does not reset the overview or an empty workspace", () => {
    expect(
      shouldResetGraphCenter({
        mode: "overview",
        centerPath: "/previous/a.md",
        indexStatus: "ready",
        documents,
      }),
    ).toBe(false);
    expect(
      shouldResetGraphCenter({
        mode: "local",
        centerPath: "/previous/a.md",
        indexStatus: "ready",
        documents: [],
      }),
    ).toBe(false);
    expect(
      shouldResetGraphCenter({
        mode: "local",
        centerPath: null,
        indexStatus: "ready",
        documents,
      }),
    ).toBe(false);
  });
});
