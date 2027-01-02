/**
 * @file HistoryDrawer.tsx
 * @description
 * 极简、macOS 原生风格的文档历史版本检视与恢复工作台（Centered Sheet Modal）。
 * 遵循极简主义（Simplicity is architecture），去除冗余图例与厚重卡片，提供纯粹的时间轴与 Visual Diff。
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { DocumentHistoryEntry } from "@md-editor/file-system";
import { runtime } from "../../app/runtime/editor-runtime";
import { t } from "@md-editor/i18n";
import {
  RECOVERY_OPEN_EVENT,
  RECOVERY_REFRESH_EVENT,
} from "../../app/controller/document-recovery";
import type { ToastAction } from "../../app/stores/toast-store";
import { DesktopHistoryIndexUnreadableError } from "../../desktop/session-adapter";
import { historyStore, revertToHistorySnapshot } from "../../app/controller/session-controller";
import { computeLineDiff, materializeLineDiff, type DiffRange, type DiffResult } from "./line-diff";
import { cx } from "../../lib/cx";
import { useEditorUiActions } from "@md-editor/app-ui";
import { useDocumentEditLocked } from "../../app/document-store";

export interface HistoryDrawerProps {
  readonly open: boolean;
  readonly filePath: string | null;
  readonly onClose: () => void;
  readonly onShowToast?: (message: string, action?: ToastAction) => void;
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return new Date(timestamp).toLocaleDateString([], {
    month: "2-digit",
    day: "2-digit",
  });
}

function historyReadMessage(error: unknown, fallback: string): string {
  if (!(error instanceof DesktopHistoryIndexUnreadableError)) return fallback;
  window.dispatchEvent(new Event(RECOVERY_REFRESH_EVENT));
  return t("draftRecovery.historyUnreadable");
}

export function HistoryDrawer({ open, filePath, onClose, onShowToast }: HistoryDrawerProps) {
  const { getRendererPorts } = useEditorUiActions();
  const editLocked = useDocumentEditLocked();
  const [snapshots, setSnapshots] = useState<readonly DocumentHistoryEntry[]>([]);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [currentContent, setCurrentContent] = useState<string>("");
  const [isLoading, setIsLoading] = useState(false);
  const [viewMode, setViewMode] = useState<"diff" | "preview">("diff");
  const [isCopied, setIsCopied] = useState(false);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDiffLoading, setIsDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const restoreRequest = useRef<AbortController | null>(null);
  const previewRequest = useRef(0);
  const [diffResult, setDiffResult] = useState<DiffResult>({
    lines: [],
    additions: 0,
    deletions: 0,
    charDelta: 0,
    hasChanges: false,
  });

  // 小屏幕模式下的 Tab 切换 (列表 vs 详情)
  const [mobileTab, setMobileTab] = useState<"list" | "detail">("detail");

  useEffect(() => {
    setIsRestoring(false);
    return () => {
      restoreRequest.current?.abort();
      restoreRequest.current = null;
    };
  }, [open, filePath]);

  const closeDrawer = useCallback(() => {
    restoreRequest.current?.abort();
    onClose();
  }, [onClose]);

  // 加载快照列表与当前编辑器内容
  useEffect(() => {
    let active = true;
    const requestId = ++previewRequest.current;
    if (!open || !filePath) {
      setSnapshots([]);
      setSelectedSnapshotId(null);
      setPreviewContent(null);
      setCurrentContent("");
      setErrorMessage(null);
      setIsLoading(false);
      setIsPreviewLoading(false);
      return;
    }

    setSnapshots([]);
    setSelectedSnapshotId(null);
    setPreviewContent(null);
    setErrorMessage(null);
    setIsPreviewLoading(true);

    try {
      const activeSnapshot = runtime.document.getSnapshot();
      setCurrentContent(activeSnapshot.markdown);
    } catch {
      setCurrentContent("");
    }

    setIsLoading(true);
    historyStore
      .listSnapshots(filePath)
      .then(async (list) => {
        if (!active || requestId !== previewRequest.current) return;
        const sorted = list.toReversed(); // 最新在前
        setSnapshots(sorted);

        if (sorted.length > 0) {
          const first = sorted[0];
          setSelectedSnapshotId(first.id);
          const content = await historyStore.loadSnapshotContent(filePath, first.id);
          if (active && requestId === previewRequest.current) setPreviewContent(content);
        }
      })
      .catch((error: unknown) => {
        if (active && requestId === previewRequest.current)
          setErrorMessage(historyReadMessage(error, "无法加载历史版本，请稍后重试"));
      })
      .finally(() => {
        if (active && requestId === previewRequest.current) {
          setIsLoading(false);
          setIsPreviewLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [open, filePath]);

  const handleSelectSnapshot = useCallback(
    async (snapshotId: string) => {
      if (!filePath) return;
      const requestId = ++previewRequest.current;
      setSelectedSnapshotId(snapshotId);
      setPreviewContent(null);
      setErrorMessage(null);
      setIsLoading(false);
      setIsPreviewLoading(true);
      try {
        const content = await historyStore.loadSnapshotContent(filePath, snapshotId);
        if (requestId !== previewRequest.current) return;
        setPreviewContent(content);
        setMobileTab("detail");
      } catch (error) {
        if (requestId === previewRequest.current)
          setErrorMessage(historyReadMessage(error, "无法读取该历史版本，请重新选择"));
      } finally {
        if (requestId === previewRequest.current) setIsPreviewLoading(false);
      }
    },
    [filePath],
  );

  const handleRevert = async (snapshotId: string) => {
    if (!filePath || restoreRequest.current) return;
    const request = new AbortController();
    restoreRequest.current = request;
    setIsRestoring(true);
    setErrorMessage(null);
    try {
      const outcome = await revertToHistorySnapshot(
        filePath,
        snapshotId,
        getRendererPorts,
        request.signal,
      );
      if (request.signal.aborted) return;
      if (outcome.status === "restored") {
        if (outcome.keptDraft) {
          onShowToast?.(
            t(
              outcome.releasePending
                ? "draftRecovery.historyRestoredDraftPending"
                : "draftRecovery.historyRestoredDraftKept",
            ),
            {
              label: t("draftRecovery.open"),
              run: () => window.dispatchEvent(new Event(RECOVERY_OPEN_EVENT)),
            },
          );
        } else {
          onShowToast?.(t("draftRecovery.historyRestored"));
        }
        onClose();
      } else {
        const message = {
          changed: "historyRestoreChanged",
          "draft-unconfirmed": "historyRestoreDraftFailed",
          "input-pending": "inputPending",
        } as const;
        setErrorMessage(t(`draftRecovery.${message[outcome.status]}`));
      }
    } catch (error) {
      if (!request.signal.aborted)
        setErrorMessage(historyReadMessage(error, "无法读取该历史版本，请重新选择"));
    } finally {
      if (restoreRequest.current === request) {
        restoreRequest.current = null;
        setIsRestoring(false);
      }
    }
  };

  const handleCopy = async () => {
    if (previewContent === null) return;
    try {
      await navigator.clipboard.writeText(previewContent);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 1600);
      onShowToast?.("已复制快照全文");
    } catch {
      onShowToast?.("复制失败");
    }
  };

  // 键盘快捷键支持：Escape 关闭，ArrowUp / ArrowDown 切换版本快照
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeDrawer();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        const currentIndex = snapshots.findIndex((s) => s.id === selectedSnapshotId);
        if (currentIndex < snapshots.length - 1) {
          void handleSelectSnapshot(snapshots[currentIndex + 1].id);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const currentIndex = snapshots.findIndex((s) => s.id === selectedSnapshotId);
        if (currentIndex > 0) {
          void handleSelectSnapshot(snapshots[currentIndex - 1].id);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, closeDrawer, snapshots, selectedSnapshotId, handleSelectSnapshot]);

  // Diff runs in Rust off the UI thread; ignore late results after selection/content changes.
  useEffect(() => {
    let active = true;
    if (previewContent === null) {
      setDiffResult({ lines: [], additions: 0, deletions: 0, charDelta: 0, hasChanges: false });
      setIsDiffLoading(false);
      setDiffError(null);
      return () => {
        active = false;
      };
    }
    setIsDiffLoading(true);
    setDiffError(null);
    // 原生 Patience diff 与浏览器 LCS 回退的产出必须同构：两者都归约到
    // `DiffResult`，UI 不区分来源。原生命令不可用（旧版本后端 / IPC 失败 /
    // 超大请求被拒）时**退回浏览器 LCS**，而不是把「算不出差异」抛给用户 ——
    // 历史上这里直接显示错误，导致历史面板在降级场景下完全不可用。
    const computeInBrowser = (): DiffResult => computeLineDiff(currentContent, previewContent);
    const getDiff: Promise<DiffResult> = isTauri()
      ? invoke<DiffRange[]>("diff_history_lines", {
          currentText: currentContent,
          snapshotText: previewContent,
        })
          .then((ranges) => materializeLineDiff(currentContent, previewContent, ranges))
          .catch(() => computeInBrowser())
      : Promise.resolve(computeInBrowser());
    void getDiff
      .then((result) => {
        if (active) setDiffResult(result);
      })
      .catch(() => {
        // 连浏览器回退也失败才报错（理论上只有内存不足会走到这里）。
        if (active) setDiffError("无法计算版本差异，请切换快照后重试");
      })
      .finally(() => {
        if (active) setIsDiffLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentContent, previewContent]);

  const activeSnapshot = snapshots.find((s) => s.id === selectedSnapshotId);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="版本历史"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 md:p-8 bg-black/40 animate-in fade-in duration-150 select-none"
    >
      {/* 遮罩背景点击退出 */}
      <div className="absolute inset-0" onClick={closeDrawer} aria-hidden />

      {/* 居中悬浮极简工作台面板 */}
      <div className="relative z-10 flex flex-col w-[min(920px,calc(100vw-32px))] h-[min(620px,calc(100vh-48px))] rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-surface)] shadow-2xl overflow-hidden animate-in zoom-in-[0.98] duration-150">
        {/* 顶部统一极简工具栏 */}
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--theme-border)] bg-[var(--theme-chrome)] px-3 sm:px-4 gap-2 select-none">
          {/* 左侧：标题与计数 */}
          <div className="flex items-center gap-2 shrink-0">
            {mobileTab === "detail" && (
              <button
                type="button"
                onClick={() => setMobileTab("list")}
                className="sm:hidden flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--theme-muted)] hover:bg-[var(--theme-control-hover)]"
              >
                ← 列表
              </button>
            )}
            <h2 className="text-[13px] font-medium text-[var(--theme-title)]">版本历史</h2>
            <span className="rounded-full bg-[var(--theme-control-hover)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--theme-muted)]">
              {snapshots.length}
            </span>
          </div>

          {/* 中间：选中快照摘要信息 */}
          {activeSnapshot && (
            <div className="hidden sm:flex items-center gap-2 min-w-0">
              <span className="text-[12px] text-[var(--theme-title)] font-mono truncate">
                {new Date(activeSnapshot.timestamp).toLocaleString([], {
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
              {diffResult.hasChanges ? (
                <div className="flex items-center gap-1 font-mono text-[10.5px]">
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    +{diffResult.additions}
                  </span>
                  <span className="text-rose-600 dark:text-rose-400 font-medium">
                    -{diffResult.deletions}
                  </span>
                </div>
              ) : (
                <span className="rounded bg-[var(--theme-control-hover)] px-1.5 py-0.5 text-[10px] text-[var(--theme-muted)] font-medium">
                  与当前一致
                </span>
              )}
            </div>
          )}

          {/* 右侧：分段切换、动作与关闭 */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* 极简分段控件 */}
            <div className="inline-flex rounded-lg bg-[var(--theme-control-active)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode("diff")}
                className={cx(
                  "rounded-md px-2.5 py-1 text-[11px] transition-colors",
                  viewMode === "diff"
                    ? "bg-[var(--theme-surface)] text-[var(--theme-title)] font-medium"
                    : "text-[var(--theme-muted)] hover:text-[var(--theme-title)]",
                )}
              >
                对比
              </button>
              <button
                type="button"
                onClick={() => setViewMode("preview")}
                className={cx(
                  "rounded-md px-2.5 py-1 text-[11px] transition-colors",
                  viewMode === "preview"
                    ? "bg-[var(--theme-surface)] text-[var(--theme-title)] font-medium"
                    : "text-[var(--theme-muted)] hover:text-[var(--theme-title)]",
                )}
              >
                预览
              </button>
            </div>

            {activeSnapshot && (
              <>
                {/* 复制全文 */}
                <button
                  type="button"
                  onClick={handleCopy}
                  className="hidden md:inline-flex items-center gap-1 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] transition-colors"
                >
                  {isCopied ? "已复制" : "复制"}
                </button>

                {/* 恢复版本 */}
                <button
                  type="button"
                  onClick={() => void handleRevert(activeSnapshot.id)}
                  disabled={editLocked || isPreviewLoading || isRestoring}
                  className="inline-flex items-center rounded-lg bg-[var(--theme-primary)] hover:opacity-90 active:scale-[0.98] px-3 py-1 text-[12px] font-medium text-white transition-[opacity,transform]"
                >
                  恢复此版本
                </button>
              </>
            )}

            {/* 关闭 */}
            <button
              type="button"
              onClick={closeDrawer}
              aria-label="关闭"
              className="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-[var(--theme-muted)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] transition-colors"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </header>

        {/* 双栏主体 */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* 左栏：快照时间轴列表 */}
          <aside
            className={cx(
              "flex flex-col border-r border-[var(--theme-border)] bg-[var(--theme-chrome)] overflow-y-auto select-none",
              mobileTab === "list" ? "w-full" : "hidden sm:flex sm:w-64 md:w-72 shrink-0",
            )}
          >
            {isLoading ? (
              <div className="py-16 text-center text-xs text-[var(--theme-muted)]">加载中...</div>
            ) : errorMessage && snapshots.length === 0 ? null : snapshots.length === 0 ? (
              <div className="py-16 text-center text-xs text-[var(--theme-muted)] leading-relaxed">
                暂无历史版本记录
              </div>
            ) : (
              <div className="p-2 space-y-1">
                {snapshots.map((item) => {
                  const isSelected = selectedSnapshotId === item.id;
                  const date = new Date(item.timestamp);
                  const triggerLabel =
                    item.trigger === "manual-save"
                      ? "保存"
                      : item.trigger === "pre-restore"
                        ? "回滚"
                        : "自动";

                  return (
                    <div
                      key={item.id}
                      onClick={() => void handleSelectSnapshot(item.id)}
                      className={cx(
                        "group flex flex-col gap-1 rounded-lg px-3 py-2 text-xs cursor-pointer transition-colors select-none",
                        isSelected
                          ? "bg-[var(--theme-control-active)] text-[var(--theme-title)] font-medium"
                          : "hover:bg-[var(--theme-control-hover)] text-[var(--theme-text)]",
                      )}
                    >
                      {/* 首行：相对时间与轻量标签 */}
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-medium text-[var(--theme-title)]">
                          {formatRelativeTime(item.timestamp)}
                        </span>
                        <span className="text-[10px] text-[var(--theme-muted)] font-normal rounded px-1.5 py-0.2 bg-[var(--theme-surface)]/70 border border-[var(--theme-border)]/40">
                          {triggerLabel}
                        </span>
                      </div>

                      {/* 次行：精准时间与体量 */}
                      <div className="flex items-center justify-between text-[11px] text-[var(--theme-muted)] font-mono">
                        <span>
                          {date.toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                          })}
                        </span>
                        <span>{item.charCount.toLocaleString()} 字</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>

          {/* 右栏：Visual Diff 或 源码预览 */}
          <main
            className={cx(
              "flex-1 flex flex-col min-w-0 bg-[var(--theme-surface)] overflow-hidden",
              mobileTab === "list" ? "hidden sm:flex" : "flex",
            )}
          >
            {errorMessage ? (
              <div
                role="alert"
                className="flex flex-1 items-center justify-center break-words px-4 text-center text-xs text-[var(--theme-muted)]"
              >
                {errorMessage}
              </div>
            ) : isPreviewLoading && previewContent === null ? (
              <div
                role="status"
                className="flex-1 flex items-center justify-center text-xs text-[var(--theme-muted)]"
              >
                正在加载历史版本…
              </div>
            ) : previewContent === null ? (
              <div className="flex-1 flex items-center justify-center text-xs text-[var(--theme-muted)]">
                请在左侧选择版本快照
              </div>
            ) : viewMode === "diff" ? (
              <div className="flex-1 overflow-auto font-mono text-[11.5px] leading-relaxed">
                {isDiffLoading ? (
                  <div
                    role="status"
                    className="h-full flex items-center justify-center text-xs text-[var(--theme-muted)]"
                  >
                    正在比较版本…
                  </div>
                ) : diffError ? (
                  <div
                    role="alert"
                    className="h-full flex items-center justify-center text-xs text-[var(--theme-muted)]"
                  >
                    {diffError}
                  </div>
                ) : !diffResult.hasChanges ? (
                  <div className="h-full flex flex-col items-center justify-center gap-1.5 p-8 text-center text-[var(--theme-muted)]">
                    <svg
                      className="h-6 w-6 text-emerald-500/70"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    <span className="text-[13px] font-medium text-[var(--theme-title)]">
                      内容完全一致
                    </span>
                    <span className="text-[11.5px] text-[var(--theme-muted)]">
                      该快照与当前编辑器正文相同，无需恢复
                    </span>
                  </div>
                ) : (
                  <div className="min-w-full inline-block py-1">
                    {diffResult.lines.map((line, idx) => {
                      const isAdded = line.type === "added";
                      const isRemoved = line.type === "removed";

                      return (
                        <div
                          key={`diff-${idx}-${line.type}`}
                          className={cx(
                            "flex min-w-full hover:brightness-95 dark:hover:brightness-110",
                            isAdded
                              ? "bg-emerald-500/[0.08] text-emerald-950 dark:text-emerald-200"
                              : isRemoved
                                ? "bg-rose-500/[0.08] text-rose-950 dark:text-rose-200"
                                : "text-[var(--theme-text)]",
                          )}
                        >
                          {/* 行号 Gutter */}
                          <span className="w-10 shrink-0 select-none px-2 text-right text-[10px] text-[var(--theme-control-subtle)] opacity-60">
                            {line.currentLineNumber ?? ""}
                          </span>
                          <span className="w-10 shrink-0 select-none px-2 text-right text-[10px] text-[var(--theme-control-subtle)] opacity-60 border-r border-[var(--theme-border)]/40">
                            {line.snapshotLineNumber ?? ""}
                          </span>
                          {/* 差异标号 + / - */}
                          <span
                            className={cx(
                              "w-5 shrink-0 select-none text-center font-medium",
                              isAdded
                                ? "text-emerald-600 dark:text-emerald-400"
                                : isRemoved
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-transparent",
                            )}
                          >
                            {isAdded ? "+" : isRemoved ? "-" : " "}
                          </span>
                          {/* 代码文本 */}
                          <span className="flex-1 px-1.5 whitespace-pre-wrap break-all select-text font-mono">
                            {line.text || " "}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              /* 全文源码预览模式 */
              <div className="flex-1 overflow-auto p-2 font-mono text-[11.5px] leading-relaxed">
                <div className="min-w-full inline-block">
                  {previewContent.split(/\r?\n/).map((lineText, idx) => (
                    <div
                      key={`preview-line-${idx}`}
                      className="flex hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
                    >
                      <span className="w-12 shrink-0 select-none px-2 text-right text-[10px] text-[var(--theme-control-subtle)] opacity-60">
                        {idx + 1}
                      </span>
                      <span className="flex-1 px-2 whitespace-pre-wrap break-all text-[var(--theme-text)] select-text font-mono">
                        {lineText || " "}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
