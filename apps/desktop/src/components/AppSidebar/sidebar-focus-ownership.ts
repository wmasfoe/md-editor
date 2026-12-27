export type SidebarFocusOwner = () => boolean;

/**
 * Observe an individual handoff until it settles. Holding the same active element
 * again after visiting another control does not renew an earlier handoff.
 */
export function captureSidebarFocusOwner(
  origin: Element | null = document.activeElement,
  allowTarget?: (target: Node, event?: Event) => boolean,
  onLost?: () => void,
): { readonly ownsFocus: SidebarFocusOwner; readonly release: () => void } {
  const lifetime = new AbortController();
  let delegatedFocus: Node | null = null;
  const release = () => lifetime.abort();
  const moved = (event: Event) => {
    if (event.target instanceof Node && allowTarget?.(event.target, event)) {
      if (event.type === "focusin") delegatedFocus = event.target;
      return;
    }
    release();
    onLost?.();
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
        (active === document.body &&
          (!origin?.isConnected || delegatedFocus?.isConnected === false)) ||
        (!!active && !!allowTarget?.(active))
      );
    },
    release,
  };
}
