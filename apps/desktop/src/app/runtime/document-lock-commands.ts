import type { CommandContext, FeatureDescriptor } from "@md-editor/core";

export const LOCK_DOCUMENT = "file.lockEditing";
export const UNLOCK_DOCUMENT = "file.unlockEditing";

export interface DocumentLockCommandActions {
  readonly setDocumentEditLocked?: (locked: boolean) => Promise<boolean>;
}

function editLockAction(context: CommandContext) {
  return (context.actions as DocumentLockCommandActions | undefined)?.setDocumentEditLocked;
}

export function createDocumentLockCommands(): FeatureDescriptor {
  return {
    id: "desktop.document-edit-lock",
    title: "Document edit lock",
    setup({ commands }) {
      for (const locked of [true, false]) {
        commands.register({
          id: locked ? LOCK_DOCUMENT : UNLOCK_DOCUMENT,
          title: locked ? "Lock editing" : "Unlock editing",
          group: "文件",
          placement: ["command-palette"],
          keywords: ["lock", "read-only", "锁定", "解锁", "只读"],
          when: (context) =>
            !!editLockAction(context) &&
            Boolean(context.document.getEditSignal?.()?.aborted) !== locked,
          run: (context) => editLockAction(context)?.(locked) ?? false,
        });
      }
    },
  };
}
