import { expect, it } from "vitest";
import { useWorkspaceSearchUiStore } from "../../../src/app/stores/workspace-search-ui-store";

it("invalidates old navigation on input or another navigation without conflating query refresh", () => {
  const store = useWorkspaceSearchUiStore.getState();
  const first = store.beginNavigation();
  const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
  const second = useWorkspaceSearchUiStore.getState().beginNavigation();
  expect(first.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(false);
  expect(useWorkspaceSearchUiStore.getState().inputVersion).toBe(inputVersion);
  useWorkspaceSearchUiStore.getState().invalidateInput();
  expect(second.signal.aborted).toBe(true);
  expect(useWorkspaceSearchUiStore.getState().inputVersion).toBe(inputVersion + 1);
  expect(useWorkspaceSearchUiStore.getState().navigationSequence).toBeGreaterThan(second.sequence);
});
