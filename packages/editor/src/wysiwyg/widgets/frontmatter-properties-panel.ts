import type { EditorView } from "@codemirror/view";
import type { FrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import {
  readFrontmatterProperties,
  validateFrontmatterPropertyEdit,
} from "../../markdown/frontmatter-properties.ts";
import { capturePropertyEdit, commitPropertyEdit } from "../editing/property-editing.ts";
import type { FrontmatterPropertyLabels } from "./frontmatter-properties-widget.ts";
import { createPropertyInput, propertyButton } from "./property-input.ts";

export function renderFrontmatterProperties(
  view: EditorView,
  frontmatter: FrontmatterSourceRange,
  labels: FrontmatterPropertyLabels,
  readOnly: boolean,
): readonly HTMLElement[] {
  const doc = view.dom.ownerDocument;
  const isCurrent = () =>
    view.state.sliceDoc(frontmatter.fullRange.from, frontmatter.fullRange.to) === frontmatter.raw;
  const rows = readFrontmatterProperties(frontmatter).map((property) => {
    if (readOnly) {
      const row = doc.createElement("div");
      row.className = "cm-md-property";
      const key = doc.createElement("span");
      key.className = "cm-md-property__key";
      key.textContent = property.key;
      const value = doc.createElement("span");
      value.textContent = property.value || labels.emptyValue;
      row.append(key, value);
      return row;
    }
    const row = createPropertyInput(doc, {
      label: property.key,
      value: property.value,
      emptyValue: labels.emptyValue,
      saveLabel: labels.save,
      cancelLabel: labels.cancel,
      errors: labels,
      beginEdit: () => {
        if (!view.dom.contains(row) || !isCurrent()) return null;
        const target = capturePropertyEdit(view, property);
        if (!target || target.original !== property.source) return null;
        return (input) => {
          if (!view.dom.contains(row)) return "stale";
          return commitPropertyEdit(view, target, () => {
            if (!isCurrent()) return "stale";
            const result = validateFrontmatterPropertyEdit(frontmatter, property, input);
            return result.status === "change" ? result.change : result.status;
          });
        };
      },
    });
    row.dataset.propertyKey = property.key;
    return row;
  });
  if (rows.length === 0) {
    const message = doc.createElement("p");
    message.textContent = labels.empty;
    rows.push(message);
  }
  const source = propertyButton(doc, readOnly ? labels.viewSource : labels.source);
  source.classList.add("cm-md-frontmatter-properties__source");
  source.addEventListener("click", () => {
    if (!view.dom.contains(source) || !isCurrent()) return;
    view.dispatch({ selection: { anchor: frontmatter.contentRange.from }, scrollIntoView: true });
    view.focus();
  });
  return [...rows, source];
}
