import { describe, expect, it } from "vitest";
import {
  beginWorkspaceNavigation,
  canCommitWorkspaceSearch,
  endWorkspaceNavigation,
  getWorkspaceUserNavigationVersion,
  isWorkspaceUserNavigationCurrent,
  useFileTreeStore,
} from "../../../src/app/stores/file-tree-store";

describe("workspace search against ordinary navigation intent", () => {
  it("rejects an old search after a later user navigation even when that navigation cancels", () => {
    const session = useFileTreeStore.getState().workspaceSession;
    const before = getWorkspaceUserNavigationVersion();
    const intent = beginWorkspaceNavigation();
    expect(canCommitWorkspaceSearch(session, before)).toBe(false);
    endWorkspaceNavigation(intent);
    expect(isWorkspaceUserNavigationCurrent(session, before)).toBe(false);
    expect(canCommitWorkspaceSearch(session, before)).toBe(false);
  });

  it("blocks while a background refresh is preparing without treating it as new user intent", () => {
    const session = useFileTreeStore.getState().workspaceSession;
    const before = getWorkspaceUserNavigationVersion();
    const intent = beginWorkspaceNavigation("refresh");
    expect(isWorkspaceUserNavigationCurrent(session, before)).toBe(true);
    expect(canCommitWorkspaceSearch(session, before)).toBe(false);
    endWorkspaceNavigation(intent);
    expect(canCommitWorkspaceSearch(session, before)).toBe(true);
  });
});
