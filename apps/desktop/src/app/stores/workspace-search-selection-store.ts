import { create } from "zustand";
import { useWorkspaceSearchUiStore } from "./workspace-search-ui-store";

interface WorkspaceSearchSelectionStore {
  readonly pendingMatch: { key: string; slow: boolean } | null;
  readonly selectedMatch: string | null;
  readonly showMatchNavigation: (sequence: number, key: string, slow: boolean) => void;
  readonly settleMatchNavigation: (sequence: number, selected?: string) => void;
  readonly forgetMatch: (key: string) => void;
}

/**
 * Lazily loaded search-selection state: boot only keeps navigation counters so the
 * first-save/retained-row interaction code stays out of the initial chunk.
 */
export const useWorkspaceSearchSelectionStore = create<WorkspaceSearchSelectionStore>(
  (set, get) => ({
    pendingMatch: null,
    selectedMatch: null,
    showMatchNavigation: (sequence, key, slow) => {
      if (useWorkspaceSearchUiStore.getState().navigationSequence === sequence)
        set({ pendingMatch: { key, slow } });
    },
    settleMatchNavigation: (sequence, selected) => {
      if (useWorkspaceSearchUiStore.getState().navigationSequence !== sequence) return;
      set(
        selected === undefined
          ? { pendingMatch: null }
          : { pendingMatch: null, selectedMatch: selected },
      );
    },
    forgetMatch: (key) => {
      if (get().selectedMatch === key) set({ selectedMatch: null });
    },
  }),
);

useWorkspaceSearchUiStore.subscribe((state, previous) => {
  if (state.inputVersion !== previous.inputVersion) {
    useWorkspaceSearchSelectionStore.setState({ pendingMatch: null, selectedMatch: null });
  } else if (state.navigationSequence !== previous.navigationSequence) {
    useWorkspaceSearchSelectionStore.setState({ pendingMatch: null });
  }
});
