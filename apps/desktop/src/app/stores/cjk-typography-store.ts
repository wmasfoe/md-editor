/**
 * @file cjk-typography-store.ts
 * @description 「中文排版规范化」预览计划的所有者：命令写入计划、对话框消费、确认后清空。
 *
 * `plan === null` 即对话框关闭。计划本身由编辑器端口产出（含文档版本与原文），
 * 这里只持有引用，不在 UI 层做任何 Markdown 解析。
 */

import { create } from "zustand";
import type { CjkTypographyPlan } from "@md-editor/editor";

export interface CjkTypographyStore {
  /** 待确认的排版计划；null 表示没有打开中的预览。 */
  plan: CjkTypographyPlan | null;
  showPlan: (plan: CjkTypographyPlan) => void;
  clearPlan: () => void;
}

export const useCjkTypographyStore = create<CjkTypographyStore>((set) => ({
  plan: null,
  showPlan: (plan) => set({ plan }),
  clearPlan: () => set({ plan: null }),
}));
