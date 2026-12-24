/**
 * @file wysiwyg/view/suggestion-widgets.ts
 * @description
 * Inline suggestion DOM widgets: ghost text, diff addition and action badges.
 */
import { WidgetType, type EditorView } from "@codemirror/view";
import { resolveSuggestionLabels, type SuggestionLabels } from "./suggestion-model.ts";

const areLabelsEq = (a?: SuggestionLabels, b?: SuggestionLabels): boolean =>
  a === b ||
  (a?.accept === b?.accept &&
    a?.dismiss === b?.dismiss &&
    a?.tabKey === b?.tabKey &&
    a?.escKey === b?.escKey &&
    a?.viewportAbove === b?.viewportAbove &&
    a?.viewportBelow === b?.viewportBelow &&
    a?.viewportLocate === b?.viewportLocate);

export function createSuggestionBadge(
  doc: Document,
  labels: SuggestionLabels,
  step = "",
  badge?: string,
): HTMLElement {
  const resolved = resolveSuggestionLabels(labels);
  const element = doc.createElement("span");
  element.className = "cm-md-ai-badge";
  element.setAttribute("aria-hidden", "true");
  const actions = `${resolved.tabKey} ${resolved.accept}${step} · ${resolved.escKey} ${resolved.dismiss}`;
  const badgeLabel = badge?.trim() ?? "";
  if (badgeLabel) {
    element.dataset.badge = badgeLabel;
  }
  element.textContent = badgeLabel ? `${badgeLabel} · ${actions}` : actions;
  return element;
}

export class GhostTextWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly labels?: SuggestionLabels,
  ) {
    super();
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text && areLabelsEq(other.labels, this.labels);
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view?.dom?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc) return null as never;
    const span = doc.createElement("span");
    span.className = "cm-md-ai-ghost-text";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text;
    span.append(createSuggestionBadge(doc, this.labels ?? {}));
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export class DiffAdditionWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly options: {
      readonly isActive: boolean;
      readonly stepLabel?: string;
      readonly labels?: SuggestionLabels;
      readonly badge?: string;
    } = {
      isActive: true,
    },
  ) {
    super();
  }

  eq(other: DiffAdditionWidget): boolean {
    return (
      other.text === this.text &&
      other.options.isActive === this.options.isActive &&
      other.options.stepLabel === this.options.stepLabel &&
      other.options.badge === this.options.badge &&
      areLabelsEq(other.options.labels, this.options.labels)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view?.dom?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc) return null as never;
    const span = doc.createElement("span");
    span.className = this.options.isActive
      ? "cm-md-ai-diff-added"
      : "cm-md-ai-diff-added cm-md-ai-diff-pending";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text;
    if (this.options.isActive) {
      span.append(
        createSuggestionBadge(
          doc,
          this.options.labels ?? {},
          this.options.stepLabel || "",
          this.options.badge,
        ),
      );
    }
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
