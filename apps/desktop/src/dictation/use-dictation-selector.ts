/**
 * @fileoverview Selector subscription helper for the external dictation store.
 *
 * Level/partial updates re-render only the preview subscriber; the title-bar
 * control subscribes to the small slice it actually displays. Ref updates and
 * subscriptions happen in effects, never during render.
 */
import { useEffect, useRef, useState } from "react";
import type { DictationController, DictationViewState } from "./controller.ts";

export function useDictationSelector<T>(
  controller: DictationController,
  selector: (state: DictationViewState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const [value, setValue] = useState<T>(() => selector(controller.getState()));
  const selectorRef = useRef(selector);
  const equalityRef = useRef(isEqual);

  useEffect(() => {
    selectorRef.current = selector;
    equalityRef.current = isEqual;
  });

  useEffect(() => {
    const update = () => {
      const next = selectorRef.current(controller.getState());
      setValue((previous) => (equalityRef.current(previous, next) ? previous : next));
    };
    update();
    return controller.subscribe(update);
  }, [controller]);

  return value;
}
