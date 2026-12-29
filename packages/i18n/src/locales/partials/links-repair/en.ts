import type { TranslationSchema } from "../../zh";

export const linksRepairEn: TranslationSchema["linksRepair"] = {
  lockedResult: "Skipped {{edits}} links in {{documents}} locked documents.",
  alreadyCompliant: "{{count}} links already point to their destinations.",
  retryLocked: "View link repairs to retry",
  retryTitle: "Link repairs to retry",
  removalEntry: "Remove from retry list…",
  removalTitle: "Remove from retry list",
  removalDescription:
    "This clears reminders only. Document text, files, and undo history stay as they are.",
  removeSelected: "Remove {{count}}",
  removedCount: "Removed {{count}} from the retry list.",
  removalChanged: "Some entries changed. Select them again to confirm.",
  closeRetry: "Close",
  repairSelected: "Repair selected",
  retryStatus: {
    compliant: "Already points to target",
    edited: "Edited by you",
    unverified: "Target or reference unverified",
    locked: "Source is locked",
    temporary: "Temporarily unavailable",
  },
  undoRecent: "Undo latest link repair",
  undoFailed: "Could not undo link repairs in {{documents}} documents. Try again.",
  title: "These links need updating",
  description:
    "The files these links point to have moved or been renamed. Pick the addresses to rewrite and apply them in one step; you can undo it at any time and file locations are never rolled back.",
  toast: "{{edits}} link(s) in {{documents}} document(s) can be repaired",
  action: "Review and repair links",
  empty: "No links can be repaired safely",
  groupCount: "{{total}} link(s)",
  line: "Line {{line}}",
  selectedCount: "{{selected}} of {{total}} selected",
  apply: "Apply",
  cancel: "Cancel",
  applied: "Fixed {{fixed}} link(s)",
  undo: "Undo",
  result:
    "Fixed {{fixed}}; {{dropped}} no longer valid or already edited; {{stale}} in the open document were not applied",
  undoDirtyDraft: "{{documents}} documents have unsaved edits. Save or close them before retrying.",
  undoRemaining: "{{batches}} batches remain. The latest has {{documents}} documents to undo.",
  undoConflict: "{{conflicts}} document(s) changed since then and were not reverted",
  unrecoveredDiskChanges:
    "{{documents}} document(s) may still have unrecovered disk changes. Previous selections are frozen for reconfirmation.",
  reconfirmUnrecovered:
    "Some documents may still have unrecovered disk changes and cannot reuse previous selections. Review the files and reconfirm.",
  unrecoveredFrozen:
    "Unrecovered disk changes may remain; previous selection frozen for reconfirmation",
  indexUnavailable:
    "The reference index failed to refresh, so one link repair could not be calculated",
  indexTooSlow:
    "The reference index is taking too long to refresh, so one link repair could not be calculated yet",
  retry: "Retry",
};
