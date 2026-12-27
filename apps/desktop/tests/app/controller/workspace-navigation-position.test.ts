import { describe, expect, it } from "vitest";
import {
  canPositionCommittedSearch,
  waitForCommittedSearchPosition,
  type CommittedSearchTarget,
  type CurrentSearchTarget,
} from "../../../src/app/controller/workspace-navigation-position";

const target: CommittedSearchTarget = {
  inputVersion: 3,
  navigationSequence: 4,
  workspaceSession: 5,
  documentGeneration: 6,
  contentRevision: 0,
  filePath: "/synthetic.md",
  version: "v1",
  clientId: "renderer",
  markdown: "中😀\r\nhit hit",
  from: 4,
  to: 7,
};
const current: CurrentSearchTarget = {
  aborted: false,
  inputVersion: 3,
  navigationSequence: 4,
  workspaceSession: 5,
  documentGeneration: 6,
  contentRevision: 0,
  filePath: "/synthetic.md",
  version: "v1",
  clientId: "renderer",
  samePort: true,
  rendererGeneration: 6,
  rendererRevision: 0,
  rendererMarkdown: "中😀\nhit hit",
  memberPresent: true,
};

describe("positioning a committed workspace search target", () => {
  it("accepts the actual LF renderer and UTF-16 range", () =>
    expect(canPositionCommittedSearch(target, current)).toBe(true));
  it.each([
    { aborted: true },
    { inputVersion: 4 },
    { navigationSequence: 5 },
    { workspaceSession: 6 },
    { documentGeneration: 7 },
    { contentRevision: 1 },
    { filePath: "/other.md" },
    { version: "v2" },
    { clientId: "other" },
    { samePort: false },
    { rendererGeneration: 7 },
    { rendererRevision: 1 },
    { rendererMarkdown: "中😀\nhit" },
    { memberPresent: false },
  ])("rejects stale evidence %o", (change) => {
    expect(canPositionCommittedSearch(target, { ...current, ...change })).toBe(false);
  });
  it("rejects ranges that the renderer would clamp", () => {
    expect(canPositionCommittedSearch({ ...target, from: -1 }, current)).toBe(false);
    expect(canPositionCommittedSearch({ ...target, to: 100 }, current)).toBe(false);
    expect(canPositionCommittedSearch({ ...target, to: target.from }, current)).toBe(false);
  });
});

describe("waiting for the committed renderer", () => {
  it("positions once after automatic synchronization without changing user intent", async () => {
    let reads = 0;
    let positions = 0;
    const result = await waitForCommittedSearchPosition(
      target,
      () => ({ ...current, rendererGeneration: ++reads === 1 ? 5 : 6 }),
      async () => {},
      () => {
        positions++;
        return true;
      },
    );
    expect(result).toBe(true);
    expect(positions).toBe(1);
  });
  it.each([{ aborted: true }, { inputVersion: 5 }, { navigationSequence: 8 }])(
    "never positions after cancellation or changed intent %o",
    async (change) => {
      let reads = 0;
      let positions = 0;
      const result = await waitForCommittedSearchPosition(
        target,
        () => (++reads === 1 ? { ...current, rendererGeneration: 5 } : { ...current, ...change }),
        async () => {},
        () => {
          positions++;
          return true;
        },
      );
      expect(result).toBe(false);
      expect(positions).toBe(0);
    },
  );
});
