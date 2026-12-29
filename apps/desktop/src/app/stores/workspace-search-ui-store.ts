import { create } from "zustand";
import type { WorkspaceSearchGroup, WorkspaceTextMatch } from "../search/workspace-search-types";

export function searchGroupKey(group: WorkspaceSearchGroup): string {
  return group.presentationId ?? group.id;
}

export function searchMatchKey(group: WorkspaceSearchGroup, match: WorkspaceTextMatch): string {
  return JSON.stringify([searchGroupKey(group), match.from, match.to]);
}

export interface WorkspaceNavigationRequest {
  readonly sequence: number;
  readonly signal: AbortSignal;
}

interface WorkspaceSearchUiStore {
  readonly activated: boolean;
  readonly requestId: number;
  readonly seed: string | null;
  readonly inputVersion: number;
  readonly navigationSequence: number;
  readonly activateSearch: () => void;
  readonly pendingMatch: { key: string; slow: boolean } | null;
  readonly selectedMatch: string | null;
  readonly showMatchNavigation: (sequence: number, key: string, slow: boolean) => void;
  readonly settleMatchNavigation: (sequence: number, selected?: string) => void;
  readonly forgetMatch: (key: string) => void;
  readonly invalidateInput: () => void;
  readonly beginNavigation: () => WorkspaceNavigationRequest;
  readonly cancelNavigation: () => void;
  readonly requestSearch: (seed: string | null) => void;
}

// One controller per desktop window; it is deliberately independent of query generations.
let navigation: AbortController | null = null;

export const useWorkspaceSearchUiStore = create<WorkspaceSearchUiStore>((set, get) => ({
  activated: false,
  requestId: 0,
  seed: null,
  inputVersion: 0,
  navigationSequence: 0,
  activateSearch: () => {
    if (!get().activated) set({ activated: true });
  },
  pendingMatch: null,
  selectedMatch: null,
  showMatchNavigation: (sequence, key, slow) => {
    if (get().navigationSequence === sequence && !navigation?.signal.aborted)
      set({ pendingMatch: { key, slow } });
  },
  settleMatchNavigation: (sequence, selected) => {
    if (get().navigationSequence !== sequence) return;
    set(
      selected === undefined
        ? { pendingMatch: null }
        : { pendingMatch: null, selectedMatch: selected },
    );
  },
  forgetMatch: (key) => {
    if (get().selectedMatch === key) set({ selectedMatch: null });
  },
  invalidateInput: () => {
    navigation?.abort();
    navigation = null;
    set((state) => ({
      inputVersion: state.inputVersion + 1,
      navigationSequence: state.navigationSequence + 1,
      pendingMatch: null,
      selectedMatch: null,
    }));
  },
  beginNavigation: () => {
    navigation?.abort();
    const next = new AbortController();
    navigation = next;
    const sequence = get().navigationSequence + 1;
    set({ navigationSequence: sequence, pendingMatch: null });
    return { sequence, signal: next.signal };
  },
  cancelNavigation: () => {
    navigation?.abort();
    navigation = null;
    set((state) => ({ navigationSequence: state.navigationSequence + 1, pendingMatch: null }));
  },
  requestSearch: (seed) =>
    set((state) => ({ activated: true, requestId: state.requestId + 1, seed })),
}));
