/**
 * @file reference-graph-store.ts
 * @description 关系面板的视图状态：模式、中心文档与已展开集合（纯内存，不做 I/O）。
 *
 * 与 `reference-index-store` 的分工：索引 store 只回答「工作区里有什么引用」，本 store 只回答
 * 「关系图现在看向哪里」。两者互不引用，面板把两边拼成视图模型。
 *
 * 状态语义：
 * - `overview`：工作区总览，没有中心；
 * - `local`：以 `centerPath` 为中心；`expandedPaths` 里的文档额外展开一跳。
 *   切中心会清空展开集合（新起点不该继承旧起点的展开范围），重复展开同一篇是幂等的。
 *
 * `isOpen` 表示图谱是否占据主编辑区。它只控制**可见性**：关闭图谱不重置模式、中心或
 * 展开集合，所以再次进入时仍停在离开前的位置。
 */

import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import type { ReferenceGraphMode } from "../../lib/reference-graph-view";

export interface ReferenceGraphStoreState {
  /** 主编辑区是否正在显示关系图谱。 */
  isOpen: boolean;
  mode: ReferenceGraphMode;
  /** 局部图的中心；总览为 `null`。 */
  centerPath: string | null;
  /** 已经在图上展开过邻居的文档路径（只增不重）。 */
  expandedPaths: readonly string[];
  /** 回到工作区总览：清空中心与展开集合。 */
  selectOverview: () => void;
  /** 以某篇文档为中心进入局部图（清空展开集合）。 */
  setCenter: (path: string) => void;
  /** 展开某篇文档的入链与出链；同一路径重复展开不改变状态。 */
  expand: (path: string) => void;
  /** 收起所有展开，只保留中心与其一跳关系。 */
  collapseAll: () => void;
  /** 打开主编辑区图谱（幂等，不清空视图状态）。 */
  openGraph: () => void;
  /** 返回正文；保留模式、中心与展开集合。 */
  closeGraph: () => void;
  /** 切换图谱可见性（标题栏入口与快捷键共用）。 */
  toggleGraph: () => void;
}

export type ReferenceGraphStore = UseBoundStore<StoreApi<ReferenceGraphStoreState>>;

export interface ReferenceGraphStoreOptions {
  readonly isOpen?: boolean;
  readonly mode?: ReferenceGraphMode;
  readonly centerPath?: string | null;
  readonly expandedPaths?: readonly string[];
}

/** 创建视图状态 store（工厂形态便于测试与多实例）。 */
export function createReferenceGraphStore(
  options: ReferenceGraphStoreOptions = {},
): ReferenceGraphStore {
  return create<ReferenceGraphStoreState>()((set, get) => ({
    isOpen: options.isOpen ?? false,
    mode: options.mode ?? "overview",
    centerPath: options.centerPath ?? null,
    expandedPaths: options.expandedPaths ?? [],

    selectOverview: () => {
      const state = get();
      if (
        state.mode === "overview" &&
        state.centerPath === null &&
        state.expandedPaths.length === 0
      ) {
        return;
      }
      set({ mode: "overview", centerPath: null, expandedPaths: [] });
    },

    setCenter: (path) => {
      set({ mode: "local", centerPath: path, expandedPaths: [] });
    },

    expand: (path) => {
      const { expandedPaths } = get();
      if (expandedPaths.includes(path)) return;
      set({ expandedPaths: [...expandedPaths, path] });
    },

    collapseAll: () => {
      if (get().expandedPaths.length === 0) return;
      set({ expandedPaths: [] });
    },

    openGraph: () => {
      if (get().isOpen) return;
      set({ isOpen: true });
    },

    closeGraph: () => {
      if (!get().isOpen) return;
      set({ isOpen: false });
    },

    toggleGraph: () => set({ isOpen: !get().isOpen }),
  }));
}

export const useReferenceGraphStore = createReferenceGraphStore();
