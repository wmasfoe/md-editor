import type { SuggestionLabels } from "@md-editor/editor";

type UtoolsSuggestionLabelKey =
  | "editor.suggestion.accept"
  | "editor.suggestion.dismiss"
  | "editor.suggestion.viewportAbove"
  | "editor.suggestion.viewportBelow"
  | "editor.suggestion.viewportLocate";

/**
 * Build host-localized suggestion chrome labels from i18n.
 *
 * The editor ships English fallbacks only; hosts own user-facing copy so the
 * viewport cue and inline badge follow the active UI language.
 */
export function createUtoolsSuggestionLabels(
  t: (key: UtoolsSuggestionLabelKey) => string,
): SuggestionLabels {
  return {
    accept: t("editor.suggestion.accept"),
    dismiss: t("editor.suggestion.dismiss"),
    viewportAbove: t("editor.suggestion.viewportAbove"),
    viewportBelow: t("editor.suggestion.viewportBelow"),
    viewportLocate: t("editor.suggestion.viewportLocate"),
  };
}
