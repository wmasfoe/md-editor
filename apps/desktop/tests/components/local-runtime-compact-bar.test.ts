// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import {
  LocalRuntimeCompactBar,
  type LocalRuntimeCompactBarProps,
} from "../../src/components/settings/LocalRuntimeCompactBar";
import { toLocalAiRuntimeStatus } from "../../src/app/ai/local-ai-runtime-state";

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
  document.body.innerHTML = "";
});

async function render(props: Partial<LocalRuntimeCompactBarProps>) {
  const full: LocalRuntimeCompactBarProps = {
    status: toLocalAiRuntimeStatus({}),
    onCheckUpdate: vi.fn(),
    onDownload: vi.fn(),
    onCancelDownload: vi.fn(),
    onDelete: vi.fn(),
    ...props,
  };
  await act(async () => root?.render(createElement(LocalRuntimeCompactBar, full)));
  return full;
}

function findButton(text: string, scope: ParentNode = document.body): HTMLButtonElement {
  const buttons = [...scope.querySelectorAll<HTMLButtonElement>("button")];
  const found = buttons.find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`button not found: ${text}`);
  return found;
}

describe("LocalRuntimeCompactBar", () => {
  it("renders a compact not-installed state with source and direct download action", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "not-installed",
        latestVersion: "llama-b9789-r1",
        archiveSizeBytes: 5 * 1024 * 1024,
      }),
      hasDownloadedModel: true,
    });
    const bar = container?.querySelector("#local-ai-runtime-card");
    expect(bar).toBeTruthy();
    expect(container?.querySelector("[data-local-ai-runtime-card]")).toBeTruthy();
    const text = container?.textContent ?? "";
    expect(text).toContain("未安装");
    expect(text).toContain("download.jiaqi.im");
    expect(text).toContain("运行时已拆分为独立组件");
    await act(async () => findButton("下载运行时", container!).click());
    expect(props.onDownload).toHaveBeenCalledTimes(1);
  });

  it("shows a 4px progress bar, tabular volume and cancel action while downloading", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "linux-x86_64",
        status: "downloading",
        latestVersion: "llama-b9789-r1",
        archiveSizeBytes: 1024,
        downloadedBytes: 256,
      }),
    });
    const progressbar = container?.querySelector<HTMLElement>('[role="progressbar"]');
    expect(progressbar).not.toBeNull();
    expect(progressbar?.className).toContain("h-1");
    expect(progressbar?.getAttribute("aria-valuenow")).toBe("25");
    const text = container?.textContent ?? "";
    expect(text).toContain("25%");
    expect(text).toContain("256 B / 1.0 KB");
    expect(text).toContain("download.jiaqi.im");
    expect(container?.querySelector(".tabular-nums")).not.toBeNull();
    await act(async () => findButton("取消下载", container!).click());
    expect(props.onCancelDownload).toHaveBeenCalledTimes(1);
  });

  it("uses the auto-download status copy when started by the local switch intent", async () => {
    await render({
      status: toLocalAiRuntimeStatus({
        status: "downloading",
        archiveSizeBytes: 1024,
        downloadedBytes: 512,
      }),
      isAutoDownloading: true,
    });
    expect(container?.textContent).toContain("正在自动下载本地推理运行时");
  });

  it("collapses the ready runtime into one quiet row and reveals details behind Manage", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "installed",
        installedVersion: "llama-b9789-r1",
        latestVersion: "llama-b9789-r1",
        archiveSizeBytes: 5000,
        installedSizeBytes: 8000,
      }),
    });
    const row = container?.querySelector("#local-ai-runtime-card > div.flex.h-9");
    expect(row).not.toBeNull();
    expect(container?.textContent).toContain("本地运行时 llama-b9789-r1 · 已就绪");
    const manage = findButton("管理", container!);
    expect(manage.getAttribute("aria-expanded")).toBe("false");
    expect(
      container?.querySelector("#local-ai-runtime-card [data-state]")?.getAttribute("data-state"),
    ).toBe("closed");
    await act(async () => manage.click());
    expect(manage.getAttribute("aria-expanded")).toBe("true");
    expect(
      container?.querySelector("#local-ai-runtime-card [data-state]")?.getAttribute("data-state"),
    ).toBe("open");
    expect(container?.textContent).toContain("检查更新");
    expect(container?.textContent).toContain("llama-b9789-r1");
    expect(container?.textContent).toContain("7.8 KB");
    await act(async () => findButton("检查更新", container!).click());
    expect(props.onCheckUpdate).toHaveBeenCalledTimes(1);

    await act(async () => findButton("删除运行时", container!).click());
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("删除本地推理运行时？");
    expect(document.body.textContent).toContain("7.8 KB");
    await act(async () => findButton("取消").click());
    expect(props.onDelete).not.toHaveBeenCalled();
    await act(async () => findButton("删除运行时", container!).click());
    await act(async () => findButton("确认删除").click());
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it("offers update directly on the ready row when an update is available", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "update-available",
        installedVersion: "llama-b9789-r1",
        latestVersion: "llama-b9789-r2",
        hasUpdate: true,
        archiveSizeBytes: 4096,
      }),
    });
    expect(container?.textContent).toContain("更新运行时");
    await act(async () => findButton("更新运行时", container!).click());
    expect(props.onDownload).toHaveBeenCalledTimes(1);
  });

  it("renders error and incompatible states with retry/delete actions", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "error",
        installedVersion: "llama-b9789-r1",
        errorCode: "local-ai-runtime-corrupt",
        errorMessage: "backend message",
      }),
    });
    expect(container?.textContent).toContain("本地推理运行时文件损坏");
    await act(async () => findButton("重试", container!).click());
    expect(props.onDownload).toHaveBeenCalledTimes(1);

    const incompatible = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "incompatible",
        installedVersion: "llama-b9789-r1",
        errorCode: "local-ai-runtime-incompatible",
      }),
    });
    expect(container?.textContent).toContain("不兼容");
    await act(async () => findButton("删除运行时", container!).click());
    expect(incompatible.onDelete).not.toHaveBeenCalled();
    await act(async () => findButton("确认删除").click());
    expect(incompatible.onDelete).toHaveBeenCalledTimes(1);
  });
});
