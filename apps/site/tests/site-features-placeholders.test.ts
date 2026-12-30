// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSiteFeaturesCopy } from "../app/site-features/copy";
import {
  parseDocumentPreviewLines,
  StaticDocumentPreview,
} from "../app/site-features/document-preview";
import { FocusDetailPlaceholder } from "../app/site-features/focus-detail-shell";
import {
  createSearchDetailModel,
  SearchDetailPlaceholder,
} from "../app/site-features/search-detail-view";
import { FOCUS_DETAIL_SAMPLE, getSampleMarkdown } from "../app/site-features/showcase-samples";

function render(element: ReactElement) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Site workspaces use Next's automatic JSX runtime; Vitest transforms them with the classic global.
  vi.stubGlobal("React", React);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    unmount() {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    },
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

const featureDir = join(dirname(fileURLToPath(import.meta.url)), "../app/site-features");
const featureSource = (name: string) => readFileSync(join(featureDir, name), "utf8");

describe("layout reservation guardrails", () => {
  it("uses shared placeholder shells instead of fixed skeleton heights", () => {
    const css = featureSource("site-features.css");
    expect(css).not.toContain("sf-stage-skeleton");
    expect(css).toContain(".site-live-editor-cm .cm-content,\n.site-features .sf-doc-reserve");
    expect(css).toContain(".sf-doc-reserve__widget-buffer");
    expect(css).toContain("calc(var(--theme-editor-line-height, 1.68) * 0.5)");
    // The options keep a 44px touch target; the loading sheet must not reserve a fixed height.
    expect(featureSource("theme-preview.css")).not.toMatch(
      /\.sf-theme-sheet__body\s*\{[^}]*min-block-size/,
    );

    const details = featureSource("feature-details.tsx");
    expect(details).toContain("SearchDetailPlaceholder");
    expect(details).toContain("FocusDetailPlaceholder");
    expect(details).toContain("loading: SearchDetailFallback");
    expect(details).toContain("loading: FocusDetailFallback");
    expect(details).not.toContain("StageSkeleton");
    expect(featureSource("focus-detail-editor.tsx")).toContain(
      "<FocusDetailShell copy={copy} mounted stageRef={stageRef}>",
    );
    expect(featureSource("focus-detail-shell.tsx")).toContain("data-focus-placeholder");

    const theme = featureSource("theme-preview.tsx");
    expect(theme.match(/ThemeDocumentPlaceholder/g)?.length).toBeGreaterThanOrEqual(3);
    expect(theme).toContain("loading: ThemeEditorFallback");
    expect(theme).toContain("function ThemeEditorFallback()");
    expect(theme).toContain("useSiteFeaturesCopy");
    expect(theme).toContain("placeholder={<ThemeDocumentPlaceholder copy={copy} />}");
    expect(theme).toContain('className="sf-live-editor" aria-hidden="true"');
  });
});

describe("lazy preview placeholders", () => {
  it("parses the focus document into kinded lines for the static mirror", () => {
    for (const locale of ["zh", "en"] as const) {
      const markdown = getSampleMarkdown(FOCUS_DETAIL_SAMPLE, locale);
      const lines = parseDocumentPreviewLines(markdown);
      expect(lines).toHaveLength(markdown.split("\n").length);
      expect(lines[0]).toMatchObject({ kind: "heading", level: 1 });
      expect(lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "blank" }),
          expect.objectContaining({ kind: "paragraph-separator" }),
          expect.objectContaining({ kind: "quote" }),
          expect.objectContaining({ kind: "paragraph" }),
        ]),
      );
    }
    expect(parseDocumentPreviewLines("prose\n\nprose")).toEqual([
      { kind: "paragraph", text: "prose" },
      { kind: "paragraph-separator" },
      { kind: "paragraph", text: "prose" },
    ]);
    expect(parseDocumentPreviewLines("- item")[0]).toMatchObject({ kind: "list-item" });
  });

  it("shares the same initial search model between the placeholder and live demo", () => {
    for (const locale of ["en-US", "zh-CN"]) {
      const copy = getSiteFeaturesCopy(locale);
      const query = copy.sections.details.visuals.search.defaultQuery;
      const model = createSearchDetailModel(copy, query, "");
      expect(model.hasQuery).toBe(true);
      expect(model.result.total).toBeGreaterThan(0);
      expect(model.active).not.toBeNull();
      expect(model.active?.id).toBe(model.result.flat[0]?.id);
      expect(model.activeDoc).not.toBeNull();
      expect(model.lines.length).toBeGreaterThan(0);
    }
  });

  it("renders the search placeholder inert, hidden from assistive tech, with no duplicate controls", () => {
    const { host, unmount } = render(
      createElement(SearchDetailPlaceholder, { copy: getSiteFeaturesCopy("en-US") }),
    );
    try {
      const root = host.querySelector(".sf-search");
      expect(root?.getAttribute("data-search-placeholder")).toBe("true");
      expect(root?.getAttribute("aria-hidden")).toBe("true");
      expect(root?.hasAttribute("inert")).toBe(true);
      expect(host.querySelectorAll("input, button, [tabindex]")).toHaveLength(0);
      expect(host.textContent).toContain("Morning on the Desk");
      expect(host.textContent).toContain("Workspace ·");
    } finally {
      unmount();
    }
  });

  it("renders the focus placeholder in the shared shell without exposing the live editor", () => {
    const { host, unmount } = render(
      createElement(FocusDetailPlaceholder, { copy: getSiteFeaturesCopy("zh-CN") }),
    );
    try {
      const shell = host.querySelector("[data-focus-placeholder='true']");
      expect(shell?.getAttribute("aria-hidden")).toBe("true");
      expect(host.querySelector("[data-focus-editor]")).toBeNull();
      expect(host.querySelectorAll("input, button, [tabindex]")).toHaveLength(0);
      expect(host.querySelector(".sf-focus-editor__bar")?.textContent).toContain("专注小练.md");
      expect(host.textContent).toContain("专注写作");
      expect(host.textContent).toContain("关掉无关的窗口");
    } finally {
      unmount();
    }
  });

  it("renders the static document mirror with the editor's heading line-box struts", () => {
    const markdown = getSampleMarkdown(FOCUS_DETAIL_SAMPLE, "en");
    const { host, unmount } = render(createElement(StaticDocumentPreview, { markdown }));
    try {
      const preview = host.querySelector(".sf-doc-reserve");
      expect(preview?.getAttribute("aria-hidden")).toBe("true");
      expect(preview?.querySelector(".sf-doc-reserve__fold-toggle")).not.toBeNull();
      expect(preview?.querySelector(".sf-doc-reserve__widget-buffer")).not.toBeNull();
      expect(preview?.querySelectorAll(".sf-doc-reserve__line")).toHaveLength(
        parseDocumentPreviewLines(markdown).length,
      );
      expect(host.querySelectorAll("button, input")).toHaveLength(0);
    } finally {
      unmount();
    }
  });
});
