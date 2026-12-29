// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useSiteThemePreview } from "../app/site-features/use-site-theme";

function Preview() {
  const [theme, setTheme] = useSiteThemePreview();
  return createElement("button", { onClick: () => setTheme("light") }, theme);
}

it("follows each site theme application, including an unchanged color scheme", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  const documentRoot = document.documentElement;
  const host = document.createElement("div");
  const root = createRoot(host);
  documentRoot.dataset.theme = "dark";

  try {
    act(() => root.render(createElement(Preview)));
    expect(host.textContent).toBe("dark");

    act(() => host.querySelector("button")?.click());
    expect(host.textContent).toBe("light");
    expect(documentRoot.dataset.theme).toBe("dark");

    await act(async () => {
      documentRoot.dataset.theme = "dark";
    });
    expect(host.textContent).toBe("dark");

    await act(async () => {
      documentRoot.dataset.theme = "light";
    });
    expect(host.textContent).toBe("light");
  } finally {
    act(() => root.unmount());
    delete documentRoot.dataset.theme;
    vi.unstubAllGlobals();
  }
});
