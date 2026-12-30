// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_SETTINGS, DEFAULT_STYLE_LEARNING_SETTINGS } from "@md-editor/ai";

const mocks = vi.hoisted(() => ({
  verifyWorkspace: vi.fn(async () => true),
  setScope: vi.fn(async (_root: string | null, _session: number) => {}),
  install: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => vi.fn()), emit: vi.fn() }));
vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@md-editor/ai/style-engine", () => ({
  StyleLearningEngine: class {
    verifyWorkspace = mocks.verifyWorkspace;
    run = vi.fn(async () => ({ status: "skipped" }));
  },
}));
vi.mock("../../../src/desktop/folder-watcher-events", () => ({
  listenToFolderChanged: () => vi.fn(),
  setWorkspaceStyleScope: mocks.setScope,
  watchFolder: mocks.install,
  unwatchFolder: mocks.stop,
}));
vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: {
      ai: {
        ...DEFAULT_AI_SETTINGS,
        styleLearning: { ...DEFAULT_STYLE_LEARNING_SETTINGS, enabled: true },
      },
    },
  }),
}));
vi.mock("../../../src/app/ai/local-ai-model", () => ({
  desktopLocalAiBridge: {},
  onLocalAiUse: () => vi.fn(),
  readLocalAiModelStatus: vi.fn(async () => ({ status: "unavailable" })),
}));
vi.mock("../../../src/app/ai/style-learning/use-style-learning-data", () => ({
  useStyleLearningData: vi.fn(),
}));
vi.mock("../../../src/app/ai/style-learning/style-exclusions", () => ({
  moveStyleExclusions: vi.fn(async () => undefined),
  undoStyleRelinkTo: vi.fn(async () => undefined),
}));

import { useStyleLearning } from "../../../src/app/ai/style-learning/use-style-learning";
import { useStyleLearningStore } from "../../../src/app/ai/style-learning/style-learning-store";
import { folderWatchLifecycle } from "../../../src/app/stores/folder-watch-lifecycle";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";

let root: Root;

function Probe() {
  useStyleLearning({ openDocumentFromTree: vi.fn(async () => undefined) });
  return null;
}

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await act(async () => Promise.resolve());
  }
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.verifyWorkspace.mockResolvedValue(true);
  mocks.setScope.mockResolvedValue(undefined);
  mocks.install.mockResolvedValue(undefined);
  mocks.stop.mockResolvedValue(undefined);
  useStyleLearningStore.getState().setVerifiedRoot(null);
  useFileTreeStore.setState({ folder: null, workspaceSession: 0 });
  folderWatchLifecycle.setWorkspace(null, 0);
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  folderWatchLifecycle.setWorkspace(null, 999);
});

describe("useStyleLearning workspace scope verification", () => {
  it("waits for delayed async setScope authorization and updates verifiedRoot after retry recovery", async () => {
    let failFirstScope!: (error: Error) => void;
    mocks.setScope.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failFirstScope = reject;
        }),
    );

    useFileTreeStore.setState({
      folder: {
        rootPath: "/notes",
        rootName: "notes",
        tree: { kind: "directory", name: "notes", path: "/notes", children: [] },
      },
      workspaceSession: 1,
    });
    folderWatchLifecycle.setWorkspace("/notes", 1);

    await act(async () => root.render(createElement(Probe)));
    await flush();
    // 异步授权尚未落定时，不应提前做必定失败的一次性 verify。
    expect(mocks.verifyWorkspace).not.toHaveBeenCalled();
    expect(useStyleLearningStore.getState().verifiedRoot).toBeNull();

    // 首次授权失败，verifiedRoot 保持 null。
    failFirstScope(new Error("temporarily unavailable"));
    await flush();
    expect(mocks.verifyWorkspace).not.toHaveBeenCalled();
    expect(useStyleLearningStore.getState().verifiedRoot).toBeNull();

    // 重试授权成功后自动触发 verifyStyleWorkspace 并更新 verifiedRoot。
    folderWatchLifecycle.retry("/notes", 1);
    await vi.waitFor(() => expect(useStyleLearningStore.getState().verifiedRoot).toBe("/notes"));
    expect(mocks.verifyWorkspace).toHaveBeenCalledTimes(1);

    // 同根恢复（rearm）后再次核验并同步最新关联结果。
    const [owner] = mocks.install.mock.calls[0] as unknown as [
      { rootPath: string; workspaceSession: number; watchId: string },
    ];
    mocks.verifyWorkspace.mockResolvedValueOnce(false);
    folderWatchLifecycle.rearm(owner);
    await vi.waitFor(() => expect(mocks.verifyWorkspace).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(useStyleLearningStore.getState().verifiedRoot).toBeNull());
  });
});
