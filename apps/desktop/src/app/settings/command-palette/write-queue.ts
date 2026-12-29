import { applyCommandPin } from "./normalize.ts";
import type { CommandPinChange } from "./types.ts";

type PersistPins = (change?: CommandPinChange) => Promise<readonly string[]>;

export function createCommandPinWriter(persist: PersistPins) {
  let confirmed: readonly string[] = [];
  const pending: CommandPinChange[] = [];
  const visible = () => pending.reduce(applyCommandPin, confirmed);

  return {
    hydrate(ids: readonly string[]) {
      if (pending.length === 0) confirmed = ids;
    },
    toggle(commandId: string, publish: (ids: readonly string[]) => void, onFailure: () => void) {
      const id = commandId.trim();
      if (!id) return;
      pending.push({ commandId: id, pinned: !visible().includes(id) });
      publish(visible());
      if (pending.length > 1) return;

      void (async () => {
        for (let change = pending[0]; change; change = pending[0]) {
          let failed = false;
          try {
            confirmed = await persist(change);
          } catch {
            failed = true;
            // The write may have succeeded before a reply was lost. Read before rolling back.
            const recovered = await persist().catch(() => undefined);
            if (recovered) {
              confirmed = recovered;
              failed = recovered.includes(change.commandId) !== change.pinned;
            }
          }
          pending.shift();
          // Replay later choices on top of the receipt, even when an earlier write failed.
          publish(visible());
          if (failed) onFailure();
        }
      })();
    },
  };
}
