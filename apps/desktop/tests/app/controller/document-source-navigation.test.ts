// @vitest-environment jsdom
import { createDocumentState, type DocumentSnapshot } from "@md-editor/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDocumentSourceNavigation,
  type DocumentSourceNavigationDeps,
} from "../../../src/app/controller/use-document-source-navigation";
import { extractReferenceSource } from "../../../src/app/references/reference-extraction";
import type { ReferenceLocation } from "../../../src/app/references/reference-index";
import {
  beginWorkspaceNavigation,
  endWorkspaceNavigation,
} from "../../../src/app/stores/file-tree-store";
import { useDocumentUiStore } from "../../../src/app/stores/document-ui-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;

beforeEach(() => {
  useDocumentUiStore.getState().closeAssetPreview();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const MARKDOWN = "[reference](./B.md)\n";

function location(sourcePath: string, markdown = MARKDOWN, index = 0): ReferenceLocation {
  const extracted = extractReferenceSource(markdown);
  return {
    sourcePath,
    ...extracted.references[index]!,
    line: extracted.lines[index]!,
    occurrence: extracted.occurrences[index],
  };
}

async function mountNavigation(filePath: string | null, markdown = MARKDOWN) {
  let snapshot = createDocumentState({ filePath, markdown }).getSnapshot();
  const update = (patch: Partial<DocumentSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
  };
  const scrollToLine = vi.fn();
  const open = vi.fn(async (path: string) => ({ filePath: path, markdown: MARKDOWN }));
  const confirm = vi.fn(async () => true);
  const arePathsEquivalent = vi.fn(async (_left: string, _right: string) => false);
  const refresh = vi.fn(async (_path: string) => {});
  const replace = vi.fn((document: { filePath: string; markdown: string }) => {
    update({ ...document, documentGeneration: snapshot.documentGeneration + 1 });
  });
  const deps: DocumentSourceNavigationDeps = {
    openWorkspaceDocumentAtPath: async (path, { signal }) => {
      const initial = snapshot;
      if (!(await confirm()) || signal.aborted) return null;
      const authorized = snapshot;
      const document = await open(path);
      if (
        signal.aborted ||
        initial.documentGeneration !== snapshot.documentGeneration ||
        initial.contentRevision !== snapshot.contentRevision ||
        authorized.filePath !== snapshot.filePath
      )
        return null;
      replace(document);
      const landed = snapshot;
      await refresh(document.filePath);
      return landed;
    },
    getRendererPorts: () =>
      ({
        status: "available",
        ports: {
          scrollToLine,
          isComposing: () => false,
          getSelectionSnapshot: () => ({
            documentGeneration: snapshot.documentGeneration,
            contentRevision: snapshot.contentRevision,
          }),
        },
      }) as unknown as ReturnType<DocumentSourceNavigationDeps["getRendererPorts"]>,
    getSnapshot: () => snapshot,
    arePathsEquivalent,
  };
  let run: ((target: ReferenceLocation) => Promise<void>) | undefined;
  function Probe() {
    run = useDocumentSourceNavigation(deps);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return { run: run!, update, confirm, open, replace, refresh, scrollToLine, arePathsEquivalent };
}

describe("reference source navigation", () => {
  it("treats native Windows paths and normalized index paths as the same open document", async () => {
    const host = await mountNavigation("D:\\notes\\a.md");
    await host.run(location("D:/notes/a.md"));
    expect(host.scrollToLine).toHaveBeenCalledWith(1);
    expect(host.confirm).not.toHaveBeenCalled();
    expect(host.arePathsEquivalent).not.toHaveBeenCalled();
    expect(host.open).not.toHaveBeenCalled();
  });

  it("recognizes an alias of the current document using the platform's identity check", async () => {
    const host = await mountNavigation("/ws/a.md");
    host.arePathsEquivalent.mockResolvedValueOnce(true);
    await host.run(location("/ws/alias.md"));
    expect(host.arePathsEquivalent).toHaveBeenCalledWith("/ws/a.md", "/ws/alias.md");
    expect(host.scrollToLine).toHaveBeenCalledWith(1);
    expect(host.confirm).not.toHaveBeenCalled();
    expect(host.open).not.toHaveBeenCalled();
  });

  it("scrolls using the path returned by opening an alias", async () => {
    const host = await mountNavigation("/ws/other.md");
    host.open.mockResolvedValueOnce({ filePath: "/ws/actual.md", markdown: MARKDOWN });
    await host.run(location("/ws/alias.md"));
    expect(host.refresh).toHaveBeenCalledWith("/ws/actual.md");
    expect(host.scrollToLine).toHaveBeenCalledWith(1);
  });

  it("continues opening when confirmation saves an untitled draft for the first time", async () => {
    const host = await mountNavigation(null);
    host.confirm.mockImplementationOnce(async () => {
      host.update({ filePath: "/ws/newly-saved.md", stateRevision: 1 });
      return true;
    });
    await host.run(location("/ws/a.md"));
    expect(host.confirm).toHaveBeenCalledTimes(1);
    expect(host.open).toHaveBeenCalledWith("/ws/a.md");
    expect(host.scrollToLine).toHaveBeenCalledWith(1);
  });

  it("does not apply a delayed read after the user switches to another draft", async () => {
    const host = await mountNavigation("/ws/a.md");
    let resolveOpen!: (document: { filePath: string; markdown: string }) => void;
    host.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const pending = host.run(location("/ws/b.md"));
    await vi.waitFor(() => expect(host.open).toHaveBeenCalledWith("/ws/b.md"));
    host.update({ filePath: "/ws/c.md", markdown: "Draft C", documentGeneration: 1 });
    resolveOpen({ filePath: "/ws/b.md", markdown: MARKDOWN });
    await pending;
    expect(host.replace).not.toHaveBeenCalled();
    expect(host.scrollToLine).not.toHaveBeenCalled();
  });

  it("does not scroll a different document after a delayed folder refresh", async () => {
    const host = await mountNavigation("/ws/other.md");
    host.refresh.mockImplementationOnce(async () => {
      host.update({ filePath: "/ws/other.md", documentGeneration: 9 });
    });
    await host.run(location("/ws/a.md"));
    expect(host.replace).toHaveBeenCalledTimes(1);
    expect(host.scrollToLine).not.toHaveBeenCalled();
  });

  it("does not scroll when a later navigation starts and ends before the open returns", async () => {
    const host = await mountNavigation("/ws/other.md");
    host.refresh.mockImplementationOnce(async () => {
      const newer = beginWorkspaceNavigation();
      endWorkspaceNavigation(newer);
    });
    await host.run(location("/ws/a.md"));
    expect(host.replace).toHaveBeenCalledTimes(1);
    expect(host.scrollToLine).not.toHaveBeenCalled();
  });

  it("does not scroll behind an asset preview opened before the open returns", async () => {
    const host = await mountNavigation("/ws/other.md");
    host.refresh.mockImplementationOnce(async () => {
      useDocumentUiStore.getState().openAssetPath("/ws/image.png");
    });
    await host.run(location("/ws/a.md"));
    expect(host.replace).toHaveBeenCalledTimes(1);
    expect(host.scrollToLine).not.toHaveBeenCalled();
  });

  it("locates the same occurrence after CRLF normalization and intervening line insertions", async () => {
    const disk = `${"paragraph\r\n".repeat(40)}${MARKDOWN}${MARKDOWN}`;
    const host = await mountNavigation("/ws/a.md", `Inserted\n\n${disk}`);
    await host.run(location("/ws/a.md", disk, 1));
    expect(host.scrollToLine).toHaveBeenCalledWith(44);
  });

  it("reports a changed occurrence when identical references have been removed", async () => {
    const host = await mountNavigation("/ws/a.md");
    await expect(host.run(location("/ws/a.md", MARKDOWN.repeat(2), 1))).rejects.toThrow(
      "The selected Markdown reference has changed",
    );
    expect(host.scrollToLine).not.toHaveBeenCalled();
  });
});
