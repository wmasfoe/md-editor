// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  LITE_LOCAL_MODEL_ID,
  PRO_LOCAL_MODEL_ID,
  STANDARD_LOCAL_MODEL_ID,
  type AiSettings,
} from "@md-editor/ai";
import { changeLanguage } from "@md-editor/i18n";
import {
  AiSettingsPanel,
  type AiSettingsPanelProps,
} from "../../../src/components/settings/AiSettingsPanel";
import { toLocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";
import type { LocalAiModelCommandStatus } from "../../../src/app/ai/local-ai-model";

const testConnection = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, message: "连接成功 (12 ms)", latencyMs: 12 })),
);
vi.mock("../../../src/app/ai/desktop-ai-service", () => ({
  desktopAiService: { testConnection },
}));

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function modelStatus(
  modelId: string,
  patch: Partial<LocalAiModelCommandStatus> = {},
): LocalAiModelCommandStatus {
  return {
    modelId,
    displayName: modelId === LITE_LOCAL_MODEL_ID ? "Lite (Qwen 3 0.6B)" : "Standard (Gemma 4 E2B)",
    description: "本地模型描述",
    tier: modelId === LITE_LOCAL_MODEL_ID ? "lite" : "standard",
    isRecommended: modelId === STANDARD_LOCAL_MODEL_ID,
    version: "v1.4.0",
    latestVersion: "v1.4.0",
    hasUpdate: false,
    status: "available",
    downloadedBytes: 1024,
    totalBytes: 1024,
    error: null,
    isAvailableTier: true,
    path: `/tmp/${modelId}.gguf`,
    enabled: true,
    ...patch,
  } as LocalAiModelCommandStatus;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await changeLanguage("zh");
  testConnection.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function renderPanel(props: Partial<AiSettingsPanelProps> = {}) {
  let latest: AiSettings = props.aiSettingsDraft ?? DEFAULT_AI_SETTINGS;
  function Panel() {
    const [settings, setSettings] = useState<AiSettings>(
      props.aiSettingsDraft ?? DEFAULT_AI_SETTINGS,
    );
    latest = settings;
    return createElement(AiSettingsPanel, {
      isLocalModelActionPending: false,
      onDownloadLocalModel: vi.fn(),
      onCancelLocalModelDownload: vi.fn(),
      onDeleteLocalModel: vi.fn(),
      ...props,
      aiSettingsDraft: settings,
      onChangeAiSettings: (next: AiSettings) => {
        latest = next;
        setSettings(next);
        props.onChangeAiSettings?.(next);
      },
    });
  }
  act(() => root?.render(createElement(Panel)));
  return {
    get settings() {
      return latest;
    },
  };
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = container?.querySelector<T>(`[data-testid="${id}"]`);
  if (!element) throw new Error(`missing test id: ${id}`);
  return element;
}

describe("AI settings progressive disclosure", () => {
  it("defaults to all engines off and discloses cloud fields only after enabling", async () => {
    const panel = renderPanel();
    const text = container?.textContent ?? "";
    expect(text).toContain("AI 引擎");
    expect(text).toContain("云端 AI");
    expect(text).toContain("本地 AI");

    const cloudCard = container!.querySelector<HTMLElement>('[data-ai-engine-card="cloud"]')!;
    const cloudReveal = cloudCard.querySelector("[data-state]")!;
    expect(cloudReveal.getAttribute("data-state")).toBe("closed");
    // 能力分组也处于折叠态。
    const capabilitiesTitle = container!.querySelector<HTMLElement>("#ai-capabilities-title")!;
    expect(capabilitiesTitle.closest("[data-state]")?.getAttribute("data-state")).toBe("closed");

    await act(async () => byTestId<HTMLInputElement>("ai-cloud-toggle").click());
    expect(panel.settings.cloudEnabled).toBe(true);
    expect(cloudReveal.getAttribute("data-state")).toBe("open");

    const select = cloudCard.querySelector<HTMLSelectElement>("select")!;
    expect([...select.options].map((option) => option.value)).toEqual([
      "openai",
      "anthropic",
      "google",
    ]);

    const presetLabel = [...cloudCard.querySelectorAll("span")].find(
      (span) => span.textContent === "快速预设",
    )!;
    expect(presetLabel.className).toContain("shrink-0");
    expect(presetLabel.className).toContain("whitespace-nowrap");

    const inputs = [...cloudCard.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])")];
    const modelInput = inputs.find((input) => input.value === "");
    expect(modelInput).toBeDefined();
    const modelRows = inputs.map((input) => input.closest("label"));
    expect(new Set(modelRows).size).toBe(3);
    expect(inputs).toHaveLength(3);

    await act(async () => byTestId<HTMLInputElement>("ai-cloud-toggle").click());
    expect(panel.settings.cloudEnabled).toBe(false);
  });

  it("routes cloud connection tests explicitly to cloud overrides", async () => {
    let settings = DEFAULT_AI_SETTINGS;
    renderPanel({
      onChangeAiSettings: (next) => {
        settings = next;
      },
    });
    await act(async () => byTestId<HTMLInputElement>("ai-cloud-toggle").click());
    const button = [...container!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "测试连接",
    )!;
    await act(async () => button.click());
    expect(testConnection).toHaveBeenCalledWith(expect.objectContaining({ cloudEnabled: true }), {
      targetOverride: "cloud",
    });
    expect(settings.cloudEnabled).toBe(true);
  });

  it("discloses capabilities for any enabled engine with hybrid notice and dynamic auto-suggest copy", async () => {
    renderPanel();
    const capabilitiesReveal = () =>
      container?.querySelector("#ai-capabilities-title")?.closest("[data-state]");
    expect(capabilitiesReveal()?.getAttribute("data-state")).toBe("closed");

    await act(async () => byTestId<HTMLInputElement>("ai-cloud-toggle").click());
    expect(capabilitiesReveal()?.getAttribute("data-state")).toBe("open");
    expect(container?.textContent).toContain("允许输入停顿时自动向云端发起建议与文档上下文提炼。");
    expect(container?.textContent).not.toContain("输入停顿时自动向云端发起纠错或续写建议");

    await act(async () => byTestId<HTMLInputElement>("ai-local-toggle").click());
    expect(container?.textContent).toContain("混合模式：续写与语法修复走云端");
    expect(container?.textContent).toContain("本地文档提炼已自动开启");

    await act(async () => byTestId<HTMLInputElement>("ai-cloud-toggle").click());
    expect(container?.textContent).toContain("允许输入停顿时使用本地模型自动给出建议，全程离线。");
  });
});

function localEnabledSettings(): AiSettings {
  return {
    ...DEFAULT_AI_SETTINGS,
    cloudEnabled: false,
    enabled: true,
    localModel: {
      ...DEFAULT_AI_SETTINGS.localModel,
      enabled: true,
      modelId: STANDARD_LOCAL_MODEL_ID,
      status: "available",
      version: "v1.4.0",
      latestVersion: "v1.4.0",
      totalBytes: 1024,
      downloadedBytes: 1024,
    },
  };
}

describe("local AI engine card", () => {
  it("renders the compact runtime bar ready row and expands manage details", async () => {
    const onCheckRuntimeUpdate = vi.fn();
    renderPanel({
      aiSettingsDraft: localEnabledSettings(),
      allModelStatuses: {
        [LITE_LOCAL_MODEL_ID]: modelStatus(LITE_LOCAL_MODEL_ID),
        [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID),
      },
      localAiRuntimeStatus: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "installed",
        installedVersion: "llama-b9789-r1",
        latestVersion: "llama-b9789-r1",
        archiveSizeBytes: 2048,
        installedSizeBytes: 4096,
      }),
      onCheckLocalRuntimeUpdate: onCheckRuntimeUpdate,
    });
    const runtimeBar = container!.querySelector<HTMLElement>("#local-ai-runtime-card")!;
    expect(runtimeBar).toBeTruthy();
    expect(runtimeBar.textContent).toContain("本地运行时 llama-b9789-r1 · 已就绪");
    const manage = [...runtimeBar.querySelectorAll("button")].find(
      (button) => button.textContent === "管理",
    )!;
    expect(manage.getAttribute("aria-expanded")).toBe("false");
    await act(async () => manage.click());
    expect(manage.getAttribute("aria-expanded")).toBe("true");
    expect(runtimeBar.textContent).toContain("检查更新");
    const checkUpdate = [...runtimeBar.querySelectorAll("button")].find(
      (button) => button.textContent === "检查更新",
    )!;
    await act(async () => checkUpdate.click());
    expect(onCheckRuntimeUpdate).toHaveBeenCalledTimes(1);
  });

  it("uses single-select model cells without per-model switches and switches modelId on click", async () => {
    const onDeleteLocalModel = vi.fn();
    renderPanel({
      aiSettingsDraft: localEnabledSettings(),
      allModelStatuses: {
        [LITE_LOCAL_MODEL_ID]: modelStatus(LITE_LOCAL_MODEL_ID),
        [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID),
        [PRO_LOCAL_MODEL_ID]: modelStatus(PRO_LOCAL_MODEL_ID, {
          tier: "pro",
          status: "not-downloaded",
          version: null,
          latestVersion: null,
          isAvailableTier: false,
          downloadedBytes: 0,
          totalBytes: 0,
          path: null,
        }),
      },
      systemSpecs: {
        totalMemoryBytes: 16 * 1024 * 1024 * 1024,
        cpuArch: "aarch64",
        os: "macos",
        cpuCores: 8,
      },
      onDeleteLocalModel,
    });
    const grid = container!.querySelector<HTMLElement>('[role="radiogroup"]')!;
    expect(grid.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    const cells = [...grid.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(cells).toHaveLength(3);
    const standard = grid.querySelector<HTMLElement>(
      `[data-model-card="${STANDARD_LOCAL_MODEL_ID}"]`,
    )!;
    const lite = grid.querySelector<HTMLElement>(`[data-model-card="${LITE_LOCAL_MODEL_ID}"]`)!;
    expect(standard.getAttribute("aria-checked")).toBe("true");
    expect(standard.textContent).toContain("v1.4.0 · 使用中");
    expect(lite.getAttribute("aria-checked")).toBe("false");
    expect(lite.textContent).toContain("v1.4.0 · 切换");
    expect(standard.querySelector(".whitespace-nowrap")?.className).toContain("whitespace-nowrap");

    await act(async () => lite.click());
    expect(lite.getAttribute("aria-checked")).toBe("true");
    expect(standard.getAttribute("aria-checked")).toBe("false");
    expect(container?.textContent).toContain("本地推理与文档提炼全程离线");

    const deleteButton = [...standard.querySelectorAll("button")].find(
      (button) => button.textContent === "删除",
    )!;
    await act(async () => deleteButton.click());
    expect(onDeleteLocalModel).toHaveBeenCalledWith(STANDARD_LOCAL_MODEL_ID);
  });

  it("shows the closed-state cleanup bar with size and confirms destructive clearing", async () => {
    const onClearLocalData = vi.fn(async () => undefined);
    renderPanel({
      aiSettingsDraft: {
        ...DEFAULT_AI_SETTINGS,
        localModel: { ...DEFAULT_AI_SETTINGS.localModel, enabled: false },
      },
      localDataSummary: {
        hasData: true,
        hasKnownSize: true,
        sizeBytes: 1024,
        runtimeInstalled: true,
        downloadedModelIds: [STANDARD_LOCAL_MODEL_ID],
        hasProfile: false,
      },
      onClearLocalData,
    });
    const cleanup = byTestId("local-ai-data-cleanup");
    expect(cleanup.textContent).toContain("本地已保存运行时或模型数据（约 1.0 KB）");
    const clearButton = [...cleanup.querySelectorAll("button")].find(
      (button) => button.textContent === "清理本地数据",
    )!;
    await act(async () => clearButton.click());
    expect(document.body.textContent).toContain("清理本地 AI 数据？");
    expect(document.body.textContent).toContain("约 1.0 KB");
    const confirm = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "确认清理",
    )!;
    await act(async () => confirm.click());
    expect(onClearLocalData).toHaveBeenCalledTimes(1);
  });

  it("forwards toggle source elements for beam choreography", async () => {
    const onToggleLocalAi = vi.fn();
    renderPanel({ onToggleLocalAi });
    await act(async () => byTestId<HTMLInputElement>("ai-local-toggle").click());
    expect(onToggleLocalAi).toHaveBeenCalledWith(true, {
      switchElement: expect.any(HTMLElement),
      cardElement: expect.any(HTMLElement),
      trustedPointerClick: false,
    });
    expect(
      onToggleLocalAi.mock.calls[0]?.[1].cardElement?.getAttribute("data-ai-engine-card"),
    ).toBe("local");
  });
});
