import type { useWorkspaceSearchNavigation } from "./use-workspace-search-navigation";

export type WorkspaceSearchNavigationHandle = ReturnType<typeof useWorkspaceSearchNavigation>;

const noop = () => {};
const asyncFalse = async () => false;

/** Idle placeholder before workspace search is activated on cold boot. */
export const IDLE_WORKSPACE_NAVIGATION: WorkspaceSearchNavigationHandle = {
  origin: null,
  clear: noop,
  navigate: asyncFalse,
  openFile: asyncFalse,
  returnToOrigin: asyncFalse,
  bindRevealTreeMember: () => noop,
};

export function isWorkspaceNavigationReady(navigation: WorkspaceSearchNavigationHandle): boolean {
  return navigation !== IDLE_WORKSPACE_NAVIGATION;
}
