// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasVisibleDialog,
  isDialogVisible,
  watchVisibleDialogs,
} from "../../src/dictation/blocking-dialogs";

function createDialog(options: { visible?: boolean } = {}): HTMLElement {
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.textContent = "Dialog";
  let enabled = options.visible ?? true;
  const measurable = () =>
    enabled &&
    !dialog.hidden &&
    dialog.closest("[hidden]") === null &&
    dialog.style.display !== "none" &&
    dialog.style.visibility !== "hidden";
  Object.defineProperty(dialog, "getClientRects", {
    configurable: true,
    value: () => (measurable() ? [{ width: 200, height: 120 }] : []),
  });
  Object.defineProperty(dialog, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: 10,
      y: 10,
      top: 10,
      left: 10,
      right: measurable() ? 210 : 10,
      bottom: measurable() ? 130 : 10,
      width: measurable() ? 200 : 0,
      height: measurable() ? 120 : 0,
      toJSON() {
        return this;
      },
    }),
  });
  (dialog as unknown as { setMeasurable: (value: boolean) => void }).setMeasurable = (
    value: boolean,
  ) => {
    enabled = value;
  };
  return dialog;
}

async function flushMutations(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("dialog visibility checks", () => {
  it("ignores hidden dialogs and treats visible ones as blockers", () => {
    const hiddenDisplay = createDialog();
    hiddenDisplay.style.display = "none";
    document.body.append(hiddenDisplay);
    expect(isDialogVisible(hiddenDisplay)).toBe(false);
    expect(hasVisibleDialog()).toBe(false);

    hiddenDisplay.style.display = "block";
    expect(isDialogVisible(hiddenDisplay)).toBe(true);
    expect(hasVisibleDialog()).toBe(true);

    const hiddenAttribute = createDialog();
    hiddenAttribute.hidden = true;
    document.body.append(hiddenAttribute);
    expect(isDialogVisible(hiddenAttribute)).toBe(false);
    expect(hasVisibleDialog()).toBe(true); // display dialog is still visible

    hiddenDisplay.style.display = "none";
    expect(hasVisibleDialog()).toBe(false);
  });

  it("ignores hidden dialogs inside hidden ancestors", () => {
    const wrapper = document.createElement("div");
    wrapper.hidden = true;
    const dialog = createDialog();
    wrapper.append(dialog);
    document.body.append(wrapper);
    expect(isDialogVisible(dialog)).toBe(false);
  });
});

describe("watchVisibleDialogs", () => {
  it("detects existing hidden dialogs becoming visible via style or hidden attribute", async () => {
    const dialog = createDialog();
    dialog.style.display = "none";
    document.body.append(dialog);
    const onVisible = vi.fn();
    const stop = watchVisibleDialogs(onVisible);
    expect(onVisible).not.toHaveBeenCalled();

    (dialog as unknown as { setMeasurable: (value: boolean) => void }).setMeasurable(true);
    dialog.style.display = "block";
    await flushMutations();
    expect(onVisible).toHaveBeenCalledTimes(1);

    onVisible.mockClear();
    dialog.hidden = true;
    await flushMutations();
    expect(onVisible).not.toHaveBeenCalled();
    dialog.hidden = false;
    await flushMutations();
    expect(onVisible).toHaveBeenCalledTimes(1);
    stop();
  });

  it("detects newly added visible dialogs and ignores preview-only mutations", async () => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-dictation-overlay-root", "");
    const preview = document.createElement("div");
    preview.setAttribute("data-testid", "dictation-preview");
    overlay.append(preview);
    document.body.append(overlay);
    const querySpy = vi.spyOn(document, "querySelectorAll");
    const onVisible = vi.fn();
    const stop = watchVisibleDialogs(onVisible);
    expect(querySpy).toHaveBeenCalledTimes(1);

    // High-frequency preview updates inside the overlay must not trigger a
    // full-document dialog query or cancellation.
    for (let index = 0; index < 20; index += 1) {
      const span = document.createElement("span");
      span.textContent = `line ${index}`;
      preview.append(span);
    }
    await flushMutations();
    expect(onVisible).not.toHaveBeenCalled();
    expect(querySpy).toHaveBeenCalledTimes(1);

    const dialog = createDialog();
    document.body.append(dialog);
    await flushMutations();
    expect(onVisible).toHaveBeenCalledTimes(1);
    expect(querySpy).toHaveBeenCalledTimes(1);
    stop();
    querySpy.mockRestore();
  });

  it("detects dialogs present and already visible on start, and stops after cleanup", async () => {
    const dialog = createDialog();
    document.body.append(dialog);
    const onVisible = vi.fn();
    const stop = watchVisibleDialogs(onVisible);
    expect(onVisible).toHaveBeenCalledTimes(1);
    stop();
    (dialog as unknown as { setMeasurable: (value: boolean) => void }).setMeasurable(true);
    dialog.style.display = "none";
    dialog.style.display = "block";
    await flushMutations();
    expect(onVisible).toHaveBeenCalledTimes(1);
  });
});
