import { markdown } from "@codemirror/lang-markdown";
import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, type StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import {
  commitTableCell,
  commitTableCellRange,
  deleteTableBodyRow,
  deleteTableColumn,
  exitTableWithParagraph,
  insertTableBodyRow,
  insertTableColumn,
  setTableColumnAlignment,
} from "../../src/wysiwyg/editing/table-editing.ts";
import { TableGridWidget, flushActiveTableCell } from "../../src/wysiwyg/widgets/table/index.ts";
import { hasUncommittedCellInput } from "../../src/wysiwyg/widgets/table/commit.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  createCodeMirrorRendererWithFactory,
  type RendererViewAdapter,
} from "../../src/renderer/index.ts";

function createView(doc: string): { view: EditorView; getState: () => EditorState } {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["tables"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
    ],
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
  } as unknown as EditorView;
  return {
    view,
    getState: () => state,
  };
}

describe("table cell / structure editing", () => {
  it("commits a body cell edit into GFM source through protected authorization", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(
      commitTableCell(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 1 },
        "edited",
      ),
    ).toBe(true);
    expect(getState().doc.toString()).toBe("| a | b |\n| - | - |\n| 1 | edited |");
  });

  it("escapes pipes written into a cell", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    commitTableCell(
      view,
      { recordId: table.id, rowKind: "header", rowIndex: 0, colIndex: 0 },
      "x|y",
    );
    expect(getState().doc.toString().startsWith("| x\\|y | b |")).toBe(true);
  });

  it("inserts and deletes body rows", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    let table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(insertTableBodyRow(view, table.id, 0)).toBe(true);
    const afterInsert = getState().doc.toString();
    expect(afterInsert.split("\n").length).toBeGreaterThan(3);
    table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(table).toBeDefined();
    expect(table.tableBlock?.bodyRowCount).toBe(2);
    expect(deleteTableBodyRow(view, table.id, 1)).toBe(true);
    expect(getState().doc.toString()).toContain("| 1 | 2 |");
    table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(table).toBeDefined();
    expect(table.tableBlock?.bodyRowCount).toBe(1);
  });

  it("inserts and deletes columns across header, delimiter, and body", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    let table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(insertTableColumn(view, table.id, 1)).toBe(true);
    table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(table.tableBlock?.columnCount).toBe(3);
    expect(getState().doc.toString()).toMatch(/\| a \|  \| b \|/);
    expect(deleteTableColumn(view, table.id, 1)).toBe(true);
    table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(table.tableBlock?.columnCount).toBe(2);
  });

  it("refuses to delete the last remaining column", () => {
    const doc = "| a |\n| - |\n| 1 |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(deleteTableColumn(view, table.id, 0)).toBe(false);
    expect(getState().doc.toString()).toBe(doc);
  });

  it("switches a column alignment by rewriting its delimiter marker", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(setTableColumnAlignment(view, table.id, 1, "center")).toBe(true);
    const afterCenter = getState().doc.toString();
    expect(afterCenter).toBe("| a | b |\n| - | :---: |\n| 1 | 2 |");
    let fresh = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(fresh.tableBlock?.alignments[1]).toBe("center");

    // 再切回无对齐：`:-:` → `---`（GFM 允许任意 ≥1 个 `-`），其余单元格内容不受影响。
    expect(setTableColumnAlignment(view, fresh.id, 1, "none")).toBe(true);
    expect(getState().doc.toString()).toBe("| a | b |\n| - | --- |\n| 1 | 2 |");
    fresh = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(fresh.tableBlock?.alignments[1]).toBe("none");
  });

  it("ignores alignment changes for out-of-range columns", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(setTableColumnAlignment(view, table.id, 5, "left")).toBe(false);
    expect(getState().doc.toString()).toBe(doc);
  });

  it("exits the table with a new paragraph after the last row (document end)", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(exitTableWithParagraph(view, table.id)).toBe(true);
    expect(getState().doc.toString()).toBe(`${doc}\n\n`);
    expect(getState().selection.main.head).toBe(doc.length + 2);
  });

  it("inserts a fresh paragraph line after the table's blank separator", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |\n\nnext paragraph";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(exitTableWithParagraph(view, table.id)).toBe(true);
    // 终止空行保留不动（它保护表格不被 GFM 吞并），新空行 + 分隔空行插在其后。
    expect(getState().doc.toString()).toBe("| a | b |\n| - | - |\n| 1 | 2 |\n\n\n\nnext paragraph");
    expect(getState().selection.main.head).toBe(31);
  });

  it("keeps the blank terminator and continues the paragraph on a fresh line below it", () => {
    const doc = [
      "Before table.",
      "",
      "| Header A | Header B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "| 3 | 4x |",
      "",
      "After table.",
      "",
    ].join("\n");
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(exitTableWithParagraph(view, table.id)).toBe(true);
    const head = getState().selection.main.head;
    // 光标落在新空行上；打字不再吞掉终止空行，表格范围保持稳定。
    const typed = getState().update({
      changes: { from: head, to: head, insert: "Tail" },
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe(
      [
        "Before table.",
        "",
        "| Header A | Header B |",
        "| --- | --- |",
        "| 1 | 2 |",
        "| 3 | 4x |",
        "",
        "Tail",
        "",
        "After table.",
        "",
      ].join("\n"),
    );
  });
});

class MockDOMElement {
  readonly nodeType = 1;
  parentElement: MockDOMElement | null = null;
  children: MockDOMElement[] = [];
  classList = {
    _classes: new Set<string>(),
    add: (...cls: string[]) => cls.forEach((c) => this.classList._classes.add(c)),
    remove: (...cls: string[]) => cls.forEach((c) => this.classList._classes.delete(c)),
    toggle: (c: string, force?: boolean) => {
      const has = this.classList._classes.has(c);
      const next = force !== undefined ? force : !has;
      if (next) this.classList._classes.add(c);
      else this.classList._classes.delete(c);
      return next;
    },
    contains: (c: string) => this.classList._classes.has(c),
  };
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  textContent = "";
  innerText = "";
  contentEditable = "inherit";
  spellcheck = true;
  type = "";
  scope = "";
  title = "";
  hidden = false;
  tagName: string;
  ownerDocument: MockDocument;
  #listeners: Record<string, EventListener[]> = {};

  constructor(tagName: string, doc: MockDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }

  get className(): string {
    return Array.from(this.classList._classes).join(" ");
  }
  set className(val: string) {
    this.classList._classes = new Set(val.split(/\s+/).filter(Boolean));
  }

  append(...nodes: (MockDOMElement | MockTextNode | string)[]) {
    for (const n of nodes) {
      if (typeof n === "string") {
        this.textContent += n;
      } else if (n instanceof MockTextNode) {
        this.textContent += n.textContent;
        n.parentElement = this;
      } else {
        n.parentElement = this;
        this.children.push(n);
      }
    }
  }

  get childNodes(): (MockDOMElement | MockTextNode)[] {
    const nodes: (MockDOMElement | MockTextNode)[] = [];
    if (this.textContent) {
      nodes.push(new MockTextNode(this.textContent));
    }
    nodes.push(...this.children);
    return nodes;
  }

  appendChild(child: MockDOMElement) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }

  replaceChildren(...nodes: (MockDOMElement | MockTextNode | string)[]) {
    this.children.forEach((c) => {
      c.parentElement = null;
    });
    this.children = [];
    this.textContent = "";
    this.append(...nodes);
  }

  setAttribute(name: string, val: string) {
    this.attributes[name] = val;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }

  closest<T extends MockDOMElement = MockDOMElement>(selector: string): T | null {
    if (this.matches(selector)) {
      return this as unknown as T;
    }
    return this.parentElement?.closest<T>(selector) ?? null;
  }

  matches(selector: string): boolean {
    const parts = selector.split(",").map((s) => s.trim());
    return parts.some((sel) => this.#matchesSingle(sel));
  }

  #matchesSingle(selector: string): boolean {
    if (selector.startsWith("[")) {
      const match = selector.match(/\[([^=\]]+)(?:="?([^"\]]*)"?)?\]/);
      if (match) {
        const [, key, val] = match;
        if (key.startsWith("data-")) {
          const rawKey = key.slice(5);
          const camelKey = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          const actualVal = this.dataset[camelKey] ?? this.dataset[rawKey];
          return val !== undefined ? actualVal === val : actualVal !== undefined;
        }
        return val !== undefined ? this.attributes[key] === val : key in this.attributes;
      }
      return false;
    }
    const dotIdx = selector.indexOf(".");
    if (dotIdx === -1) {
      return selector.toLowerCase() === this.tagName.toLowerCase();
    }
    const tagPart = selector.slice(0, dotIdx);
    const classParts = selector
      .slice(dotIdx + 1)
      .split(".")
      .filter(Boolean);
    if (tagPart && tagPart.toLowerCase() !== this.tagName.toLowerCase()) {
      return false;
    }
    return classParts.every((c) => this.classList.contains(c));
  }

  contains(other: MockDOMElement | null): boolean {
    if (!other) {
      return false;
    }
    if (other === this) {
      return true;
    }
    return this.contains(other.parentElement);
  }

  querySelector<T extends MockDOMElement = MockDOMElement>(selector: string): T | null {
    const parts = selector.trim().split(/\s+/);
    if (parts.length > 1) {
      const first = parts[0];
      const rest = parts.slice(1).join(" ");
      for (const child of this.children) {
        if (child.matches(first)) {
          const found = child.querySelector<T>(rest);
          if (found) return found;
        }
        const found = child.querySelector<T>(selector);
        if (found) return found;
      }
      return null;
    }
    for (const child of this.children) {
      if (child.matches(selector)) return child as T;
      const found = child.querySelector<T>(selector);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll<T extends MockDOMElement = MockDOMElement>(selector: string): T[] {
    const parts = selector.trim().split(/\s+/);
    if (parts.length > 1) {
      const first = parts[0];
      const rest = parts.slice(1).join(" ");
      const res: T[] = [];
      for (const child of this.children) {
        if (child.matches(first)) {
          res.push(...child.querySelectorAll<T>(rest));
        }
        res.push(...child.querySelectorAll<T>(selector));
      }
      return Array.from(new Set(res));
    }
    const res: T[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) res.push(child as T);
      res.push(...child.querySelectorAll<T>(selector));
    }
    return res;
  }

  cloneNode(deep = false): MockDOMElement {
    const copy = new MockDOMElement(this.tagName, this.ownerDocument);
    copy.classList._classes = new Set(this.classList._classes);
    copy.dataset = { ...this.dataset };
    copy.attributes = { ...this.attributes };
    copy.textContent = this.textContent;
    copy.innerText = this.innerText || this.textContent;
    if (deep) {
      copy.children = this.children.map((c) => {
        const childCopy = c.cloneNode(true);
        childCopy.parentElement = copy;
        return childCopy;
      });
    }
    return copy;
  }

  addEventListener(type: string, listener: EventListener) {
    this.#listeners[type] = this.#listeners[type] || [];
    this.#listeners[type].push(listener);
  }

  removeEventListener(type: string, listener: EventListener) {
    if (this.#listeners[type]) {
      this.#listeners[type] = this.#listeners[type].filter((l) => l !== listener);
    }
  }

  dispatchEvent(event: { type: string; [key: string]: unknown }) {
    if (!event.target) {
      (event as { target?: unknown }).target = this;
    }
    const listeners = this.#listeners[event.type] || [];
    listeners.forEach((l) => l(event as unknown as Event));
    if (this.parentElement) {
      this.parentElement.dispatchEvent(event);
    }
    return true;
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
}

/** 最小文本节点桩：单元格 DOM 只含文本节点与 `<br>` 元素（见 cell-dom.ts）。 */
class MockTextNode {
  readonly nodeType = 3;
  parentElement: MockDOMElement | null = null;
  constructor(public textContent: string) {}
}

class MockDocument {
  activeElement: MockDOMElement | null = null;
  #listeners: Record<string, EventListener[]> = {};
  createElement(tag: string): MockDOMElement {
    return new MockDOMElement(tag, this);
  }
  createTextNode(text: string): unknown {
    return new MockTextNode(text);
  }
  createRange() {
    return {
      selectNodeContents: () => {},
    };
  }
  defaultView = {
    getSelection: () => ({
      removeAllRanges: () => {},
      addRange: () => {},
    }),
  };
  addEventListener(type: string, listener: EventListener) {
    this.#listeners[type] = this.#listeners[type] || [];
    this.#listeners[type].push(listener);
  }
  removeEventListener(type: string, listener: EventListener) {
    this.#listeners[type] = (this.#listeners[type] ?? []).filter(
      (candidate) => candidate !== listener,
    );
  }
  dispatch(type: string, event: Record<string, unknown>) {
    for (const listener of this.#listeners[type] ?? []) listener({ type, ...event } as Event);
  }
}

describe("TableGridWidget DOM structure and pending edits flush", () => {
  function createDomView(doc: string) {
    const mockDoc = new MockDocument();
    const dom = mockDoc.createElement("div");
    let state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
        editorModeField,
        markdownRangeIndexField,
        configureWysiwygProjectionFeatures(["tables"]),
        wysiwygProjectionField,
        wysiwygChangeProtection,
      ],
    });
    const view = {
      dom,
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
        state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
      },
      focus() {},
    } as unknown as EditorView;
    return { view, mockDoc, dom, getState: () => state };
  }

  it("decouples cell editor from action handles so all cells remain editable", () => {
    const doc = "| Header 1 | Header 2 |\n| --- | --- |\n| Cell 1 | Cell 2 |";
    const { view } = createDomView(doc);
    const table = view.state.field(markdownRangeIndexField).byKind("table")[0];

    const widget = new TableGridWidget({
      recordId: table.id,
      selected: false,
      headerCells: ["Header 1", "Header 2"],
      bodyRows: [["Cell 1", "Cell 2"]],
      alignments: ["none", "none"],
      diagnostics: new WysiwygDiagnostics(),
    });

    const widgetDom = widget.toDOM(view) as unknown as MockDOMElement;
    expect(widgetDom).toBeDefined();

    // Check all headers have inner cell-editor and column handles outside cell-editor
    const headerCells = widgetDom.querySelectorAll("th.cm-md-table-widget__cell");
    expect(headerCells.length).toBe(2);
    for (const th of headerCells) {
      const editor = th.querySelector(".cm-md-table-widget__cell-editor");
      expect(editor).not.toBeNull();
      expect(editor?.contentEditable).toBe("plaintext-only");
      const handle = th.querySelector(".cm-md-table-widget__handle--col");
      expect(handle).not.toBeNull();
      // Handle is sibling to editor, NOT inside editor
      expect(editor?.contains(handle)).toBe(false);
      expect(th.querySelector(".cm-md-table-widget__resize-grip")).not.toBeNull();
    }

    // Check body cells: col 0 has row handle, which is NOT inside cell-editor
    const bodyCells = widgetDom.querySelectorAll("td.cm-md-table-widget__cell");
    expect(bodyCells.length).toBe(2);
    const col0Cell = bodyCells[0];
    const rowHandle = col0Cell.querySelector(".cm-md-table-widget__handle--row");
    expect(rowHandle).not.toBeNull();
    const bodyEditor = col0Cell.querySelector(".cm-md-table-widget__cell-editor");
    expect(bodyEditor).not.toBeNull();
    expect(bodyEditor?.contains(rowHandle)).toBe(false);
  });

  it("keeps resize controls outside editable text and keeps selection/resizing presentation local to the widget", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const { view } = createDomView(doc);
    const table = view.state.field(markdownRangeIndexField).byKind("table")[0];
    const widget = new TableGridWidget({
      recordId: table.id,
      selected: false,
      headerCells: ["A", "B"],
      bodyRows: [["1", "2"]],
      alignments: ["none", "none"],
      diagnostics: new WysiwygDiagnostics(),
    });
    const dom = widget.toDOM(view) as unknown as MockDOMElement;
    const headers = dom.querySelectorAll("th.cm-md-table-widget__cell");
    expect(
      headers.map((header) => header.querySelector(".cm-md-table-widget__resize-grip") !== null),
    ).toEqual([true, true]);
    expect(
      headers[0]
        .querySelector(".cm-md-table-widget__cell-editor")
        ?.contains(headers[0].querySelector(".cm-md-table-widget__resize-grip")),
    ).toBe(false);
    // Rendering interactions add classes and widths to DOM cells only; they never serialize layout state.
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("selects a rectangular range of cells by dragging without editing the Markdown source", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const { view, mockDoc } = createDomView(doc);
    const table = view.state.field(markdownRangeIndexField).byKind("table")[0];
    const widget = new TableGridWidget({
      recordId: table.id,
      selected: false,
      headerCells: ["A", "B"],
      bodyRows: [["1", "2"]],
      alignments: ["none", "none"],
      diagnostics: new WysiwygDiagnostics(),
    });
    const dom = widget.toDOM(view) as unknown as MockDOMElement;
    const cells = dom.querySelectorAll(".cm-md-table-widget__cell");
    dom.dispatchEvent({ type: "pointerdown", target: cells[0] });
    mockDoc.dispatch("pointermove", { target: cells[3] });
    expect(
      cells.map((cell) => cell.classList.contains("cm-md-table-widget__cell--range-selected")),
    ).toEqual([true, true, true, true]);
    mockDoc.dispatch("pointerup", { target: cells[3] });
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("commits cell edits on intra-table focusout between different cells", () => {
    const doc = "| H1 | H2 |\n| --- | --- |\n| B1 | B2 |";
    const { view, getState } = createDomView(doc);
    const table = view.state.field(markdownRangeIndexField).byKind("table")[0];

    const widget = new TableGridWidget({
      recordId: table.id,
      selected: false,
      headerCells: ["H1", "H2"],
      bodyRows: [["B1", "B2"]],
      alignments: ["none", "none"],
      diagnostics: new WysiwygDiagnostics(),
    });

    const widgetDom = widget.toDOM(view) as unknown as MockDOMElement;
    const headerCells = widgetDom.querySelectorAll("th.cm-md-table-widget__cell");
    const cellA = headerCells[0];
    const cellB = headerCells[1];
    const editorA = cellA.querySelector(".cm-md-table-widget__cell-editor")!;
    const editorB = cellB.querySelector(".cm-md-table-widget__cell-editor")!;

    // Focusin on Cell A
    widgetDom.dispatchEvent({
      type: "focusin",
      target: editorA,
    });
    expect(cellA.classList.contains("cm-md-table-widget__cell--editing")).toBe(true);

    // Edit content in Cell A
    editorA.textContent = "H1_edited";

    // Focusout from Cell A with relatedTarget = editorB (moving inside the table)
    widgetDom.dispatchEvent({
      type: "focusout",
      target: editorA,
      relatedTarget: editorB,
    });

    // Cell A's edit should be committed to the state despite relatedTarget being inside table wrapper
    expect(getState().doc.toString()).toContain("| H1_edited | H2 |");
  });

  it("flushes active unblurred table cell edits immediately via flushActiveTableCell", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const { view, dom, getState } = createDomView(doc);
    const table = view.state.field(markdownRangeIndexField).byKind("table")[0];

    const widget = new TableGridWidget({
      recordId: table.id,
      selected: false,
      headerCells: ["A", "B"],
      bodyRows: [["1", "2"]],
      alignments: ["none", "none"],
      diagnostics: new WysiwygDiagnostics(),
    });

    const widgetDom = widget.toDOM(view) as unknown as MockDOMElement;
    dom.append(widgetDom);

    const firstCell = widgetDom.querySelector("th.cm-md-table-widget__cell")!;
    const editor = firstCell.querySelector(".cm-md-table-widget__cell-editor")!;

    // Cell is focused and marked editing
    firstCell.classList.add("cm-md-table-widget__cell--editing");
    editor.textContent = "FlushedHeader";

    // Call flushActiveTableCell without blurring (e.g. before mode switch or save)
    const flushed = flushActiveTableCell(view);
    expect(flushed).toBe(true);
    expect(getState().doc.toString()).toContain("| FlushedHeader | B |");
    expect(firstCell.classList.contains("cm-md-table-widget__cell--editing")).toBe(false);

    // Calling again returns false (nothing to flush)
    expect(flushActiveTableCell(view)).toBe(false);
  });

  it("missing trailing cells report real input as uncommitted and untouched clicks as clean", () => {
    const doc = "| A | B | C |\n| --- | --- | --- |\n| 1 |";
    const { view } = createDomView(doc);
    const table = view.state.field(markdownRangeIndexField).byKind("table")[0];
    const value = {
      recordId: table.id,
      selected: false,
      headerCells: ["A", "B", "C"],
      bodyRows: [["1"]],
      alignments: ["none", "none", "none"] as const,
      diagnostics: new WysiwygDiagnostics(),
    };
    const widget = new TableGridWidget(value);
    const widgetDom = widget.toDOM(view) as unknown as MockDOMElement;
    const bodyCells = widgetDom.querySelectorAll("td.cm-md-table-widget__cell");
    expect(bodyCells).toHaveLength(3);
    const missingCell = bodyCells[1]!;
    const missingEditor = missingCell.querySelector(".cm-md-table-widget__cell-editor")!;
    // 省略尾格：空 DOM 与可见空串一致 ⇒ 只点不改不提交。
    expect(hasUncommittedCellInput(missingCell as unknown as HTMLElement, value)).toBe(false);
    // 真实输入后必须被识别为未提交，失焦/保存才会写回。
    missingEditor.textContent = "2";
    expect(hasUncommittedCellInput(missingCell as unknown as HTMLElement, value)).toBe(true);
  });

  it("delegates flushPendingEdits from renderer to view adapter and respects destruction", () => {
    const mockDoc = new MockDocument();
    let flushedCount = 0;
    let viewState = EditorState.create({ doc: "# Test" });
    const renderer = createCodeMirrorRendererWithFactory(
      {
        parent: mockDoc.createElement("div") as unknown as HTMLElement,
        initialSnapshot: {
          documentGeneration: 1,
          stateRevision: 1,
          contentRevision: 1,
          markdown: "# Test",
          savedMarkdown: "# Test",
          filePath: null,
          mode: "wysiwyg",
          // 初始快照的 replaceIntent 必填（S7/architect 驱动项 ①）：无「上一次替换」⇒ different
          replaceIntent: "different",
          isDirty: false,
          persistenceStatus: { kind: "verified", checkpointId: null, sequence: null },
        },
        onEditorChange: () => {},
        onQueuedExternalEditReady: () => {},
        onQueuedExternalEditCancelled: () => {},
      },
      (): RendererViewAdapter => ({
        get state() {
          return viewState;
        },
        isComposing: false,
        dispatch: () => {},
        dispatchTransaction: () => {},
        setState: (next) => {
          viewState = next;
        },
        scrollSnapshot: () => ({}) as unknown as StateEffect<unknown>,
        getScrollTop: () => 0,
        setScrollTop: () => {},
        hasFocus: () => false,
        focus: () => {},
        requestMeasure: () => {},
        clearDomSelection: () => {},
        flushPendingEdits: () => {
          flushedCount += 1;
          return true;
        },
        destroy: () => {},
      }),
    );

    expect(renderer.flushPendingEdits()).toBe(true);
    expect(flushedCount).toBe(1);

    renderer.destroy();
    expect(renderer.flushPendingEdits()).toBe(false);
    expect(flushedCount).toBe(1);
  });
});

describe("table cell commit preserves untouched source (数据完整性)", () => {
  function commit(
    doc: string,
    address: Omit<Parameters<typeof commitTableCell>[1], "recordId">,
    nextText: string,
  ): string {
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(commitTableCell(view, { recordId: table.id, ...address } as never, nextText)).toBe(true);
    return getState().doc.toString();
  }

  it("只改目标单元格跨度：邻格、对齐、行内空白逐字保留", () => {
    const doc = "|  a  | b |\n| :-- | --: |\n|  1  | 2 |";
    expect(commit(doc, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "edited")).toBe(
      "|  a  | b |\n| :-- | --: |\n|  1  | edited |",
    );
  });

  it("重复保存同一格不再增长反斜杠（原 a\\|b 行只点邻格保存不变）", () => {
    const doc = "| a\\|b | 2 |\n| --- | --- |\n| x | y |";
    // 只提交邻格，且提交内容与源码解码值一致 ⇒ 文档必须逐字不变。
    expect(commit(doc, { rowKind: "header", rowIndex: 0, colIndex: 1 }, "2")).toBe(doc);
    expect(commit(doc, { rowKind: "body", rowIndex: 0, colIndex: 0 }, "x")).toBe(doc);
  });

  it("在 a\\|b 邻格输入新值后，原格仍只有一层转义", () => {
    const doc = "| a\\|b | 2 |\n| --- | --- |\n| x | y |";
    const next = commit(doc, { rowKind: "header", rowIndex: 0, colIndex: 1 }, "3");
    expect(next).toBe("| a\\|b | 3 |\n| --- | --- |\n| x | y |");
    expect(next.match(/\\\|/gu)?.length).toBe(1);
  });

  it("输入字面竖线只编码一次，反复保存保持稳定", () => {
    const doc = "| a | 2 |\n| --- | --- |\n| x | y |";
    const once = commit(doc, { rowKind: "header", rowIndex: 0, colIndex: 0 }, "a|b");
    expect(once).toBe("| a\\|b | 2 |\n| --- | --- |\n| x | y |");
    // 展示文本解码后仍是 a|b，再保存一次不得继续加反斜杠。
    expect(commit(once, { rowKind: "header", rowIndex: 0, colIndex: 0 }, "a|b")).toBe(once);
  });

  it("空单元格写入时保留该行的空白风格", () => {
    const doc = "| a |  |\n| --- | --- |\n| x | y |";
    expect(commit(doc, { rowKind: "header", rowIndex: 0, colIndex: 1 }, "b")).toBe(
      "| a | b |\n| --- | --- |\n| x | y |",
    );
  });

  it("省略尾格的短行：只点不改不补列，原文逐字不变", () => {
    // 用户只点第二格、不输入就保存 ⇒ 不得凭空补出空格子。
    const doc = "| A | B |\n| --- | --- |\n| a\\|b |\n\n末尾";
    expect(commit(doc, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "")).toBe(doc);
  });

  it("空白格的三格填充：不改字时原文逐字不变（不得归一为两格）", () => {
    const doc = "| A | B |\n| --- | --- |\n| a\\|b |   |\n\n末尾";
    expect(commit(doc, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "")).toBe(doc);
  });

  it("空白格真正写入时才补内容，未修改单元格保持原写法", () => {
    const doc = "| A | B |\n| --- | --- |\n| a\\|b |   |\n\n末尾";
    expect(commit(doc, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "2")).toBe(
      "| A | B |\n| --- | --- |\n| a\\|b | 2 |\n\n末尾",
    );
  });

  it("短行补列时保留未修改源码，不重写已有单元格写法", () => {
    // GFM 允许省略尾随单元格；补齐只追加缺失的列。
    const doc = "| a | b | c |\n| --- | --- | --- |\n| 1 |";
    expect(commit(doc, { rowKind: "body", rowIndex: 0, colIndex: 2 }, "z")).toBe(
      "| a | b | c |\n| --- | --- | --- |\n| 1 |  | z |",
    );
  });
});

describe("矩形粘贴（commitTableCellRange）单事务规划", () => {
  function setup(doc: string) {
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    return { view, getState, table };
  }

  it("2×2 矩形一次写入：保留另一格原写法，转义与格内换行都正确", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n后文";
    const { view, getState, table } = setup(doc);
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
        [
          ["春\n秋", '甲"乙'],
          ["A|B", "C"],
        ],
      ),
    ).toBe("applied");
    expect(getState().doc.toString()).toBe(
      '| A | B |\n| --- | --- |\n| 春<br>秋 | 甲"乙 |\n| A\\|B | C |\n\n后文',
    );
  });

  it("行数不足时与既有行变更同事务补行（不会先改后补丢失首格）", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲 | 乙 |\n\n后文";
    const { view, getState, table } = setup(doc);
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
        [
          ["春\n秋", '甲"乙'],
          ["A|B", "C"],
        ],
      ),
    ).toBe("applied");
    expect(getState().doc.toString()).toBe(
      '| A | B |\n| --- | --- |\n| 春<br>秋 | 甲"乙 |\n| A\\|B | C |\n\n后文',
    );
  });

  it("短行缺尾格时按行聚合补列，已有列不被拆散", () => {
    const doc = "| A | B | C |\n| --- | --- | --- |\n| 甲 |\n\n后文";
    const { view, getState, table } = setup(doc);
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
        [["A", "B", "C"]],
      ),
    ).toBe("applied");
    expect(getState().doc.toString()).toBe(
      "| A | B | C |\n| --- | --- | --- |\n| A | B | C |\n\n后文",
    );
  });

  it("超出剩余列数时返回 too-wide 且不改文档（不截断数据）", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲 | 乙 |\n\n后文";
    const { view, getState, table } = setup(doc);
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 1 },
        [["壹", "贰"]],
      ),
    ).toBe("too-wide");
    expect(getState().doc.toString()).toBe(doc);
  });

  it("内容与现值一致时不发事务", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲 | 乙 |\n\n后文";
    const { view, getState, table } = setup(doc);
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
        [["甲", "乙"]],
      ),
    ).toBe("unchanged");
    expect(getState().doc.toString()).toBe(doc);
  });
});

describe("缺尾格短行写入（真跨度、尾管道风格与转义）", () => {
  function commit(
    doc: string,
    address: Omit<Parameters<typeof commitTableCell>[1], "recordId">,
    nextText: string,
  ): string {
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0];
    expect(commitTableCell(view, { recordId: table.id, ...address } as never, nextText)).toBe(true);
    return getState().doc.toString();
  }
  const head = "| A | B | C |\n| --- | --- | --- |\n";
  const tail = "\n| 左 | 中 | 右 |";

  it("无尾管道短行按跨度补齐空格边界，不新增尾管道", () => {
    expect(commit(`${head}| 1${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "2")).toBe(
      `${head}| 1 | 2${tail}`,
    );
    expect(commit(`${head}| 1${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 2 }, "3")).toBe(
      `${head}| 1 |  | 3${tail}`,
    );
  });

  it("有尾管道短行保留尾管道风格并补齐空列边界", () => {
    expect(commit(`${head}| 1 |${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "2")).toBe(
      `${head}| 1 | 2 |${tail}`,
    );
    expect(commit(`${head}| 1 |${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 2 }, "3")).toBe(
      `${head}| 1 |  | 3 |${tail}`,
    );
  });

  it("无首管道多格短行、前导空白与行尾空白原字节保留", () => {
    expect(commit(`${head}1 | 2${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 2 }, "3")).toBe(
      `${head}1 | 2 | 3${tail}`,
    );
    expect(
      commit(`${head}  | 1   ${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "2"),
    ).toBe(`${head}  | 1    | 2${tail}`);
  });

  it("转义竖线与尾管道真判定：转义 | 不视为尾管道、不二次转义", () => {
    expect(commit(`${head}| a\\|${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 1 }, "2")).toBe(
      `${head}| a\\| | 2${tail}`,
    );
    expect(
      commit(`${head}| a\\|b${tail}`, { rowKind: "body", rowIndex: 0, colIndex: 2 }, "3"),
    ).toBe(`${head}| a\\|b |  | 3${tail}`);
  });

  it("矩形粘贴跨缺失列时补齐中间空列且保留其它行字节", () => {
    const doc = "| A | B | C |\n| --- | --- | --- |\n| 1\n| x | y |";
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0]!;
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 2 },
        [["3"]],
      ),
    ).toBe("applied");
    expect(getState().doc.toString()).toBe(
      "| A | B | C |\n| --- | --- | --- |\n| 1 |  | 3\n| x | y |",
    );

    const { view: view2, getState: getState2 } = createView(
      "| A | B | C |\n| --- | --- | --- |\n| 1 |\n| x | y | z |",
    );
    const table2 = getState2().field(markdownRangeIndexField).byKind("table")[0]!;
    expect(
      commitTableCellRange(
        view2,
        { recordId: table2.id, rowKind: "body", rowIndex: 0, colIndex: 1 },
        [["2", "3"]],
      ),
    ).toBe("applied");
    expect(getState2().doc.toString()).toBe(
      "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| x | y | z |",
    );
  });
});

describe("表格单元格配对反斜杠（奇数反斜杠 + 新换行 → 补 1 个配对反斜杠）", () => {
  function setup(doc: string) {
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0]!;
    return { view, getState, table };
  }

  it("旧文档（C:\\ <br> / 保护空格写法）：未改动逐字不变，改邻格/本格其它文字保留原空格与标签写法", () => {
    const head = "| A | B |\n| --- | --- |\n";
    const tail = "\n\n后文";
    const doc = `${head}| C:\\ <BR />乙 | 邻\\|格 |${tail}`;
    {
      const { view, getState, table } = setup(doc);
      // 内容与可见值一致：不发事务、原文逐字不变（含保护空格与 `<BR />` 大小写）。
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\ <BR />乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(doc);

      // 修改同格其它文字：空格与标签写法均保留（空格是真实正文，不再被喂）。
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\ <BR />乙丙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\ <BR />乙丙 | 邻\\|格 |${tail}`);
    }
    {
      // 修改邻格：原格字节（空格/转义/标签）一律保留。
      const { view, getState, table } = setup(doc);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 1 },
          "新",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\ <BR />乙 | 新 |${tail}`);
    }
    {
      // 3 个反斜杠 + 带属性旧标签同样保留原写法。
      const attrDoc = `${head}| C:\\\\\\ <Br title="x>y"/>乙 | 邻 |${tail}`;
      const { view, getState, table } = setup(attrDoc);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          'C:\\\\\\ <Br title="x>y"/>乙丙',
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(
        `${head}| C:\\\\\\ <Br title="x>y"/>乙丙 | 邻 |${tail}`,
      );
    }
  });

  it("新真实换行：奇数尾部反斜杠补 1 个配对反斜杠，偶数/普通不加（零多余空格）", () => {
    const head = "| A | B |\n| --- | --- |\n";
    const tail = "\n\n后文";
    {
      const { view, getState, table } = setup(`${head}| C:\\ | 邻 |${tail}`);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\\n乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\\\<br>乙 | 邻 |${tail}`);
    }
    {
      // 手输的 `C:\ <br>乙`（空格是正文，不是保护空格）写回原样保留一份空格，不叠加。
      const { view, getState, table } = setup(`${head}| C:\\ | 邻 |${tail}`);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\ <br>乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\ <br>乙 | 邻 |${tail}`);
    }
    {
      // 配对反斜杠写出的源码再次提交同内容：零事务、逐字不变（幂等）。
      const wait = setup(`${head}| C:\\\\<br>乙 | 邻 |${tail}`);
      expect(
        commitTableCell(
          wait.view,
          { recordId: wait.table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\\n乙",
        ),
      ).toBe(true);
      expect(wait.getState().doc.toString()).toBe(`${head}| C:\\\\<br>乙 | 邻 |${tail}`);
    }
    {
      const { view, getState, table } = setup(`${head}| C:\\\\ | 邻 |${tail}`);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\\\\n乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\\\<br>乙 | 邻 |${tail}`);
    }
    {
      const { view, getState, table } = setup(`${head}| 甲 | 邻 |${tail}`);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "甲\n乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| 甲<br>乙 | 邻 |${tail}`);
    }
  });

  it("删除逻辑换行：配对反斜杠一并消失且不吞原反斜杠/后文；重新加回仍补配对反斜杠", () => {
    const head = "| A | B |\n| --- | --- |\n";
    const tail = "\n\n后文";
    const guardedDoc = `${head}| C:\\\\<BR />乙 | 邻 |${tail}`;
    {
      const { view, getState, table } = setup(guardedDoc);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\乙 | 邻 |${tail}`);
    }
    {
      const { view, getState, table } = setup(`${head}| C:\\乙 | 邻 |${tail}`);
      expect(
        commitTableCell(
          view,
          { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
          "C:\\\n乙",
        ),
      ).toBe(true);
      expect(getState().doc.toString()).toBe(`${head}| C:\\\\<br>乙 | 邻 |${tail}`);
    }
  });
});

/**
 * 带 `history()` 的桩 view（本包测试默认 node 环境，无 DOM），与 `createView` 同构。
 * `createView` 没有 history，无法验证“一次可撤、重做还原”，故矩形粘贴用例单独组装。
 */
function createHistoryView(doc: string): { view: EditorView; text: () => string } {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["tables"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
    ],
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    destroy() {},
  } as unknown as EditorView;
  return { view, text: () => state.doc.toString() };
}

/** 表格首个正文格的地址（矩形粘贴起点）。 */
function firstBodyCellAddress(view: EditorView) {
  const table = view.state.field(markdownRangeIndexField).byKind("table")[0]!;
  return { recordId: table.id, rowKind: "body" as const, rowIndex: 0, colIndex: 0 };
}

describe("矩形粘贴同内容保真（表格多格写入不重写未变格）", () => {
  it("同内容回贴整片不写：标签原写法（大小写/属性）、配对反斜杠、行内代码与转义字面逐字保留", () => {
    // 矩形复制只带视觉文本（`甲\n乙`），源码里是 `甲<BR />乙`。若按源码文本比较，
    // 两者永不相等，同内容回贴会把整片表格改写成标准 `<br>`（实测缺陷）。
    const cases: readonly (readonly [string, string])[] = [
      ["甲<BR />乙", "甲\n乙"],
      ["甲<Br/>乙<br>丙", "甲\n乙\n丙"],
      ['甲<Br title="x>y" />乙', "甲\n乙"],
      ["`<br>`", "`<br>`"],
      ["甲\\<br>乙", "甲\\<br>乙"],
      ["C:\\ <BR />乙", "C:\\ \n乙"],
      ["C:\\\\<BR />乙", "C:\\\n乙"],
      ["C:\\  <br>乙", "C:\\  \n乙"],
      ["甲<br>", "甲\n"],
    ];
    for (const [raw, visual] of cases) {
      const doc = `| A | B |\n| --- | --- |\n| ${raw} | a\\|b |\n| 丙 | 丁 |\n\n后文`;
      const { view, text } = createHistoryView(doc);
      expect(
        commitTableCellRange(view, firstBodyCellAddress(view), [
          [visual, "a|b"],
          ["丙", "丁"],
        ]),
      ).toBe("unchanged");
      expect(text()).toBe(doc);
      view.destroy();
    }
  });

  it("仅一格不同：只重写该格，未变格的标签写法/转义/空白逐字不动", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲<BR />乙 | a\\|b |\n| 丙 | 丁 |\n\n后文";
    const { view, text } = createHistoryView(doc);
    expect(
      commitTableCellRange(view, firstBodyCellAddress(view), [
        ["甲\n乙", "a|b"],
        ["丙", "改"],
      ]),
    ).toBe("applied");
    // 首格的 `<BR />` 与 `a\|b` 原样；只有第二行第二格变成「改」。
    expect(text()).toBe("| A | B |\n| --- | --- |\n| 甲<BR />乙 | a\\|b |\n| 丙 | 改 |\n\n后文");
    view.destroy();
  });

  it("内容不同的目标格照常写入，新换行用受控 <br> 标准写法", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲<BR />乙 | a\\|b |\n\n后文";
    const { view, text } = createHistoryView(doc);
    expect(commitTableCellRange(view, firstBodyCellAddress(view), [["甲\n丙", "a|b"]])).toBe(
      "applied",
    );
    expect(text()).toBe("| A | B |\n| --- | --- |\n| 甲<br>丙 | a\\|b |\n\n后文");
    view.destroy();
  });

  it("追加新行保留格内换行（旧实现经 escapeTableCellText 把换行压成空格）", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲<BR />乙 | a\\|b |\n\n后文";
    const { view, text } = createHistoryView(doc);
    expect(
      commitTableCellRange(view, { ...firstBodyCellAddress(view), rowIndex: 1 }, [
        ["甲\n乙", "a|b"],
      ]),
    ).toBe("applied");
    // 既有行不动；新行写入视觉换行的标准写法。
    expect(text()).toBe(
      "| A | B |\n| --- | --- |\n| 甲<BR />乙 | a\\|b |\n| 甲<br>乙 | a\\|b |\n\n后文",
    );
    view.destroy();
  });

  it("异文写入只占一步历史：一次撤销回到原文，一次重做回到写入结果", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲<BR />乙 | a\\|b |\n| 丙 | 丁 |\n\n后文";
    const { view, text } = createHistoryView(doc);
    expect(
      commitTableCellRange(view, firstBodyCellAddress(view), [
        ["甲\n乙", "改"],
        ["丙", "丁"],
      ]),
    ).toBe("applied");
    const written = text();
    expect(written).toBe("| A | B |\n| --- | --- |\n| 甲<BR />乙 | 改 |\n| 丙 | 丁 |\n\n后文");
    expect(undo(view)).toBe(true);
    expect(text()).toBe(doc);
    expect(redo(view)).toBe(true);
    expect(text()).toBe(written);
    view.destroy();
  });
});
