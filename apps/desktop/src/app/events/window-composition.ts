/** Tracks browser IME sessions over the window's lifetime, including native inputs. */
export function bindWindowComposition() {
  const owner = window;
  let target: EventTarget | null = null;
  const start = (event: Event) => {
    target = event.target;
  };
  const clear = (event: Event) => {
    if (event.target === target || event.target === owner) target = null;
  };
  owner.addEventListener("compositionstart", start, true);
  owner.addEventListener("compositionend", clear, true);
  owner.addEventListener("blur", clear, true);
  return {
    isComposing: (candidate: EventTarget | null) => target !== null && candidate === target,
    dispose() {
      owner.removeEventListener("compositionstart", start, true);
      owner.removeEventListener("compositionend", clear, true);
      owner.removeEventListener("blur", clear, true);
      target = null;
    },
  };
}
