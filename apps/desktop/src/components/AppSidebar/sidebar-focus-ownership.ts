export type SidebarFocusOwner = () => boolean;

/**
 * Observe an individual handoff until it settles. Holding the same active element
 * again after visiting another control does not renew an earlier handoff.
 */
export function captureSidebarFocusOwner(
  origin: Element | null = document.activeElement,
  allowTarget?: (target: Node) => boolean,
): { readonly ownsFocus: SidebarFocusOwner; readonly release: () => void } {
  const lifetime = new AbortController();
  const release = () => lifetime.abort();
  const moved = (event: Event) => {
    if (event.target instanceof Node && allowTarget?.(event.target)) return;
    release();
  };
  const options = { capture: true, signal: lifetime.signal };
  document.addEventListener("focusin", moved, options);
  document.addEventListener("pointerdown", moved, options);

  return {
    ownsFocus: () => {
      if (lifetime.signal.aborted) return false;
      const active = document.activeElement;
      return (
        active === origin ||
        (active === document.body && !origin?.isConnected) ||
        (!!active && !!allowTarget?.(active))
      );
    },
    release,
  };
}
