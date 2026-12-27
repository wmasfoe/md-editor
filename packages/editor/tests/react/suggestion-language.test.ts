// @vitest-environment jsdom
import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import {
  syntaxPluginHostPortsFacet,
  type EditorMessageTranslator,
} from "@md-editor/plugin-sdk/syntax";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { CodeMirrorEditorPorts } from "../../src/index.ts";
import { CodeMirrorEditor, type CodeMirrorEditorProps } from "../../src/react/index.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// JSDOM lacks range geometry used by CodeMirror's scheduled measurement.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

const translated =
  (name: string): EditorMessageTranslator =>
  (key, fallback) =>
    key === "editor.suggestion.originalTextAria" ? name : fallback;

type Translations = Pick<CodeMirrorEditorProps, "syntaxPluginHostPorts" | "translateEditorMessage">;

async function mount(initial: Translations) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => root.unmount());
    container.remove();
  });
  const doc = createDocumentState({ markdown: "old text", mode: "wysiwyg" });
  const accepted = vi.fn();
  const connected = vi.fn<(ports: CodeMirrorEditorPorts | null) => void>();
  const render = (language: string, props: Translations) =>
    act(() =>
      root.render(
        createElement(CodeMirrorEditor, {
          ...props,
          language,
          document: doc,
          onSuggestionAccepted: accepted,
          onRendererPortsChange: connected,
        }),
      ),
    );
  await render("en", initial);
  const ports = connected.mock.calls[0][0]!;
  const view = EditorView.findFromDOM(container.querySelector(".cm-content")!)!;
  ports.setSelection(0, 3);
  ports.showSuggestion({
    items: [
      { id: "first", from: 0, to: 3, originalText: "old", text: "new", badge: "Proofread" },
      { id: "second", from: 4, to: 8, originalText: "text", text: "copy" },
    ],
  });
  const queue = ports.getSuggestion();
  const selection = ports.getSelectionSnapshot();
  const before = doc.getSnapshot();
  function originalLabel() {
    const original = container.querySelector('.cm-md-ai-diff-deleted[role="group"]');
    expect(original?.textContent).toBe("old");
    expect(connected).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".cm-content")).toBe(view.contentDOM);
    expect(ports.getSelectionSnapshot()).toEqual(selection);
    expect(ports.getSuggestion()).toEqual(queue);
    expect(doc.getSnapshot()).toBe(before);
    expect(view.state.doc.toString()).toBe("old text");
    expect(accepted).not.toHaveBeenCalled();
    return original?.getAttribute("aria-label");
  }
  return { render, originalLabel, view, ports, accepted, doc };
}

it("reads the latest plugin closure on language changes and preserves read-only suggestions", async () => {
  const props = (language: string) => ({
    syntaxPluginHostPorts: { translateEditorMessage: translated(language + " passage") },
    translateEditorMessage: translated("top level"),
  });
  const { render, originalLabel, view, ports, accepted, doc } = await mount(props("en"));
  expect(originalLabel()).toBe("en passage");
  const lock = new Compartment();
  view.dispatch({ effects: StateEffect.appendConfig.of(lock.of(EditorState.readOnly.of(true))) });
  await render("ja", props("ja"));
  expect(originalLabel()).toBe("ja passage");
  expect(ports.acceptSuggestion()).toBe(false);
  expect(originalLabel()).toBe("ja passage");
  view.dispatch({ effects: lock.reconfigure([]) });
  await act(() => {
    expect(ports.acceptSuggestion()).toBe(true);
  });
  await render("zh", props("zh"));
  expect(doc.getSnapshot().markdown).toBe("new text");
  expect(ports.getSuggestion()?.activeIndex).toBe(1);
  expect(accepted).toHaveBeenCalledTimes(1);
  expect(accepted).toHaveBeenCalledWith({
    id: "first",
    from: 0,
    to: 3,
    originalText: "old",
    text: "new",
  });
});

it("falls back to the current top-level translator and then English until the plugin returns", async () => {
  const plugin = { translateEditorMessage: translated("plugin") };
  const { render, originalLabel } = await mount({ syntaxPluginHostPorts: plugin });
  expect(originalLabel()).toBe("plugin");
  await render("ja", { syntaxPluginHostPorts: {}, translateEditorMessage: translated("editor") });
  expect(originalLabel()).toBe("editor");
  await render("zh", {});
  expect(originalLabel()).toBe("Original text suggested for replacement");
  await render("en", { syntaxPluginHostPorts: { translateEditorMessage: translated("restored") } });
  expect(originalLabel()).toBe("restored");
});

it("keeps default host ports when omitted and reads the latest top-level closure", async () => {
  const { render, originalLabel, view } = await mount({
    translateEditorMessage: translated("en editor"),
  });
  expect(view.state.facet(syntaxPluginHostPortsFacet).openMediaViewer).toBeTypeOf("function");
  expect(originalLabel()).toBe("en editor");
  await render("ja", { translateEditorMessage: translated("ja editor") });
  expect(originalLabel()).toBe("ja editor");
  await render("zh", {
    syntaxPluginHostPorts: { translateEditorMessage: translated("added plugin") },
  });
  expect(originalLabel()).toBe("added plugin");
});

it("keeps explicitly empty host ports when a translator is added", async () => {
  const { render, originalLabel, view } = await mount({ syntaxPluginHostPorts: {} });
  expect(view.state.facet(syntaxPluginHostPortsFacet).openMediaViewer).toBeUndefined();
  await render("ja", { syntaxPluginHostPorts: { translateEditorMessage: translated("added") } });
  expect(originalLabel()).toBe("added");
  expect(view.state.facet(syntaxPluginHostPortsFacet).openMediaViewer).toBeUndefined();
});

it("refreshes a stable plugin translator that reads the current locale", async () => {
  let locale = "en";
  const translateEditorMessage: EditorMessageTranslator = (key, fallback) =>
    translated(locale)(key, fallback);
  const props = { syntaxPluginHostPorts: { translateEditorMessage } };
  const { render, originalLabel } = await mount(props);
  expect(originalLabel()).toBe("en");
  locale = "ja";
  await render("ja", props);
  expect(originalLabel()).toBe("ja");
});

it("keeps frozen host ports and their receivers while localizing each editor independently", async () => {
  const revealed = vi.fn();
  class HostPorts {
    readonly #label: string;

    constructor(label: string) {
      this.#label = label;
    }

    translateEditorMessage(key: string, fallback: string) {
      return translated(this.#label)(key, fallback);
    }

    revealCodeBlockSource({ recordId }: { readonly recordId: string }) {
      revealed(this.#label, recordId);
    }
  }

  const hostPorts = Object.freeze(new HostPorts("shared original"));
  const first = await mount({ syntaxPluginHostPorts: hostPorts });
  const second = await mount({ syntaxPluginHostPorts: hostPorts });

  expect(first.originalLabel()).toBe("shared original");
  expect(second.originalLabel()).toBe("shared original");
  const replacement = Object.freeze(new HostPorts("new original"));
  expect(first.view.state.facet(syntaxPluginHostPortsFacet)).toBe(hostPorts);
  await first.render("en", { syntaxPluginHostPorts: replacement });
  expect(first.originalLabel()).toBe("new original");
  expect(second.originalLabel()).toBe("shared original");

  const installedPorts = first.view.state.facet(syntaxPluginHostPortsFacet);
  expect(installedPorts).toBe(replacement);
  expect(second.view.state.facet(syntaxPluginHostPortsFacet)).toBe(hostPorts);
  installedPorts.revealCodeBlockSource?.({ recordId: "fence" });
  expect(revealed.mock.calls).toEqual([["new original", "fence"]]);

  const stateWithReplacement = first.view.state;
  await first.render("en", { syntaxPluginHostPorts: replacement });
  expect(first.view.state).toBe(stateWithReplacement);
});

it("leaves a top-level translator replacement to the next editor transaction", async () => {
  const syntaxPluginHostPorts = Object.freeze({});
  const { render, originalLabel, view } = await mount({
    syntaxPluginHostPorts,
    translateEditorMessage: translated("before"),
  });
  const initialState = view.state;
  await render("en", { syntaxPluginHostPorts, translateEditorMessage: translated("after") });
  expect(view.state).toBe(initialState);
  expect(originalLabel()).toBe("before");

  view.dispatch({});
  expect(originalLabel()).toBe("after");
  expect(view.state.facet(syntaxPluginHostPortsFacet)).toBe(syntaxPluginHostPorts);
});
