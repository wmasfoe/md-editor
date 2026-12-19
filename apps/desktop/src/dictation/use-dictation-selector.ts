/**
 * @fileoverview Selector subscription helper for the external dictation store.
 * Level/partial updates re-render only the preview subscriber; the title-bar
 * control subscribes to the small slice it actually displays.
 */
import { useRef, useSyncExternalStore } from "react";
import type { DictationController, DictationViewState } from "./controller.ts";

export function useDictationSelector<T>(
  controller: DictationController,
  selector: (state: DictationViewState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ readonly state: DictationViewState; readonly value: T } | null>(null);
  const getSnapshot = (): T => {
    const state = controller.getState();
    if (cache.current && cache.current.state === state) return cache.current.value;
    const value = selector(state);
    if (cache.current && isEqual(cache.current.value, value)) {
      cache.current = { state, value: cache.current.value };
      return cache.current.value;
    }
    cache.current = { state, value };
    return value;
  };
  return useSyncExternalStore(controller.subscribe, getSnapshot, getSnapshot);
}
