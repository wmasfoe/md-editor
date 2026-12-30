import { listen, type EventCallback } from "@tauri-apps/api/event";
import type { StyleExclusionsDocument, StyleProfileDocument } from "@md-editor/ai/style";
import { safeUnlisten } from "../../../desktop/safe-unlisten";
import {
  STYLE_EXCLUSIONS_CHANGED_EVENT,
  STYLE_PROFILE_CHANGED_EVENT,
} from "./style-learning-events";
import { useStyleLearningStore } from "./style-learning-store";

/** 注销前到达的回调与迟到的注销函数也遵守同一生命周期。 */
export function listenToStyleEvent<T>(name: string, callback: EventCallback<T>): () => void {
  let disposed = false;
  const registration = listen<T>(name, (event) => {
    if (!disposed) callback(event);
  }).catch(() => undefined);
  return () => {
    disposed = true;
    void registration.then(safeUnlisten);
  };
}

export function listenToStyleLearningData(onProfileCleared: () => void) {
  const unlistenProfile = listenToStyleEvent<StyleProfileDocument | null>(
    STYLE_PROFILE_CHANGED_EVENT,
    ({ payload }) => {
      const { profile, setProfile } = useStyleLearningStore.getState();
      if (!payload || (profile && payload.epoch !== profile.epoch)) onProfileCleared();
      setProfile(payload);
    },
  );
  const unlistenExclusions = listenToStyleEvent<StyleExclusionsDocument>(
    STYLE_EXCLUSIONS_CHANGED_EVENT,
    ({ payload }) => useStyleLearningStore.getState().setExclusions(payload),
  );
  return () => {
    unlistenProfile();
    unlistenExclusions();
  };
}
