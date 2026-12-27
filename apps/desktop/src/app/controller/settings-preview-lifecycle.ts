import type { AppThemeSettings, EditorDisplaySettings } from "../settings/app-settings";

interface PreviewChannel<T> {
  readonly publish: (value: T) => Promise<void>;
  readonly clear: () => Promise<void>;
}

type DraftPreviewChannels = {
  theme: PreviewChannel<AppThemeSettings>;
  editor: PreviewChannel<EditorDisplaySettings>;
};

/** Retired senders keep their identity until their channel's end is acknowledged. */
export function createSettingsPreviewLifecycle(createChannels: () => DraftPreviewChannels) {
  let active: DraftPreviewChannels | null = null;
  const activeClears = new Set<() => Promise<void>>();
  const pending = new Set<() => Promise<void>>();
  let inFlight: Promise<void> | undefined;

  function start(clearUnused = true) {
    if (active) return;
    active = createChannels();
    if (clearUnused) {
      for (const channel of Object.values(active)) activeClears.add(channel.clear);
    }
  }

  function drainBatch() {
    if (inFlight) return inFlight;
    inFlight = Promise.allSettled(
      [...pending].map(async (clear) => {
        await clear();
        pending.delete(clear);
      }),
    )
      .then((results) => {
        const errors = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) {
          throw new AggregateError(
            errors,
            errors
              .map((error) => (error instanceof Error ? error.message : String(error)))
              .join("；"),
          );
        }
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }

  return {
    get isEditing() {
      return active !== null;
    },
    start,
    publish<Key extends keyof DraftPreviewChannels>(
      key: Key,
      value: Parameters<DraftPreviewChannels[Key]["publish"]>[0],
    ) {
      const channel = active?.[key] as PreviewChannel<typeof value> | undefined;
      if (!channel) return undefined;
      activeClears.add(channel.clear);
      return channel.publish(value);
    },
    async clear() {
      active = null;
      for (const clear of activeClears) pending.add(clear);
      activeClears.clear();
      while (pending.size) await drainBatch();
    },
    async finishForReopen(isCurrent: () => boolean) {
      // A reopen joining an existing failed close gets one attempt of its own.
      await inFlight?.catch(() => undefined);
      while (isCurrent() && pending.size) await drainBatch();
    },
  };
}
