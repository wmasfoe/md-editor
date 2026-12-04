/**
 * @file use-conflict-diff-preview.ts
 * @description 为外部冲突审阅窗口**异步、有界**地计算行级差异预览。
 *
 * 计算不进渲染体：同一个审阅（文件 + 代际 + 两侧文本）只算一次，重渲染不重算；
 * 结果落地前先确认这次计算仍然属于当前审阅，避免旧文档的结果盖到新窗口上。
 */

import { useEffect, useState } from "react";
import { loadDiffPreview, type DiffPreviewOutcome } from "./history/diff-preview";

/** 预览输入：审阅身份与两侧文本。 */
export interface ConflictDiffPreviewInput {
  readonly filePath: string;
  readonly documentGeneration: number;
  /** 磁盘当前内容（`−`） */
  readonly diskMarkdown: string;
  /** 当前草稿（`+`） */
  readonly draftMarkdown: string;
}

export type ConflictDiffPreviewState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | DiffPreviewOutcome
  /** 连有界回退都失败（理论上只有内存不足），如实说明不可用。 */
  | { readonly status: "failed" };

/**
 * @param input 需要预览的审阅；`null` 表示没有可预览的磁盘内容
 */
export function useConflictDiffPreview(
  input: ConflictDiffPreviewInput | null,
): ConflictDiffPreviewState {
  const [state, setState] = useState<ConflictDiffPreviewState>({ status: "idle" });
  const filePath = input?.filePath ?? null;
  const documentGeneration = input?.documentGeneration ?? 0;
  const diskMarkdown = input?.diskMarkdown ?? null;
  const draftMarkdown = input?.draftMarkdown ?? null;

  useEffect(() => {
    if (filePath === null || diskMarkdown === null || draftMarkdown === null) {
      setState({ status: "idle" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    void loadDiffPreview(diskMarkdown, draftMarkdown).then(
      (outcome) => {
        if (active) setState(outcome);
      },
      (error: unknown) => {
        console.warn("[ExternalConflictDialog] 差异预览计算失败", error);
        if (active) setState({ status: "failed" });
      },
    );
    // 审阅切换（或关窗）后，再落地的旧结果属于上一份文档：取消而不是覆盖。
    return () => {
      active = false;
    };
  }, [filePath, documentGeneration, diskMarkdown, draftMarkdown]);

  return state;
}
