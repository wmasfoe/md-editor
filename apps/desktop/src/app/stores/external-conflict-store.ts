import { create } from "zustand";
import type { ExternalConflictReview } from "../controller/document-disk-sync";

export interface ExternalConflictStore {
  /** 待审阅的外部变更；`null` 表示当前没有审阅窗口 */
  review: ExternalConflictReview | null;
  openReview: (review: ExternalConflictReview) => void;
  closeReview: () => void;
}

/**
 * 外部冲突审阅状态。
 *
 * 只承载「要展示什么」，不承载后续动作：三个动作（载入磁盘版本 / 保留草稿 / 另存为）
 * 都作用于文档状态机与原生落盘，必须由控制器执行，UI 不得自己改文档。
 */
export const useExternalConflictStore = create<ExternalConflictStore>((set) => ({
  review: null,
  openReview: (review) => set({ review }),
  closeReview: () => set({ review: null }),
}));
