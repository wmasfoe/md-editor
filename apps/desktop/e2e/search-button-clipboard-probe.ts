import type { Page } from "@playwright/test";

/** Capture unexpected browser clipboard defaults without accessing the host clipboard. */
export async function installClipboardProbe(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { buttonProbe: { keys: unknown[]; clipboard: unknown[] } };
    const probe = (w.buttonProbe = { keys: [], clipboard: [] });
    let lastKey: { key: string; repeat: boolean } | null = null;
    document.addEventListener(
      "keydown",
      (event) => {
        lastKey = { key: event.key, repeat: event.repeat };
        const entry = {
          event,
          targetInEditor:
            event.target instanceof Node &&
            Boolean(document.querySelector(".cm-content")?.contains(event.target)),
          active: document.activeElement?.tagName,
        };
        probe.keys.push(entry);
      },
      true,
    );
    for (const type of ["cut", "copy"])
      document.addEventListener(
        type,
        (event) => {
          probe.clipboard.push({
            type: event.type,
            isTrusted: event.isTrusted,
            targetInEditor:
              event.target instanceof Node &&
              Boolean(document.querySelector(".cm-content")?.contains(event.target)),
            active: document.activeElement?.tagName,
            defaultPreventedBefore: event.defaultPrevented,
            key: lastKey?.key,
            repeat: lastKey?.repeat,
          });
          event.preventDefault();
        },
        true,
      );
  });
}

export async function clipboardProbe(page: Page) {
  return page.evaluate(() => {
    const probe = (
      window as unknown as {
        buttonProbe: {
          keys: Array<{ event: KeyboardEvent; targetInEditor: boolean; active?: string }>;
          clipboard: unknown[];
        };
      }
    ).buttonProbe;
    // Playwright reads the retained native events only after key dispatch has finished.
    return {
      clipboard: probe.clipboard,
      keys: probe.keys.map(({ event, targetInEditor, active }) => ({
        key: event.key,
        repeat: event.repeat,
        isTrusted: event.isTrusted,
        defaultPrevented: event.defaultPrevented,
        targetInEditor,
        active,
      })),
    };
  });
}
