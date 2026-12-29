import { MapMode, type ChangeDesc, type EditorState } from "@codemirror/state";
import { keymap, ViewPlugin, WidgetType, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { EditorMessageTranslator, SourceRange } from "@md-editor/plugin-sdk/syntax";
import type { MdxPropDescriptor } from "@md-editor/shared/mdx";
import {
  readMdxCalloutProperties,
  validateMdxCalloutPropertyEdit,
} from "../../markdown/mdx-callout-properties.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { selectWysiwygAtom } from "../blocks/atom-selection.ts";
import {
  capturePropertyEdit,
  commitPropertyEdit,
  createPropertyHistoryHandler,
} from "../editing/property-editing.ts";
import { createPropertyInput, handlePropertyPanelTab } from "./property-input.ts";

const PROPERTY_LABELS = {
  title: "Title",
  type: "Type",
  emptyValue: "Empty",
  invalid: "Enter a valid Callout property value.",
  invalidType: "Choose one of these types",
  stale: "The document changed. Reopen this property to edit it.",
  unavailable: "This property cannot be edited right now.",
};

export function calloutPropertyLabels(translate: EditorMessageTranslator | undefined) {
  const labels = { ...PROPERTY_LABELS };
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    labels[key] =
      translate?.(`editor.calloutProperties.${key}`, PROPERTY_LABELS[key]) ?? labels[key];
  }
  return {
    ...labels,
    save: translate?.("common.save", "Save") ?? "Save",
    cancel: translate?.("common.cancel", "Cancel") ?? "Cancel",
  };
}

type CalloutPropertyLabels = ReturnType<typeof calloutPropertyLabels>;

// Document history publishes its reserved transaction synchronously. Capture only
// that update while a property button is routing history.
const calloutHistoryMapping = ViewPlugin.fromClass(
  class {
    request: CalloutHistoryRequest | null = null;

    update(update: ViewUpdate): void {
      if (update.docChanged && this.request?.state === update.startState) {
        this.request.changes = update.changes;
      }
    }
  },
);

interface CalloutHistoryRequest {
  readonly state: EditorState;
  changes: ChangeDesc | null;
}

export interface MdxComponentWidgetValue {
  /** 所属 record id(原子选中/数据回写) */
  readonly recordId: string;
  /** registry 匹配到的组件展示名(未注册组件为 null → 占位) */
  readonly descriptor: {
    readonly displayName: string;
    readonly props?: readonly MdxPropDescriptor[];
  } | null;
  readonly componentName: string;
  /** 解析出的字符串属性(表达式属性已在解析层丢弃) */
  readonly attributes: readonly { readonly name: string; readonly value: string }[];
  readonly editableCallout: CalloutPropertyLabels | null;
  /** children 源码预览(渲染为纯文本,不执行任何内容) */
  readonly childrenSource: string;
  readonly selected: boolean;
}

function isPropertyEvent(event: Event): event is Event & { target: Element } {
  return event.target instanceof Element && !!event.target.closest(".cm-md-property");
}

function findCalloutPropertyTrigger(
  view: EditorView,
  recordId: string,
  name?: "title" | "type",
): HTMLButtonElement | null {
  const widget = [
    ...view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-mdx-widget--callout"),
  ].find((element) => element.dataset.recordId === recordId);
  const field = name ? widget?.querySelector(`[data-property-key="${name}"]`) : widget;
  return field?.querySelector<HTMLButtonElement>(".cm-md-property__value") ?? null;
}

function restoreCalloutPropertyFocus(
  view: EditorView,
  target: SourceRange | null,
  name?: "title" | "type",
): void {
  const current =
    target &&
    view.state
      .field(markdownRangeIndexField, false)
      ?.at(target.from)
      .find(
        (item) =>
          item.nodeName === "mdx-jsx:Callout" &&
          item.fullRange.from === target.from &&
          item.fullRange.to === target.to,
      );
  const trigger = current && findCalloutPropertyTrigger(view, current.id, name);
  if (trigger) trigger.focus();
  else view.focus();
}

function renderCalloutProperty(
  view: EditorView,
  recordId: string,
  labels: CalloutPropertyLabels,
  name: "title" | "type",
  value: string,
  choices?: readonly string[],
): HTMLElement {
  const row = createPropertyInput(view.dom.ownerDocument, {
    label: labels[name],
    value,
    emptyValue: labels.emptyValue,
    saveLabel: labels.save,
    cancelLabel: labels.cancel,
    errors: choices
      ? { ...labels, invalid: `${labels.invalidType} (${choices.join(", ")}).` }
      : labels,
    beginEdit() {
      if (!view.dom.contains(row)) return null;
      const { state } = view;
      const record = state.field(markdownRangeIndexField, false)?.get(recordId);
      if (record?.nodeName !== "mdx-jsx:Callout" || record.parserCoverage !== "complete")
        return null;
      const range = record.fullRange;
      const original = state.sliceDoc(range.from, range.to);
      // Range-index offsets use the document's logical LF positions, including with CRLF output.
      const literal = readMdxCalloutProperties(state.doc.toString(), range).find(
        (property) => property.name === name,
      );
      if (!literal || literal.value !== value) return null;
      const target = capturePropertyEdit(view, literal);
      if (!target) return null;
      return (draft) => {
        if (!view.dom.contains(row)) return "stale";
        let newEnd = range.to;
        const result = commitPropertyEdit(view, target, () => {
          if (view.state.sliceDoc(range.from, range.to) !== original) return "stale";
          if (draft !== value && choices && !choices.includes(draft)) return "invalid";
          if (/[\r\n]/u.test(draft)) return "invalid";
          const edit = validateMdxCalloutPropertyEdit(
            view.state.doc.toString(),
            range,
            literal,
            draft,
          );
          if (typeof edit !== "string") newEnd += edit.insert.length - (target.to - target.from);
          return edit;
        });
        // The record ID changes with the source. Restore focus to the same property
        // in the new widget if the shared control's original trigger was replaced.
        if (result === "committed" && !view.dom.contains(row)) {
          restoreCalloutPropertyFocus(view, { from: range.from, to: newEnd }, name);
        }
        return result;
      };
    },
  });
  row.dataset.propertyKey = name;
  return row;
}

/**
 * MDX 组件 Widget。渲染层禁 innerHTML:所有内容通过 createElement +
 * textContent 构建,组件只做结构化展示(描述符信息 + 属性 + children
 * 源码预览),不执行组件代码,不引入 React 运行时。
 */
function preventWidgetSelection(event: Event): void {
  if (!isPropertyEvent(event)) event.preventDefault();
}

export class MdxComponentWidget extends WidgetType {
  readonly value: MdxComponentWidgetValue;

  constructor(value: MdxComponentWidgetValue) {
    super();
    this.value = value;
  }

  override eq(other: MdxComponentWidget): boolean {
    const left = this.value;
    const right = other.value;
    const leftProps = left.descriptor?.props ?? [];
    const rightProps = right.descriptor?.props ?? [];
    const leftLabels = left.editableCallout;
    const rightLabels = right.editableCallout;
    // A projection rebuild can allocate new inputs for the same widget. Keep its
    // DOM, including the active draft, unless the rendered values actually change.
    return (
      left.recordId === right.recordId &&
      left.componentName === right.componentName &&
      left.childrenSource === right.childrenSource &&
      left.selected === right.selected &&
      left.descriptor?.displayName === right.descriptor?.displayName &&
      leftProps.length === rightProps.length &&
      leftProps.every(({ name, type, values = [] }, index) => {
        const prop = rightProps[index];
        const otherValues = prop?.values ?? [];
        return (
          prop?.name === name &&
          prop.type === type &&
          values.length === otherValues.length &&
          values.every((value, valueIndex) => value === otherValues[valueIndex])
        );
      }) &&
      left.attributes.length === right.attributes.length &&
      left.attributes.every(({ name, value }, index) => {
        const attribute = right.attributes[index];
        return attribute?.name === name && attribute.value === value;
      }) &&
      (leftLabels === rightLabels ||
        (leftLabels !== null &&
          rightLabels !== null &&
          (Object.keys(leftLabels) as (keyof CalloutPropertyLabels)[]).every(
            (label) => leftLabels[label] === rightLabels[label],
          )))
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const {
      descriptor,
      componentName,
      attributes,
      childrenSource,
      selected,
      recordId,
      editableCallout,
    } = this.value;
    const doc = view.dom.ownerDocument;
    const root = doc.createElement("div");
    root.className = "cm-md-mdx-widget" + (selected ? " cm-md-mdx-widget--selected" : "");
    root.classList.toggle("cm-md-mdx-widget--callout", componentName === "Callout");
    root.dataset.recordId = recordId;
    root.setAttribute("role", "group");
    root.setAttribute("tabindex", "-1");
    root.setAttribute("aria-label", `${componentName} component`);
    root.setAttribute("aria-selected", String(selected));
    // 原子选中:点击组件块选中整块(与 HTML/table widget 同语义)
    const click = (event: Event): void => {
      if (isPropertyEvent(event)) return;
      const mouseEvent = event as MouseEvent;
      selectWysiwygAtom(
        view,
        root.dataset.recordId ?? "",
        mouseEvent.metaKey || mouseEvent.ctrlKey,
      );
    };
    const handleHistory = createPropertyHistoryHandler(view, root);
    const keydown = (event: KeyboardEvent): void => {
      if (!isPropertyEvent(event) || event.isComposing || event.keyCode === 229) return;
      const { state } = view;
      const mapping = view.plugin(calloutHistoryMapping);
      const request: CalloutHistoryRequest = { state, changes: null };
      if (mapping) mapping.request = request;
      let handled: boolean;
      try {
        handled = handleHistory(event);
      } finally {
        if (mapping) mapping.request = null;
      }
      if (handled) {
        if (!view.dom.contains(root)) {
          const before = state.field(markdownRangeIndexField, false)?.get(recordId);
          const key = event.target.closest<HTMLElement>("[data-property-key]")?.dataset.propertyKey;
          const from =
            before && request.changes?.mapPos(before.fullRange.from, 1, MapMode.TrackAfter);
          const to =
            before && request.changes?.mapPos(before.fullRange.to, -1, MapMode.TrackBefore);
          restoreCalloutPropertyFocus(
            view,
            typeof from === "number" && typeof to === "number" && from < to ? { from, to } : null,
            key === "title" || key === "type" ? key : undefined,
          );
        }
        return;
      }
      if (handlePropertyPanelTab(event, root, () => view.focus())) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        view.focus();
      }
    };
    root.addEventListener("pointerdown", preventWidgetSelection);
    root.addEventListener("click", click);
    root.addEventListener("keydown", keydown);
    this.#cleanup = () => {
      root.removeEventListener("pointerdown", preventWidgetSelection);
      root.removeEventListener("click", click);
      root.removeEventListener("keydown", keydown);
    };

    const header = doc.createElement("div");
    header.className = "cm-md-mdx-widget__header";
    const name = doc.createElement("strong");
    name.textContent = descriptor?.displayName ?? componentName;
    header.appendChild(name);
    if (!descriptor) {
      const badge = doc.createElement("span");
      badge.className = "cm-md-mdx-widget__badge";
      badge.textContent = "未注册组件";
      header.appendChild(badge);
    }
    root.appendChild(header);

    if (attributes.length > 0) {
      const list = doc.createElement("dl");
      list.className = "cm-md-mdx-widget__props";
      for (const attribute of attributes) {
        const { name: key, value: rawValue } = attribute;
        if (editableCallout && (key === "title" || key === "type") && !/[\r\n]/u.test(rawValue)) {
          const schema = descriptor?.props?.find((property) => property.name === key);
          if (
            (key === "title" && schema?.type === "string") ||
            (key === "type" && schema?.type === "enum" && schema.values?.length)
          ) {
            root.append(
              renderCalloutProperty(view, recordId, editableCallout, key, rawValue, schema.values),
            );
            root.setAttribute("aria-keyshortcuts", "Alt+Enter");
            continue;
          }
        }
        const term = doc.createElement("dt");
        term.textContent = attribute.name;
        const value = doc.createElement("dd");
        value.textContent = attribute.value;
        list.append(term, value);
      }
      if (list.childElementCount > 0) root.appendChild(list);
    }

    if (childrenSource) {
      const children = doc.createElement("pre");
      children.className = "cm-md-mdx-widget__children";
      // textContent:children 源码仅作预览,不解析为 HTML
      children.textContent = childrenSource;
      root.appendChild(children);
    }
    return root;
  }

  #cleanup: (() => void) | null = null;

  override destroy(): void {
    this.#cleanup?.();
    this.#cleanup = null;
  }

  override ignoreEvent(event: Event): boolean {
    return isPropertyEvent(event);
  }
}

const calloutPropertiesKeymap = keymap.of([
  {
    key: "Alt-Enter",
    run(view) {
      if (view.state.readOnly || view.compositionStarted) return false;
      const { main } = view.state.selection;
      const callout = view.state
        .field(markdownRangeIndexField, false)
        ?.at(main.from)
        .find(
          (record) =>
            record.nodeName === "mdx-jsx:Callout" &&
            (main.empty ||
              (main.from === record.fullRange.from && main.to === record.fullRange.to)),
        );
      if (!callout) return false;
      const trigger = findCalloutPropertyTrigger(view, callout.id);
      if (!trigger) return false;
      trigger.focus();
      return true;
    },
  },
]);

export const calloutPropertyExtension = [calloutHistoryMapping, calloutPropertiesKeymap];
