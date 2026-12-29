// @vitest-environment jsdom
import { act, createElement } from "react";
import type * as AppUi from "@md-editor/app-ui";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runtime } from "../../src/app/runtime/editor-runtime";
import { CommandPalette } from "../../src/components/CommandPalette";
import {
  DesktopEditorActionsContext,
  type DesktopEditorActions,
} from "../../src/app/context/DesktopEditorActionsContext";

vi.mock("@md-editor/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock("@md-editor/app-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof AppUi>();
  return { ...actual, formatKeymapParts: (key: string) => [key] };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const asyncNoop = async () => {};

const yes = () => true;
const editorAndHostActions = {
  exportHtml: yes,
  exportPdf: yes,
  copyAsHtml: yes,
  checkLinks: yes,
  openCjkTypography: yes,
  toggleSourceMode: yes,
  showWysiwygMode: yes,
  toggleFocusMode: yes,
  toggleTypewriterMode: yes,
  moveBlockUp: yes,
  moveBlockDown: yes,
  duplicateBlock: yes,
  deleteBlock: yes,
  runMarkdownLint: yes,
  fixAllMarkdownLint: yes,
  clearMarkdownLint: yes,
  executeFormatting: yes,
  openFind: yes,
  openReplace: yes,
  newDocument: yes,
  openDocument: yes,
  openRecentDocument: yes,
  openFolder: yes,
  saveDocument: yes,
  saveDocumentAs: yes,
  openDocumentHistory: yes,
  openSettings: yes,
  openAbout: yes,
  toggleSidebarPrimary: yes,
  continueAiWriting: yes,
  fixAiGrammar: yes,
  openInsertTableDialog: yes,
  openMdxComponentMenu: yes,
  insertMermaidFlowchart: yes,
  insertMermaidSequence: yes,
};

const actions: DesktopEditorActions = {
  workspaceSearch: null,
  workspaceNavigation: {
    origin: null,
    clear: noop,
    navigate: async () => false,
    openFile: async () => false,
    returnToOrigin: async () => false,
    bindRevealTreeMember: () => noop,
  },
  getOpenedSource: () => null,
  decideDiscard: async () => ({ kind: "cancelled" }),
  replaceDocument: () => undefined,
  dispatchCommand: asyncNoop,
  saveForImageInsertion: async () => ({ status: "did-not-save" }),
  getCommandContext: () => ({
    document: runtime.document,
    actions: editorAndHostActions as never,
  }),
  openDocumentFromTree: asyncNoop,
  openDocumentAtSourceLine: asyncNoop,
  openRecentFile: asyncNoop,
  openWysiwygLink: asyncNoop,
  runEditorUpdateAction: asyncNoop,
  insertBlock: () => false,
  applyCjkTypography: noop,
  prepareWorkspaceImageRefresh: () => undefined,
  openAbout: asyncNoop,
  resolveExternalConflict: asyncNoop,
};

let container: HTMLDivElement;
let root: Root;
let initialSnapshot: ReturnType<typeof runtime.document.getSnapshot>;

async function renderPalette() {
  await act(async () => {
    root.render(
      createElement(
        DesktopEditorActionsContext.Provider,
        { value: actions },
        createElement(CommandPalette, {
          open: true,
          onClose: noop,
          onRun: noop,
        }),
      ),
    );
  });
}

beforeEach(async () => {
  initialSnapshot = runtime.document.getSnapshot();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await renderPalette();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  runtime.document.replaceDocument(
    {
      markdown: initialSnapshot.markdown,
      savedMarkdown: initialSnapshot.savedMarkdown,
      filePath: initialSnapshot.filePath,
      mode: initialSnapshot.mode,
      replaceIntent: "same",
    },
    { kind: "command", commandId: "test.restorePaletteDocument" },
  );
});

describe("CommandPalette context and live availability", () => {
  it("uses the real command context and updates on register/unregister", async () => {
    expect(document.body.textContent).toContain("Insert Table");
    expect(document.body.textContent).toContain("Bold");

    let dispose = noop;
    await act(async () => {
      dispose = runtime.commands.register({
        id: "test.palette.probe",
        title: "Palette Probe Registered",
        placement: ["command-palette"],
        when: (context) => typeof context.actions?.executeFormatting === "function",
        run: () => undefined,
      }).dispose;
    });
    expect(document.body.textContent).toContain("Palette Probe Registered");

    await act(async () => dispose());
    expect(document.body.textContent).not.toContain("Palette Probe Registered");
  });

  it("re-evaluates when availability changes with the document snapshot", async () => {
    let available = true;
    let dispose = noop;
    await act(async () => {
      dispose = runtime.commands.register({
        id: "test.palette.when",
        title: "Palette Probe Conditional",
        placement: ["command-palette"],
        when: () => available,
        run: () => undefined,
      }).dispose;
    });
    try {
      await act(async () => {
        runtime.document.replaceDocument(
          { markdown: "probe-a\n", replaceIntent: "same" },
          { kind: "command", commandId: "test.triggerPaletteRefresh" },
        );
      });
      expect(document.body.textContent).toContain("Palette Probe Conditional");

      available = false;
      await act(async () => {
        runtime.document.replaceDocument(
          { markdown: "probe-b\n", replaceIntent: "same" },
          { kind: "command", commandId: "test.triggerPaletteRefresh" },
        );
      });
      expect(document.body.textContent).not.toContain("Palette Probe Conditional");
    } finally {
      await act(async () => dispose());
    }
  });

  it("does not read document snapshots or recompute commands while closed", async () => {
    const getCommandContext = vi.fn(actions.getCommandContext);
    await act(async () => {
      root.render(
        createElement(
          DesktopEditorActionsContext.Provider,
          { value: actions },
          createElement(CommandPalette, {
            open: false,
            onClose: noop,
            onRun: noop,
            getCommandContext,
          }),
        ),
      );
    });
    expect(getCommandContext).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Insert Table");

    await act(async () => {
      runtime.document.replaceDocument(
        { markdown: "closed-probe\n", replaceIntent: "same" },
        { kind: "command", commandId: "test.closedPaletteRefresh" },
      );
    });
    expect(getCommandContext).not.toHaveBeenCalled();

    await act(async () => {
      root.render(
        createElement(
          DesktopEditorActionsContext.Provider,
          { value: actions },
          createElement(CommandPalette, {
            open: true,
            onClose: noop,
            onRun: noop,
            getCommandContext,
          }),
        ),
      );
    });
    expect(getCommandContext).toHaveBeenCalled();
    expect(document.body.textContent).toContain("Insert Table");
  });
});
