import { keymap, WidgetType, type EditorView } from "@codemirror/view";
import type { FrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import type { EditorMessageTranslator } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { createPropertyHistoryHandler } from "../editing/property-editing.ts";

const DEFAULT_LABELS = {
  title: "Properties",
  source: "Edit YAML source",
  viewSource: "View YAML source",
  empty: "No simple properties to edit. See the YAML source below.",
  emptyValue: "Empty",
  save: "Save",
  cancel: "Cancel",
  invalid: "Enter a valid value of the same YAML type.",
  stale: "The document changed. Reopen this property to edit it.",
  unavailable: "This property cannot be edited right now.",
  loadError: "Properties could not be opened. See the YAML source below.",
};

export type FrontmatterPropertyLabels = typeof DEFAULT_LABELS;

export function frontmatterPropertyLabels(
  translate: EditorMessageTranslator | undefined,
): FrontmatterPropertyLabels {
  if (!translate) return DEFAULT_LABELS;
  const labels = { ...DEFAULT_LABELS };
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    labels[key] = translate(`editor.frontmatter.${key}`, DEFAULT_LABELS[key]);
  }
  return labels;
}

interface PanelValue {
  readonly frontmatter: FrontmatterSourceRange;
  readonly readOnly: boolean;
  readonly labels: FrontmatterPropertyLabels;
}

// CodeMirror can reuse the DOM with a new WidgetType instance. Keep the updater
// with that DOM so the disclosure stays open and the callback is collected with it.
const panels = new WeakMap<HTMLElement, (value: PanelValue) => void>();

export class FrontmatterPropertiesWidget extends WidgetType {
  constructor(readonly value: PanelValue) {
    super();
  }

  eq(other: FrontmatterPropertiesWidget): boolean {
    return (
      this.value.frontmatter.raw === other.value.frontmatter.raw &&
      this.value.readOnly === other.value.readOnly &&
      Object.keys(this.value.labels).every((key) => {
        const label = key as keyof FrontmatterPropertyLabels;
        return this.value.labels[label] === other.value.labels[label];
      })
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const details = doc.createElement("details");
    details.className = "cm-md-frontmatter-properties";
    const summary = doc.createElement("summary");
    summary.tabIndex = -1;
    summary.setAttribute("aria-keyshortcuts", "Alt+Enter");
    const body = doc.createElement("div");
    body.className = "cm-md-frontmatter-properties__body";
    details.append(summary, body);
    let value = this.value;
    let request = 0;

    async function render(): Promise<void> {
      const current = ++request;
      if (!details.open) {
        body.removeAttribute("aria-busy");
        body.replaceChildren();
        view.requestMeasure();
        return;
      }
      body.setAttribute("aria-busy", "true");
      let children: readonly HTMLElement[];
      try {
        // Loading the semantic YAML parser is only needed when the user opens Properties.
        const { renderFrontmatterProperties } = await import("./frontmatter-properties-panel.ts");
        if (request !== current || !details.open || !view.dom.contains(details)) return;
        children = renderFrontmatterProperties(
          view,
          value.frontmatter,
          value.labels,
          value.readOnly,
        );
      } catch {
        if (request !== current || !details.open || !view.dom.contains(details)) return;
        const message = doc.createElement("p");
        message.setAttribute("role", "status");
        message.textContent = value.labels.loadError;
        children = [message];
      }
      const focused = doc.activeElement;
      const focusKey = focused?.closest<HTMLElement>("[data-property-key]")?.dataset.propertyKey;
      const restoreFocus = body.contains(focused);
      body.replaceChildren(...children);
      body.removeAttribute("aria-busy");
      if (restoreFocus) {
        const newRow = children.find((row) => row.dataset.propertyKey === focusKey);
        (newRow?.querySelector<HTMLButtonElement>("button") ?? summary).focus();
      }
      view.requestMeasure();
    }

    summary.textContent = value.labels.title;
    const handleHistory = createPropertyHistoryHandler(view, details);
    details.addEventListener("toggle", () => void render());
    details.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229 || handleHistory(event)) return;
      if (event.key === "Tab") {
        // Property controls stay outside the editor's global Tab order. Once inside
        // the panel, Tab walks its controls and returns to the editor at either end.
        event.preventDefault();
        event.stopPropagation();
        const fields = details.open
          ? [...body.querySelectorAll<HTMLElement>("button, input")].filter(
              (field) => !field.closest("[hidden]"),
            )
          : [];
        const controls = [summary, ...fields];
        const index = controls.findIndex((control) => control === doc.activeElement);
        const next = controls[index + (event.shiftKey ? -1 : 1)];
        if (next) next.focus();
        else view.focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (details.open) {
          details.open = false;
          summary.focus();
        } else view.focus();
      }
    });
    panels.set(details, (next) => {
      value = next;
      summary.textContent = next.labels.title;
      if (details.open) void render();
    });
    return details;
  }

  updateDOM(dom: HTMLElement): boolean {
    const update = panels.get(dom);
    update?.(this.value);
    return update !== undefined;
  }
}

export const frontmatterPropertiesKeymap = keymap.of([
  {
    key: "Alt-Enter",
    run(view) {
      if (view.compositionStarted) return false;
      const { main } = view.state.selection;
      const frontmatter = view.state
        .field(markdownRangeIndexField, false)
        ?.byKind("frontmatter")[0];
      if (!main.empty || !frontmatter || main.head > frontmatter.fullRange.to) return false;
      const summary = view.contentDOM.querySelector<HTMLElement>(
        ".cm-md-frontmatter-properties > summary",
      );
      if (!summary) return false;
      summary.focus();
      return true;
    },
  },
]);
