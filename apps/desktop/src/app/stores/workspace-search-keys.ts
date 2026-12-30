import type { WorkspaceSearchGroup, WorkspaceTextMatch } from "../search/workspace-search-types";

export function searchGroupKey(group: WorkspaceSearchGroup): string {
  return group.presentationId ?? group.id;
}

export function searchMatchKey(group: WorkspaceSearchGroup, match: WorkspaceTextMatch): string {
  return JSON.stringify([searchGroupKey(group), match.from, match.to]);
}
