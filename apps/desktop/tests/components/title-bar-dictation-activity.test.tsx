// @vitest-environment jsdom
/**
 * @file title-bar-dictation-activity.test.tsx
 * @description 顶栏语音输入动态状态图标的出现规则。
 *
 * 契约（属主确认）：
 * - 顶栏**没有**常驻麦克风按钮，只有「正在用麦克风」时的一个纯状态图标；
 * - 出现需要四个条件同时成立：有活动正文文档、非资源预览、平台支持、设置里已开启；
 * - 与更新入口 / AI 指示灯共用 `useDynamicTitleBarOrder`（先触发者在右、不用不占位）；
 * - 停麦后立刻消失，不残留任何槽位。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: {
    shortcuts: [],
    ai: { cloudEnabled: false, localModel: { enabled: false } },
    dictation: { enabled: false, locale: null, hapticFeedback: true },
  },
  document: { hasActiveDocument: true, openedAsset: null as string | null },
  supported: true,
  updateStatus: { state: "idle" },
  updatePromptState: {},
}));

vi.mock("../../src/dictation/platform", () => ({
  isDictationPlatformSupported: () => state.supported,
  loadDictationBridge: vi.fn(),
}));
vi.mock("../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: state.settings,
    updateStatus: state.updateStatus,
    updatePromptState: state.updatePromptState,
  }),
}));
vi.mock("../../src/app/stores/document-ui-store", () => ({
  useDocumentUiStore: () => state.document,
}));
vi.mock("../../src/app/document-store", () => ({
  useDocumentEditLocked: () => false,
  useDocumentSnapshot: () => ({ markdown: "" }),
}));
vi.mock("../../src/app/ai/ai-activity", () => ({
  useAiActivityStore: () => false,
}));
vi.mock("../../src/app/context/DesktopEditorActionsContext", () => ({
  useDesktopEditorActions: () => ({ runEditorUpdateAction: vi.fn(), dispatchCommand: vi.fn() }),
}));
vi.mock("../../src/app/stores/reference-graph-store", () => ({
  useReferenceGraphStore: (selector: (s: { openGraph: () => void }) => unknown) =>
    selector({ openGraph: () => {} }),
}));
vi.mock("../../src/app/stores/sidebar-store", () => ({
  useSidebarStore: () => ({ isSidebarVisible: true }),
}));
vi.mock("../../src/app/controller/sidebar-visibility", () => ({
  toggleSidebarVisible: vi.fn(),
}));
vi.mock("@md-editor/app-ui", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@md-editor/app-ui");
  return {
    ...actual,
    useEditorUiState: () => ({ outline: [], activeOutlineId: null }),
    useEditorUiActions: () => ({
      getRendererPorts: () => ({ status: "unavailable" }),
      jumpToTocItem: () => {},
    }),
  };
});

import { EditorTitleBarControls } from "../../src/components/EditorTitleBarControls";
import { setDictationActive } from "../../src/dictation/activity-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

function render() {
  act(() => {
    root.render(<EditorTitleBarControls />);
  });
}

const indicator = () => container.querySelector('[data-testid="title-bar-dictation-activity"]');
const hasMicButton = () =>
  container.querySelector('[data-testid="dictation-trigger"], [data-testid="dictation-control"]');

beforeEach(() => {
  state.settings = {
    shortcuts: [],
    ai: { cloudEnabled: false, localModel: { enabled: false } },
    dictation: { enabled: false, locale: null, hapticFeedback: true },
  };
  state.document = { hasActiveDocument: true, openedAsset: null };
  state.supported = true;
  state.updateStatus = { state: "idle" };
  state.updatePromptState = {};
  setDictationActive(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setDictationActive(false);
});

describe("title-bar dictation activity indicator", () => {
  it("never renders a resident mic button", () => {
    state.settings.dictation = { enabled: true, locale: null, hapticFeedback: true };
    render();
    expect(hasMicButton()).toBeNull();
  });

  it("stays hidden when dictation is off, even while recording state leaks in", () => {
    act(() => setDictationActive(true));
    render();
    expect(indicator()).toBeNull();
  });

  it("stays hidden when dictation is enabled but idle", () => {
    state.settings.dictation = { enabled: true, locale: null, hapticFeedback: true };
    render();
    expect(indicator()).toBeNull();
  });

  it("appears while the microphone is in use and disappears as soon as it stops", () => {
    state.settings.dictation = { enabled: true, locale: null, hapticFeedback: true };
    render();
    act(() => setDictationActive(true));
    const element = indicator();
    expect(element).not.toBeNull();
    expect(element?.getAttribute("role")).toBe("status");
    expect(element?.getAttribute("data-recording")).toBe("true");
    expect(element?.getAttribute("aria-label")).toBe("语音输入进行中");
    expect(element?.getAttribute("title")).toBe("语音输入进行中");
    expect(element?.className).toContain("text-[var(--theme-primary)]");
    expect(element?.className).toContain("ai-titlebar-breathe");
    expect(element?.className).toContain("motion-reduce:animate-none");
    // 纯状态图标：没有按钮语义、没有弹窗入口。
    expect(element?.querySelector("button")).toBeNull();
    expect(element?.hasAttribute("aria-haspopup")).toBe(false);

    act(() => setDictationActive(false));
    expect(indicator()).toBeNull();
  });

  it("requires an active body document and no asset preview", () => {
    state.settings.dictation = { enabled: true, locale: null, hapticFeedback: true };
    act(() => setDictationActive(true));

    state.document = { hasActiveDocument: false, openedAsset: null };
    render();
    expect(indicator()).toBeNull();

    state.document = { hasActiveDocument: true, openedAsset: "/assets/a.png" };
    render();
    expect(indicator()).toBeNull();

    state.document = { hasActiveDocument: true, openedAsset: null };
    render();
    expect(indicator()).not.toBeNull();
  });

  it("requires platform support", () => {
    state.settings.dictation = { enabled: true, locale: null, hapticFeedback: true };
    state.supported = false;
    act(() => setDictationActive(true));
    render();
    expect(indicator()).toBeNull();
  });

  it("follows the shared dynamic order: later-triggered icons sit to the left", () => {
    state.settings.dictation = { enabled: true, locale: null, hapticFeedback: true };
    state.updateStatus = { state: "available" };
    state.updatePromptState = { dismissedVersion: null, notifiedVersion: null };
    render();
    act(() => setDictationActive(true));
    // 更新入口先出现 ⇒ 在右；听写后出现 ⇒ 插在它左边。
    const order = Array.from(
      container.querySelectorAll(
        '[data-testid="title-bar-update-action"], [data-testid="title-bar-dictation-activity"]',
      ),
    ).map((element) => element.getAttribute("data-testid"));
    expect(order).toEqual(["title-bar-dictation-activity", "title-bar-update-action"]);
  });
});
