import { create } from "zustand";

interface WorkspaceSearchUiStore {
  readonly requestId: number;
  readonly seed: string | null;
  readonly requestSearch: (seed: string | null) => void;
}

/** The request carries a seed only when a valid editor selection is present. */
export const useWorkspaceSearchUiStore = create<WorkspaceSearchUiStore>((set) => ({
  requestId: 0,
  seed: null,
  requestSearch: (seed) => set((state) => ({ requestId: state.requestId + 1, seed })),
}));
