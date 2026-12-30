import { create } from "zustand";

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
  invalidateInput: () => {
    navigation?.abort();
    navigation = null;
    set((state) => ({
      inputVersion: state.inputVersion + 1,
      navigationSequence: state.navigationSequence + 1,
    }));
  },
  beginNavigation: () => {
    navigation?.abort();
    const next = new AbortController();
    navigation = next;
    const sequence = get().navigationSequence + 1;
    set({ navigationSequence: sequence });
    return { sequence, signal: next.signal };
  },
  cancelNavigation: () => {
    navigation?.abort();
    navigation = null;
    set((state) => ({ navigationSequence: state.navigationSequence + 1 }));
  },
  requestSearch: (seed) =>
    set((state) => ({ activated: true, requestId: state.requestId + 1, seed })),
}));
