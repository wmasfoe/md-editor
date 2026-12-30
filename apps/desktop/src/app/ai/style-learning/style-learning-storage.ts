import { invoke } from "@tauri-apps/api/core";
import type { StyleProfileDocument } from "@md-editor/ai/style";

export type StyleDocumentKind = "profile" | "exclusions";

export async function loadStyleLearningDocument<T>(kind: StyleDocumentKind): Promise<T | null> {
  const document = await invoke<T | null>("load_style_learning_document", { kind });
  return document ?? null;
}

// The default settings page checks for saved data without loading the style host.
export function loadStyleProfile(): Promise<StyleProfileDocument | null> {
  return loadStyleLearningDocument<StyleProfileDocument>("profile");
}
