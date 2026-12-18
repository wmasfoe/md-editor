// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import {
  LocalAiRuntimeCard,
  type LocalAiRuntimeCardProps,
} from "../../src/components/settings/LocalAiRuntimeCard";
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

async function render(props: Partial<LocalAiRuntimeCardProps>) {
  const full: LocalAiRuntimeCardProps = {
    status: toLocalAiRuntimeStatus({}),
    onCheckUpdate: vi.fn(),
    onDownload: vi.fn(),
    onCancelDownload: vi.fn(),
    onDelete: vi.fn(),
    ...props,
  };
  await act(async () => root?.render(createElement(LocalAiRuntimeCard, full)));
  return full;
}

function findButton(text: string): HTMLButtonElement {
  const buttons = [...document.body.querySelectorAll<HTMLButtonElement>("button")];
  const found = buttons.find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`button not found: ${text}`);
  return found;
}

describe("LocalAiRuntimeCard", () => {
  it("shows manifest size/source and only downloads after explicit confirmation", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "not-installed",
        latestVersion: "llama-b9789-r1",
        archiveSizeBytes: 5 * 1024 * 1024,
      }),
      hasDownloadedModel: true,
    });
    const text = container?.textContent ?? "";
    expect(text).toContain("本地推理运行时");
    expect(text).toContain("未安装");
    expect(text).toContain("download.jiaqi.im");
    expect(text).toContain("5.0 MB");
    expect(text).toContain("运行时已拆分为独立组件，安装后可继续使用已有模型，无需重新下载模型。");
    // 渲染与点击下载按钮都不会自动开始下载。
    expect(props.onDownload).not.toHaveBeenCalled();
    await act(async () => findButton("下载运行时").click());
    expect(props.onDownload).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("下载本地推理运行时？");
    await act(async () => findButton("确认下载").click());
    expect(props.onDownload).toHaveBeenCalledTimes(1);
  });

  it("shows download progress and cancel action while downloading", async () => {
    const props = await render({
      status: toLocalAiRuntimeStatus({
        platform: "linux-x86_64",
        status: "downloading",
        latestVersion: "llama-b9789-r1",
        archiveSizeBytes: 1024,
        downloadedBytes: 256,
      }),
    });
    const text = container?.textContent ?? "";
    expect(text).toContain("下载中");
    expect(text).toContain("25%");
    expect(text).toContain("256 B");
    expect(text).toContain("1.0 KB");
    const progressbar = container?.querySelector<HTMLElement>('[role="progressbar"]');
    expect(progressbar).not.toBeNull();
    expect(progressbar?.getAttribute("aria-valuenow")).toBe("25");
    expect(progressbar?.getAttribute("aria-valuemin")).toBe("0");
    expect(progressbar?.getAttribute("aria-valuemax")).toBe("100");
    const status = container?.querySelector<HTMLElement>('[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("下载中");
    await act(async () => findButton("取消下载").click());
    expect(props.onCancelDownload).toHaveBeenCalledTimes(1);
  });

  it("shows installed version/size and deletes on request", async () => {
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
    const text = container?.textContent ?? "";
    expect(text).toContain("已安装");
    expect(text).toContain("llama-b9789-r1");
    expect(text).toContain("7.8 KB");
    const status = container?.querySelector<HTMLElement>('[role="status"]');
    expect(status?.textContent).toContain("已安装");
    await act(async () => findButton("删除运行时").click());
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("删除本地推理运行时？");
    expect(document.body.textContent).toContain("llama-b9789-r1");
    expect(document.body.textContent).toContain("7.8 KB");
    await act(async () => findButton("取消").click());
    expect(props.onDelete).not.toHaveBeenCalled();
    await act(async () => findButton("删除运行时").click());
    await act(async () => findButton("确认删除").click());
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it("requires confirmation for runtime updates and shows the upgrade path", async () => {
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
    expect(container?.textContent).toContain("需更新");
    expect(container?.textContent).toContain("llama-b9789-r1");
    expect(container?.textContent).toContain("llama-b9789-r2");
    await act(async () => findButton("更新运行时").click());
    expect(props.onDownload).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("更新本地推理运行时？");
    await act(async () => findButton("确认更新").click());
    expect(props.onDownload).toHaveBeenCalledTimes(1);
  });

  it("renders structured error codes with retry and incompatible states", async () => {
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
    await act(async () => findButton("重试").click());
    expect(props.onCheckUpdate).toHaveBeenCalledTimes(1);

    const incompatible = await render({
      status: toLocalAiRuntimeStatus({
        platform: "macos-aarch64",
        status: "incompatible",
        installedVersion: "llama-b9789-r1",
        errorCode: "local-ai-runtime-incompatible",
      }),
    });
    expect(container?.textContent).toContain("不兼容");
    await act(async () => findButton("删除运行时").click());
    expect(incompatible.onDelete).not.toHaveBeenCalled();
    await act(async () => findButton("确认删除").click());
    expect(incompatible.onDelete).toHaveBeenCalledTimes(1);
  });
});
