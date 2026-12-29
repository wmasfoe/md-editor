// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const service = { dispose: vi.fn() };
  return {
    service,
    importStarted: Promise.withResolvers<void>(),
    importReady: Promise.withResolvers<void>(),
    createService: vi.fn(() => service),
  };
});

vi.mock("../../../src/app/search/workspace-search-bundle", async () => {
  mocks.importStarted.resolve();
  await mocks.importReady.promise;
  return { createDesktopWorkspaceSearch: mocks.createService };
});
vi.mock("../../../src/app/controller/sidebar-visibility", () => ({}));
vi.mock("../../../src/app/runtime/editor-runtime", () => ({}));
vi.mock("../../../src/app/stores/file-tree-store", () => ({}));

import { useWorkspaceSearchWindow } from "../../../src/app/controller/use-workspace-search-window";
import { useWorkspaceSearchUiStore } from "../../../src/app/stores/workspace-search-ui-store";

it("creates a service only for the current window when activation outlasts its first owner", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = useWorkspaceSearchUiStore;
  const initialState = store.getState();
  const first = createRoot(document.createElement("div"));
  const current = createRoot(document.createElement("div"));
  let search: ReturnType<typeof useWorkspaceSearchWindow> | undefined;
  function Probe() {
    search = useWorkspaceSearchWindow();
    return null;
  }

  try {
    await act(async () => first.render(createElement(Probe)));
    expect(search?.workspaceSearch).toBeNull();
    expect(mocks.createService).not.toHaveBeenCalled();
    await act(async () => store.getState().activateSearch());
    await mocks.importStarted.promise;
    await act(async () => first.unmount());
    await act(async () => current.render(createElement(Probe)));
    expect(search?.workspaceSearch).toBeNull();

    await act(async () => {
      mocks.importReady.resolve();
      await vi.dynamicImportSettled();
    });
    expect(search?.workspaceSearch).toBe(mocks.service);
    expect(mocks.createService).toHaveBeenCalledTimes(1);
    expect(mocks.service.dispose).not.toHaveBeenCalled();
    await act(async () => store.getState().requestSearch("again"));
    expect(mocks.createService).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => {
      first.unmount();
      current.unmount();
    });
    store.setState(initialState);
    vi.unstubAllGlobals();
  }
  expect(mocks.service.dispose).toHaveBeenCalledTimes(1);
});
