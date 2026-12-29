/**
 * @file LinkUpdateDialog.tsx
 * @description
 * 移动/改名后的**链接修复清单**：按文档分组列出「原地址 → 新地址」，逐条勾选后一次应用。
 *
 * 三个边界（PRD §4.7 / §4.4）：
 * 1. **只写勾选项**：默认全勾；勾选状态以 `linkUpdateEditKey(edit)` 为身份，应用时把集合交给
 *    store，未勾选项不读取、不写入、不计数；清单开着时**新到达的计划只给新增项默认勾选**，
 *    用户已经取消的行不会被新计划对象“还原”；
 * 2. **取消 = 放弃队列**：`Esc`、背景点击与「取消」都走 `closeDialog`（清空队列、零写入）；
 * 3. **应用失败保留现场**：只有 `applyPlan` 真正成功才收窗，失败时磁盘已回滚到旧字节，
 *    对话框与队列都留在原处供直接重试。
 *
 * 应用成功后队列已经被 store 清空，收窗走 `dismissDialog`（只关窗、不再丢弃一次队列）；
 * 这里不能复用 `closeDialog`，否则会对空队列再执行一遍「用户放弃」。
 *
 * 文档分组标题用工作区相对路径（无工作区或路径在外时退回文件名）：清单讲的是「哪篇文档的哪一行」，
 * 绝对路径既长又会把重点挤掉。行号缺失时显示 `—`，不伪造一个位置。
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Dialog,
  DialogBackdrop,
  DialogDescription,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { basename, isSameOrChildPath, relativePathFromRoot } from "@md-editor/file-system";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { LinkUpdateEdit, LinkUpdatePlan } from "../../app/references/link-update-plan";
import { linkUpdateEditKey } from "../../app/references/link-update-edit-key";
import { documentEditLock } from "../../app/runtime/editor-runtime";
import { writePathKey } from "../../app/runtime/window-operation-coordinator";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import { captureRetryRemoval, useLinkUpdateStore } from "../../app/stores/link-update-store";
import { useToastStore } from "../../app/stores/toast-store";

/** 一个文档分组（保持计划里的稳定顺序，不重新排序）。 */
interface LinkUpdateGroup {
  readonly path: string;
  readonly edits: readonly LinkUpdateEdit[];
}

/** 行号缺失时的占位符：清单不给用户一个假的行号。 */
const UNKNOWN_LINE = "—";

export function LinkUpdateDialog() {
  const { t } = useTranslation();
  const reviewing = useLinkUpdateStore((state) => state.reviewingLocked);
  const retryStatuses = useLinkUpdateStore((state) => state.retryStatuses);
  const frozenSourcePaths = useLinkUpdateStore((state) => state.frozenSourcePaths);
  useSyncExternalStore(documentEditLock.subscribe, documentEditLock.getVersion);
  const dialogOpen = useLinkUpdateStore((state) => state.dialogOpen);
  const plan = useLinkUpdateStore((state) =>
    state.reviewingLocked ? state.lockedPlan : state.mergedPlan,
  );
  const closeDialog = useLinkUpdateStore((state) => state.closeDialog);
  const dismissDialog = useLinkUpdateStore((state) => state.dismissDialog);
  const applyPlan = useLinkUpdateStore((state) => state.applyPlan);
  // 分组标题要相对工作区展示；根目录与 `connectLinkUpdate` 的 `getWorkspaceRoot` 同源。
  const workspaceRoot = useFileTreeStore((state) => state.folder?.rootPath ?? null);

  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [applying, setApplying] = useState(false);
  const firstRowRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLInputElement>());
  const removeEntry = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const removalFocus = useRef<{
    index: number;
    rejected: readonly string[];
    previous: Element | null;
  } | null>(null);
  const removalCommit = useRef<ReturnType<typeof captureRetryRemoval> | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeSelected, setRemoveSelected] = useState(new Map<string, LinkUpdateEdit>());
  const [feedback, setFeedback] = useState("");
  const [problemKeys, setProblemKeys] = useState<ReadonlySet<string>>(() => new Set());
  const removeInProgress = useRef(false);
  /**
   * 上一轮已经出现过的勾选身份。
   *
   * `publishQueue` 每次都会重新 `mergePlans`：清单开着时队列里再来一份计划（或某个条目被丢弃），
   * `mergedPlan` 就是一个新对象。若按 plan 身份重置成全勾，用户刚取消的行会被悄悄勾回去——
   * 于是写入用户明确排除的地址。这里只给**新增的 key** 默认勾选，已有 key 一律沿用用户的选择。
   */
  const knownEditKeysRef = useRef<ReadonlySet<string> | null>(null);
  const previousFrozenRef = useRef<ReadonlySet<string>>(new Set());

  const edits = plan?.edits ?? [];
  const groups = useMemo(() => (plan ? groupEditsByDocument(plan) : []), [plan]);

  useLayoutEffect(() => {
    const handoff = removalFocus.current;
    removalFocus.current = null;
    removeInProgress.current = false;
    if (!handoff || !dialogOpen || !removing) return;
    const active = document.activeElement;
    if (active !== document.body && active !== handoff.previous && active !== removeButton.current)
      return;
    const rows = plan?.edits ?? [];
    const adjacent = rows[Math.min(Math.max(0, handoff.index), rows.length - 1)];
    const problem = handoff.rejected.find((key) => rowRefs.current.has(key));
    const key = problem ?? (adjacent && linkUpdateEditKey(adjacent));
    if (key) rowRefs.current.get(key)?.focus();
  }, [plan, removeSelected, dialogOpen, removing]);

  // 关窗（或队列被清空）后重置：下一次打开清单是一次全新的确认，默认全勾。
  useEffect(() => {
    if (!dialogOpen || !plan) {
      knownEditKeysRef.current = null;
      previousFrozenRef.current = new Set();
      setSelected(new Set());
      setFeedback("");
      return;
    }
    const currentKeys = plan.edits.map(linkUpdateEditKey);
    const known = knownEditKeysRef.current;
    knownEditKeysRef.current = new Set(currentKeys);
    setSelected((previous) => {
      const next = new Set<string>();
      for (const edit of plan.edits) {
        const key = linkUpdateEditKey(edit);
        const isFrozen = !reviewing && frozenSourcePaths.has(writePathKey(edit.sourcePath));
        if (isFrozen) {
          if (known?.has(key) && previous.has(key)) next.add(key);
        } else if (!known || !known.has(key) || previous.has(key)) {
          next.add(key);
        }
      }
      return next;
    });
  }, [dialogOpen, plan, reviewing, frozenSourcePaths]);

  // 未恢复或结果不明的源被冻结后，清空其旧勾选并提示重新确认，防止沿用旧序号误改未选项。
  useEffect(() => {
    if (!dialogOpen || reviewing || !plan) {
      previousFrozenRef.current = new Set();
      return;
    }
    const newlyFrozen = new Set<string>();
    for (const key of frozenSourcePaths) {
      if (!previousFrozenRef.current.has(key)) newlyFrozen.add(key);
    }
    previousFrozenRef.current = new Set(frozenSourcePaths);
    if (newlyFrozen.size === 0) return;
    setSelected((previous) => {
      const next = new Set(previous);
      for (const edit of plan.edits) {
        if (newlyFrozen.has(writePathKey(edit.sourcePath))) next.delete(linkUpdateEditKey(edit));
      }
      return next;
    });
    setFeedback(t("linksRepair.reconfirmUnrecovered"));
  }, [dialogOpen, frozenSourcePaths, plan, reviewing, t]);

  const cancel = useCallback(() => {
    // 应用进行中不接受取消：此时磁盘写入已经开始，放弃队列只会让「已写入但已记不得」发生。
    if (applying) return;
    closeDialog();
  }, [applying, closeDialog]);

  const apply = useCallback(async () => {
    if (applying || selected.size === 0) return;
    setApplying(true);
    setFeedback("");
    try {
      const stats = await applyPlan([...selected]);
      // `null` 表示没有可应用的计划（期间队列被清空）；失败时磁盘已回滚，保留现场重试。
      if (!stats || stats.rolledBack) {
        if (!reviewing && useLinkUpdateStore.getState().frozenSourcePaths.size > 0) {
          setFeedback(t("linksRepair.reconfirmUnrecovered"));
        }
        return;
      }
      if (!reviewing || !useLinkUpdateStore.getState().lockedPlan) dismissDialog();
    } finally {
      setApplying(false);
    }
  }, [applying, applyPlan, dismissDialog, reviewing, selected, t]);

  const toggle = useCallback((key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  function startRemoval() {
    removalCommit.current = captureRetryRemoval();
    setRemoveSelected(new Map());
    setProblemKeys(new Set());
    setFeedback("");
    setRemoving(true);
    requestAnimationFrame(() => firstRowRef.current?.focus());
  }

  function exitRemoval() {
    removalCommit.current = null;
    setRemoveSelected(new Map());
    setProblemKeys(new Set());
    setFeedback("");
    setRemoving(false);
    requestAnimationFrame(() => removeEntry.current?.focus());
  }

  function remove() {
    if (!removeSelected.size || removeInProgress.current || !removalCommit.current) return;
    removeInProgress.current = true;
    const previous = document.activeElement;
    try {
      const firstIndex = edits.findIndex((edit) => removeSelected.has(linkUpdateEditKey(edit)));
      const result = removalCommit.current(removeSelected);
      const rejected = new Set(result.rejected);
      setRemoveSelected(new Map([...removeSelected].filter(([id]) => rejected.has(id))));
      setProblemKeys(rejected);
      const removed = result.removed
        ? t("linksRepair.removedCount", { count: result.removed })
        : "";
      const message = [removed, rejected.size ? t("linksRepair.removalChanged") : ""]
        .filter(Boolean)
        .join(" ");
      setFeedback(message);
      const remaining = useLinkUpdateStore.getState().lockedPlan?.edits ?? [];
      if (!remaining.length && result.removed) {
        useToastStore.getState().showToast(removed);
        dismissDialog();
        requestAnimationFrame(() => {
          if (document.activeElement !== document.body || useLinkUpdateStore.getState().dialogOpen)
            return;
          (
            document.querySelector<HTMLElement>("[data-link-retry-trigger]") ??
            document.querySelector<HTMLElement>(".cm-content")
          )?.focus();
        });
      } else {
        removalFocus.current = { index: firstIndex, rejected: result.rejected, previous };
      }
    } finally {
      if (!removalFocus.current) removeInProgress.current = false;
    }
  }

  return (
    <Dialog
      open={dialogOpen}
      onClose={cancel}
      initialFocus={firstRowRef}
      // 层叠：低于全局 Toast（z-[80]），高于编辑器与图谱（z-0/z-6），
      // 于是「已修复…[撤销]」不会被自己的遮罩压住。
      className="fixed inset-0 z-[60]"
    >
      <DialogBackdrop className="fixed inset-0 bg-[rgba(18,16,14,0.18)]" />
      <div className="fixed inset-0 grid place-items-center p-4">
        <DialogPanel
          data-link-update-dialog=""
          aria-busy={applying || undefined}
          onKeyDown={(event) => {
            if (event.key === "Escape" && removing) {
              event.preventDefault();
              event.stopPropagation();
              exitRemoval();
            }
          }}
          className="ink-glass-surface ink-pop-in flex max-h-[min(72vh,640px)] w-[min(620px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border-0 p-5"
        >
          <DialogTitle className="m-0 text-[15px] font-semibold leading-[1.4] text-[var(--theme-title)]">
            {t(
              removing
                ? "linksRepair.removalTitle"
                : reviewing
                  ? "linksRepair.retryTitle"
                  : "linksRepair.title",
            )}
          </DialogTitle>
          <DialogDescription className="mb-3 mt-2 text-[13px] leading-[1.55] text-[var(--theme-muted)]">
            {t(removing ? "linksRepair.removalDescription" : "linksRepair.description")}
          </DialogDescription>

          {edits.length === 0 ? (
            <p
              data-link-update-empty=""
              className="m-0 rounded-lg border border-[var(--theme-hairline)] bg-[var(--theme-surface)]/80 px-3 py-6 text-center text-[13px] text-[var(--theme-muted)]"
            >
              {t("linksRepair.empty")}
            </p>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-[var(--theme-hairline)] bg-[var(--theme-surface)]/80">
              {groups.map((group) => (
                <section
                  key={group.path}
                  data-link-update-group={group.path}
                  className="border-b border-[var(--theme-hairline)] last:border-b-0"
                >
                  <header className="flex items-baseline justify-between gap-3 bg-[var(--theme-control-hover)] px-3 py-1.5">
                    <span
                      title={group.path}
                      className="min-w-0 truncate text-[12px] font-medium text-[var(--theme-control-text)]"
                    >
                      {documentLabel(group.path, workspaceRoot)}
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--theme-muted)]">
                      {t("linksRepair.groupCount", { total: group.edits.length })}
                    </span>
                  </header>
                  {group.edits.map((edit, index) => {
                    const key = linkUpdateEditKey(edit);
                    const sourceLocked =
                      reviewing && documentEditLock.isFileLocked(edit.sourcePath);
                    const sourceFrozen =
                      !reviewing && frozenSourcePaths.has(writePathKey(edit.sourcePath));
                    const lastStatus = reviewing ? retryStatuses.get(key) : undefined;
                    // Keep the selection identity when a retry moves the range.
                    const rowId = JSON.stringify(key);
                    const isFirstRow = groups[0] === group && index === 0;
                    return (
                      <label
                        key={key}
                        data-link-update-row={rowId}
                        className="flex cursor-pointer items-start gap-2 px-3 py-1.5 text-[13px] leading-[1.5] hover:bg-[var(--theme-control-hover)]"
                      >
                        <input
                          ref={(node) => {
                            if (isFirstRow) firstRowRef.current = node;
                            if (node) rowRefs.current.set(key, node);
                            else rowRefs.current.delete(key);
                          }}
                          type="checkbox"
                          className="mt-[3px] size-3.5 shrink-0 accent-[var(--theme-primary)]"
                          checked={removing ? removeSelected.has(key) : selected.has(key)}
                          aria-invalid={(removing && problemKeys.has(key)) || undefined}
                          disabled={applying}
                          onChange={() => {
                            if (!removing) toggle(key);
                            else
                              setRemoveSelected((previous) => {
                                const next = new Map(previous);
                                if (next.has(key)) next.delete(key);
                                else next.set(key, edit);
                                return next;
                              });
                          }}
                        />
                        <span className="w-14 shrink-0 text-[11px] leading-[1.6] tabular-nums text-[var(--theme-muted)]">
                          {edit.line === null
                            ? UNKNOWN_LINE
                            : t("linksRepair.line", { line: edit.line })}
                        </span>
                        <span className="min-w-0 flex-1 break-all font-mono text-[12px] text-[var(--theme-text)]">
                          <span className="text-[var(--theme-muted)] line-through decoration-[var(--theme-muted)]/60">
                            {edit.rawTarget}
                          </span>
                          {" → "}
                          <span className="text-[var(--theme-primary)]">{edit.newRawTarget}</span>
                          {sourceLocked ? (
                            <span className="block font-sans text-[var(--theme-muted)]">
                              {t("linksRepair.retryStatus.locked")}
                            </span>
                          ) : null}
                          {sourceFrozen ? (
                            <span className="block font-sans text-[var(--theme-muted)]">
                              {t("linksRepair.unrecoveredFrozen")}
                            </span>
                          ) : null}
                          {lastStatus && lastStatus !== "locked" && lastStatus !== "compliant" ? (
                            <span className="block font-sans text-[var(--theme-muted)]">
                              {t(`linksRepair.retryStatus.${lastStatus}`)}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </section>
              ))}
            </div>
          )}

          {feedback ? (
            <p role="status" className="mt-2 text-[12px] text-[var(--theme-muted)]">
              {feedback}
            </p>
          ) : null}
          <footer
            className="mt-4 flex flex-wrap items-center justify-between gap-3"
            onPointerDownCapture={(event) => {
              // WebKit can clear the row focus on the second press, even after
              // React has disabled this button. Click and keyboard activation still work.
              if (removing && event.target === removeButton.current) event.preventDefault();
            }}
          >
            {reviewing && !removing ? (
              <button
                type="button"
                ref={removeEntry}
                className={dialogButtonClassName}
                onClick={startRemoval}
                disabled={applying}
              >
                {t("linksRepair.removalEntry")}
              </button>
            ) : (
              <span className="text-[12px] text-[var(--theme-muted)]" aria-live="polite">
                {t("linksRepair.selectedCount", {
                  selected: removing ? removeSelected.size : selected.size,
                  total: edits.length,
                })}
              </span>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                data-link-update-cancel=""
                className={dialogButtonClassName}
                onClick={removing ? exitRemoval : cancel}
                disabled={applying}
              >
                {t(!removing && reviewing ? "linksRepair.closeRetry" : "linksRepair.cancel")}
              </button>
              <button
                type="button"
                ref={removeButton}
                data-link-update-apply={removing ? undefined : ""}
                className={primaryDialogButtonClassName}
                onClick={(event) => {
                  if (!removing) void apply();
                  else if (event.detail < 2) remove();
                }}
                disabled={applying || (removing ? removeSelected.size === 0 : selected.size === 0)}
              >
                {removing
                  ? t("linksRepair.removeSelected", { count: removeSelected.size })
                  : t(reviewing ? "linksRepair.repairSelected" : "linksRepair.apply")}
              </button>
            </div>
          </footer>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

/** 按源文档分组：编辑已在计划层按 `(sourcePath, range.from)` 排好序，这里只做切分。 */
function groupEditsByDocument(plan: LinkUpdatePlan): LinkUpdateGroup[] {
  const groups: { path: string; edits: LinkUpdateEdit[] }[] = [];
  for (const edit of plan.edits) {
    const last = groups.at(-1);
    if (last && last.path === edit.sourcePath) last.edits.push(edit);
    else groups.push({ path: edit.sourcePath, edits: [edit] });
  }
  return groups;
}

/** 分组标题：工作区内的文档显示相对路径，其余退回文件名。 */
function documentLabel(path: string, workspaceRoot: string | null): string {
  if (workspaceRoot && isSameOrChildPath(path, workspaceRoot)) {
    const relative = relativePathFromRoot(workspaceRoot, path);
    if (relative.length > 0) return relative;
  }
  return basename(path);
}
