// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  BUILT_IN_DARK_THEME_OPTIONS,
  BUILT_IN_LIGHT_THEME_OPTIONS,
  builtInThemeCss,
} from "@md-editor/app-ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSiteFeaturesCopy } from "../app/site-features/copy";
import { PREVIEW_THEME_CSS, PREVIEW_THEMES } from "../app/site-features/theme-preview-palettes";
import { useSiteThemePreview } from "../app/site-features/use-site-theme";

const documentRoot = document.documentElement;
const host = document.createElement("div");
const media = Object.assign(new EventTarget(), { matches: false });
let root: ReturnType<typeof createRoot>;
let preview: ReturnType<typeof useSiteThemePreview>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => media);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  delete documentRoot.dataset.theme;
  media.matches = false;
  vi.unstubAllGlobals();
});

function Preview() {
  preview = useSiteThemePreview();
  return null;
}

it("separates hover from selection and resets both on each shell theme application", async () => {
  documentRoot.dataset.theme = "dark";
  act(() => root.render(createElement(Preview)));
  expect(preview.selected).toBe("charcoal-dark");

  act(() => preview.setHovered("kami-light"));
  expect(preview.hovered).toBe("kami-light");
  expect(preview.selected).toBe("charcoal-dark");

  act(() => preview.select("night-dark"));
  expect(preview.selected).toBe("night-dark");
  expect(preview.hovered).toBeUndefined();
  expect(documentRoot.dataset.theme).toBe("dark");

  act(() => preview.setHovered("paper-light"));
  await act(async () => {
    documentRoot.dataset.theme = "dark";
  });
  expect(preview.selected).toBe("charcoal-dark");
  expect(preview.hovered).toBeUndefined();

  await act(async () => {
    documentRoot.dataset.theme = "light";
  });
  expect(preview.selected).toBe("paper-light");
});

it("uses the system scheme until the shell sets its own resolved theme", async () => {
  media.matches = true;
  act(() => root.render(createElement(Preview)));
  expect(preview.selected).toBe("charcoal-dark");

  media.matches = false;
  act(() => media.dispatchEvent(new Event("change")));
  expect(preview.selected).toBe("paper-light");

  await act(async () => {
    documentRoot.dataset.theme = "light";
  });
  act(() => preview.select("night-dark"));
  media.matches = true;
  act(() => media.dispatchEvent(new Event("change")));
  expect(preview.selected).toBe("night-dark");
});

it("uses the product theme order, labels and swatch tokens in local CSS only", () => {
  expect(PREVIEW_THEMES).toEqual(["paper-light", "charcoal-dark", "kami-light", "night-dark"]);
  expect(PREVIEW_THEME_CSS).not.toContain(":root");

  const builtIns = [...BUILT_IN_LIGHT_THEME_OPTIONS, ...BUILT_IN_DARK_THEME_OPTIONS];
  const zh = getSiteFeaturesCopy("zh").sections.preview.themes;
  const en = getSiteFeaturesCopy("en").sections.preview.themes;
  expect(PREVIEW_THEMES.map((id) => zh[id])).toEqual(
    PREVIEW_THEMES.map((id) => builtIns.find((option) => option.id === id)?.label),
  );
  expect(PREVIEW_THEMES.map((id) => en[id])).toEqual([
    "Paper",
    "Charcoal",
    "Kami (Paper)",
    "Night",
  ]);

  const style = document.createElement("style");
  style.textContent = PREVIEW_THEME_CSS;
  document.head.append(style);
  try {
    const rules = Array.from(style.sheet?.cssRules ?? []) as CSSStyleRule[];
    expect(rules).toHaveLength(PREVIEW_THEMES.length);
    for (const [index, id] of PREVIEW_THEMES.entries()) {
      expect(rules[index].selectorText.split(", ")[0]).toBe(
        `.sf-theme-preview [data-preview-theme="${id}"]`,
      );
      for (const token of ["--theme-surface", "--theme-text", "--theme-primary"]) {
        const expected = builtInThemeCss(id).match(new RegExp(`${token}: ([^;]+);`))?.[1];
        expect(rules[index].style.getPropertyValue(token).trim()).toBe(expected);
      }
    }
  } finally {
    style.remove();
  }
});
