// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_SETTINGS, type AiSettings } from "@md-editor/ai";
import { changeLanguage } from "@md-editor/i18n";
import { AiSettingsPanel } from "../../../src/components/settings/AiSettingsPanel";
import { toLocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";

vi.mock("../../../src/app/ai/desktop-ai-service", () => ({
  desktopAiService: { testConnection: vi.fn() },
}));

const runtimeCardProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("../../../src/components/settings/LocalAiRuntimeCard", async () => {
  const { createElement: h } = await import("react");
  return {
    LocalAiRuntimeCard: (props: Record<string, unknown>) => {
      runtimeCardProps.current = props;
      return h("div", {
        "data-local-ai-runtime-card": true,
        "data-has-model": String(Boolean(props.hasDownloadedModel)),
      });
    },
  };
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await changeLanguage("zh");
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
});

describe("AI settings background processing", () => {
  it("discloses automatic remote processing and changes only its own setting", async () => {
    const changes = vi.fn();
    const initialSettings: AiSettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: false,
      features: { ...DEFAULT_AI_SETTINGS.features, continuation: true },
    };

    function Panel() {
      const [settings, setSettings] = useState(initialSettings);
      return createElement(AiSettingsPanel, {
        aiSettingsDraft: settings,
        isLocalModelActionPending: false,
        onChangeAiSettings: (next: AiSettings) => {
          changes(next);
          setSettings(next);
        },
        onDownloadLocalModel: vi.fn(),
        onCancelLocalModelDownload: vi.fn(),
        onDeleteLocalModel: vi.fn(),
      });
    }

    await act(async () => root?.render(createElement(Panel)));
    const checkbox = container?.querySelector<HTMLInputElement>(
      'input[aria-describedby="ai-background-processing-description"]',
    );
    const description = container?.querySelector("#ai-background-processing-description");
    expect(checkbox?.checked).toBe(false);
    expect(description?.textContent).toContain("自动生成建议");
    expect(description?.textContent).toContain("当前文档的部分或全部内容可能被发送");
    expect(description?.textContent).toContain("不影响手动纠错和续写");

    await act(async () => checkbox?.click());
    expect(changes).toHaveBeenLastCalledWith({
      ...initialSettings,
      features: { ...initialSettings.features, backgroundProcessing: true },
    });
    expect(checkbox?.checked).toBe(true);

    await act(async () => checkbox?.click());
    expect(changes).toHaveBeenLastCalledWith(initialSettings);
    expect(checkbox?.checked).toBe(false);
  });
});

describe("AI settings local runtime card", () => {
  it("shows the runtime card with migration notice and passes runtime handlers only in AI settings", async () => {
    const onDownloadRuntime = vi.fn();
    const initialSettings: AiSettings = { ...DEFAULT_AI_SETTINGS, provider: "local" };
    await act(async () => {
      root?.render(
        createElement(AiSettingsPanel, {
          aiSettingsDraft: initialSettings,
          isLocalModelActionPending: false,
          allModelStatuses: {
            "md-editor-writer-standard": {
              modelId: "md-editor-writer-standard",
              displayName: "Standard (Google Gemma 4 E2B)",
              description: "标准模型",
              tier: "standard",
              isRecommended: false,
              version: "v1.4.0",
              latestVersion: "v1.4.0",
              hasUpdate: false,
              isAvailableTier: true,
              status: "available",
              downloadedBytes: 100,
              totalBytes: 100,
              path: "/tmp/model.gguf",
              error: null,
              enabled: true,
            } as never,
          },
          localAiRuntimeStatus: toLocalAiRuntimeStatus({
            platform: "macos-aarch64",
            status: "not-installed",
            latestVersion: "llama-b9789-r1",
            archiveSizeBytes: 2 * 1024 * 1024,
          }),
          onDownloadLocalRuntime: onDownloadRuntime,
          onCheckLocalRuntimeUpdate: vi.fn(),
          onCancelLocalRuntimeDownload: vi.fn(),
          onDeleteLocalRuntime: vi.fn(),
          onChangeAiSettings: vi.fn(),
          onDownloadLocalModel: vi.fn(),
          onCancelLocalModelDownload: vi.fn(),
          onDeleteLocalModel: vi.fn(),
        }),
      );
    });
    // 迁移提示与运行时文案在按需 chunk 中加载：先等模块转换完成，再由 act 刷新 Suspense。
    await act(async () => {
      await import("../../../src/components/settings/LocalAiRuntimeNotices");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (
      let attempt = 0;
      attempt < 20 && !container?.querySelector("[data-local-ai-runtime-notice]");
      attempt += 1
    ) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
    const text = container?.textContent ?? "";
    expect(text).toContain("运行时已拆分为独立组件，安装后可继续使用已有模型，无需重新下载模型。");
    expect(runtimeCardProps.current).toMatchObject({
      hasDownloadedModel: true,
    });
    expect(typeof runtimeCardProps.current?.onDownload).toBe("function");
    expect(runtimeCardProps.current?.onDownload).toBe(onDownloadRuntime);
  });
});
