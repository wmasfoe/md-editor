// @vitest-environment jsdom
/**
 * @file dictation-settings-section.test.tsx
 * @description 「设置 → 编辑器 → 语音输入」卡片的行为契约。
 *
 * 三条不能退让的规则，逐条钉住：
 * 1. **授权成功才开启**：点开关先发起 `requestAccess: true` 的探测，只有 `ready`
 *    才把草稿置为 `enabled: true`；被拒 / 不支持 / 不可用一律保持关闭并给出原因 + 重试。
 * 2. **授权在途不写配置**：`enablePending` 期间开关显示为开启，但草稿仍是 `false`，
 *    因此用户此时点保存不会把一个未授权的开关写进设置。
 * 3. **关掉就取消**：在途授权被取消后，迟到的 `ready` 不得再把开关打开。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDictationSettings } from "../../src/app/settings/app-settings";

const prepare = vi.hoisted(() => vi.fn());
const downloadResources = vi.hoisted(() => vi.fn());
const cancelDownloadResources = vi.hoisted(() => vi.fn());
const haptic = vi.hoisted(() => vi.fn());
const openSystemSettings = vi.hoisted(() => vi.fn());
const loadBridge = vi.hoisted(() =>
  vi.fn(async () => ({
    prepare,
    start: vi.fn(),
    stop: vi.fn(),
    haptic,
    openSystemSettings,
    downloadResources,
    cancelDownloadResources,
  })),
);

vi.mock("../../src/dictation/platform", () => ({
  loadDictationBridge: loadBridge,
  isDictationPlatformSupported: () => true,
}));
vi.mock("../../src/desktop/settings-window", () => ({
  listenToSettingsWindowShown: () => () => {},
}));

import { DictationSettingsSection } from "../../src/components/settings/DictationSettingsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

function render(settings: AppDictationSettings, onChange: (next: AppDictationSettings) => void) {
  act(() => {
    root.render(<DictationSettingsSection settings={settings} onChange={onChange} />);
  });
}

const query = (selector: string) => container.querySelector<HTMLElement>(selector);
const toggle = () => query('[data-testid="dictation-enabled-toggle"]') as HTMLInputElement;
const statusText = () => query('[data-testid="dictation-permission-status"]')?.textContent ?? "";

/** 让挂载后的异步桥加载与首次被动探测落地。 */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Drain chained async bridge/download continuations inside act(). */
async function flushMicrotasks() {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  prepare.mockReset();
  prepare.mockImplementation(async () => "ready");
  downloadResources.mockReset();
  downloadResources.mockImplementation(async () => {});
  cancelDownloadResources.mockReset();
  cancelDownloadResources.mockImplementation(() => {});
  haptic.mockReset();
  openSystemSettings.mockReset();
  loadBridge.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllTimers();
});

describe("DictationSettingsSection layout", () => {
  it("renders the section anchored at #editor-dictation-section with a language picker", async () => {
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    const section = query("#editor-dictation-section");
    expect(section).not.toBeNull();
    expect(section?.getAttribute("data-testid")).toBe("dictation-settings-section");
    expect(section?.getAttribute("aria-labelledby")).toBe("editor-dictation-title");
    expect(query("#editor-dictation-title")?.textContent).toBe("语音输入");
    expect(query("#dictation-language")).not.toBeNull();
    // 默认跟随界面语言（zh → zh-CN）。
    expect((query("#dictation-language") as HTMLSelectElement).value).toBe("zh-CN");
    expect(toggle().checked).toBe(false);
  });
});

describe("enabling requires a granted permission", () => {
  it("enables and shows the ready notice when authorization succeeds", async () => {
    const changes: AppDictationSettings[] = [];
    render({ enabled: false, locale: null, hapticFeedback: true }, (next) => changes.push(next));
    await settle();

    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ requestAccess: true }));
    expect(changes.at(-1)).toEqual({ enabled: true, locale: null, hapticFeedback: true });
    expect(statusText()).toContain("已就绪");
    expect(statusText()).toContain("正文长按");
  });

  it("stays off and offers Retry when authorization is denied", async () => {
    prepare.mockImplementation(async () => "microphoneDenied");
    const changes: AppDictationSettings[] = [];
    render({ enabled: false, locale: null, hapticFeedback: true }, (next) => changes.push(next));
    await settle();

    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // 关键：草稿从未被置为开启。
    expect(changes).toHaveLength(0);
    expect(toggle().checked).toBe(false);
    expect(query('[data-testid="dictation-permission-status"]')?.getAttribute("data-tone")).toBe(
      "problem",
    );
    expect(statusText()).toContain("麦克风");
    expect(query('[data-testid="dictation-retry"]')).not.toBeNull();

    // 重试仍然走显式授权；这次成功后开启。
    prepare.mockImplementation(async () => "ready");
    await act(async () => {
      query('[data-testid="dictation-retry"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ requestAccess: true }));
    expect(statusText()).toContain("已就绪");
    // 重试只更新权限，不改开关（开关由用户决定）。
    expect(changes).toHaveLength(0);
    expect(toggle().checked).toBe(false);
  });

  it("never persists an enable that is still waiting for authorization", async () => {
    let resolvePrepare: ((status: string) => void) | null = null;
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();

    act(() => toggle().click());
    // 授权在途：视觉上是开启态，但草稿必须仍是关闭的（保存不得写入 enabled: true）。
    expect(toggle().checked).toBe(true);
    expect(changes).toHaveLength(0);

    await act(async () => {
      resolvePrepare!("ready");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes.at(-1)).toEqual({ enabled: true, locale: null, hapticFeedback: true });
    expect(toggle().checked).toBe(true);
  });

  it("cancels an in-flight authorization when switched off and ignores the late grant", async () => {
    const resolvers: Array<(status: string) => void> = [];
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      // 模拟真实受控父组件：变更立刻回流成新的 props。
      render(next, onChange);
    };
    render({ enabled: true, locale: null, hapticFeedback: true }, onChange);
    await settle();

    // 已开启态下先关掉，再打开（授权在途），再关掉：迟到的授权不得重新打开。
    act(() => toggle().click());
    expect(changes.at(-1)).toEqual({ enabled: false, locale: null, hapticFeedback: true });
    expect(toggle().checked).toBe(false);

    prepare.mockClear();
    resolvers.length = 0;
    act(() => toggle().click());
    expect(toggle().checked).toBe(true);
    expect(resolvers).toHaveLength(1);
    act(() => toggle().click());
    expect(toggle().checked).toBe(false);

    // 被取消的那次授权迟到返回 ready：绝不能把开关重新打开。
    await act(async () => {
      resolvers[0]!("ready");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes.at(-1)).toEqual({ enabled: false, locale: null, hapticFeedback: true });
    expect(toggle().checked).toBe(false);
  });
});

describe("macOS authorization prompt focus race", () => {
  it("keeps the enable result when the window regains focus while authorization is pending", async () => {
    // 真实 macOS 行为：打开开关会弹系统授权框，用户点「允许」后焦点回到设置窗口，
    // 触发 window `focus`。那次被动重查绝不能把在途的显式授权顶掉。
    let resolvePrepare: ((status: string) => void) | null = null;
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    prepare.mockClear();

    act(() => toggle().click());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenLastCalledWith({ locale: "zh-CN", requestAccess: true });

    // 授权框关闭、焦点回到窗口。
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    // 不得插入冲突的被动探测。
    expect(prepare).toHaveBeenCalledTimes(1);

    // 授权成功返回：开关必须真的打开。
    await act(async () => {
      resolvePrepare!("ready");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes.at(-1)).toEqual({ enabled: true, locale: null, hapticFeedback: true });
    expect(toggle().checked).toBe(true);
    expect(prepare.mock.calls.every(([input]) => input.requestAccess === true)).toBe(true);
  });

  it("still rechecks passively after the explicit authorization settles", async () => {
    // 显式授权结算后，focus 重查必须恢复工作（否则用户从系统设置改完权限回来永远不刷新）。
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes.at(-1)).toEqual({ enabled: true, locale: null, hapticFeedback: true });

    prepare.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(prepare).toHaveBeenCalledWith({ locale: "zh-CN", requestAccess: false });
  });

  it("rechecks with the freshly chosen language after switching while enabled", async () => {
    // 切语言后 focus 重查不能拿旧语言的闭包值去探测。
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: true, locale: null, hapticFeedback: true }, onChange);
    await settle();

    await act(async () => {
      const select = query("#dictation-language") as HTMLSelectElement;
      select.value = "en-US";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    prepare.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(prepare).toHaveBeenCalledWith({ locale: "en-US", requestAccess: false });
  });

  it("resumes passive rechecks after the pending authorization is cancelled", async () => {
    let resolvePrepare: ((status: string) => void) | null = null;
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    prepare.mockClear();
    act(() => toggle().click());
    act(() => toggle().click());
    expect(changes.at(-1)).toBeUndefined();

    prepare.mockClear();
    prepare.mockImplementation(async () => "ready");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    // 取消后显式标记必须被清掉，被动重查照常工作。
    expect(prepare).toHaveBeenCalledWith({ locale: "zh-CN", requestAccess: false });
    await act(async () => {
      resolvePrepare!("ready");
      await Promise.resolve();
    });
    expect(changes.at(-1)).toBeUndefined();
    expect(toggle().checked).toBe(false);
  });
});

describe("language changes", () => {
  it("persists the explicit choice and passively rechecks the new language", async () => {
    const changes: AppDictationSettings[] = [];
    render({ enabled: false, locale: null, hapticFeedback: true }, (next) => changes.push(next));
    await settle();
    prepare.mockClear();

    await act(async () => {
      const select = query("#dictation-language") as HTMLSelectElement;
      select.value = "en-US";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });

    expect(changes.at(-1)).toEqual({ enabled: false, locale: "en-US", hapticFeedback: true });
    expect(prepare).toHaveBeenCalledWith({ locale: "en-US", requestAccess: false });
  });

  it("re-requests authorization in the new language while an enable is pending", async () => {
    const resolvers: Array<(status: string) => void> = [];
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    // 丢弃挂载时的被动探测，只观察这次交互里的两次显式请求。
    prepare.mockClear();
    resolvers.length = 0;

    act(() => toggle().click());
    expect(prepare).toHaveBeenCalledWith({ locale: "zh-CN", requestAccess: true });

    await act(async () => {
      const select = query("#dictation-language") as HTMLSelectElement;
      select.value = "en-US";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    expect(prepare).toHaveBeenLastCalledWith({ locale: "en-US", requestAccess: true });
    // 旧语言的授权结果被丢弃，新语言的授权结果才生效；
    // 旧请求迟到期间 pending 必须跟随当前（新语言）请求，开关不能短暂跌回关闭。
    await act(async () => {
      resolvers[0]!("ready");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes.at(-1)).toEqual({ enabled: false, locale: "en-US", hapticFeedback: true });
    expect(toggle().checked).toBe(true);
    await act(async () => {
      resolvers[1]!("ready");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes.at(-1)).toEqual({ enabled: true, locale: "en-US", hapticFeedback: true });
    expect(toggle().checked).toBe(true);
  });
});

describe("haptic feedback preference", () => {
  it("renders the trackpad haptic row between language and permission status, on by default", async () => {
    prepare.mockImplementation(async () => "permissionRequired");
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    const hapticToggle = query('[data-testid="dictation-haptic-toggle"]') as HTMLInputElement;
    expect(hapticToggle).not.toBeNull();
    expect(hapticToggle.checked).toBe(true);
    expect(container.textContent).toContain("触控板振动反馈");
    expect(container.textContent).toContain(
      "开始听写或被打断时轻震触控板，跟随系统触控板触感设置。",
    );
    // 行顺序：语言行 → 触感行 → 权限状态行。
    const languageRow = query("#dictation-language")!.closest("label")!;
    const hapticRow = hapticToggle.closest("label")!;
    const statusRow = query('[data-testid="dictation-permission-status"]')!;
    expect(
      languageRow.compareDocumentPosition(hapticRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      hapticRow.compareDocumentPosition(statusRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("updates the draft without re-probing permissions when toggled", async () => {
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: true, locale: "en-US", hapticFeedback: true }, onChange);
    await settle();
    prepare.mockClear();
    const hapticToggle = () => query('[data-testid="dictation-haptic-toggle"]') as HTMLInputElement;

    act(() => hapticToggle().click());
    expect(changes.at(-1)).toEqual({
      enabled: true,
      locale: "en-US",
      hapticFeedback: false,
    });
    expect(hapticToggle().checked).toBe(false);
    expect(prepare).not.toHaveBeenCalled();

    act(() => hapticToggle().click());
    expect(changes.at(-1)).toEqual({
      enabled: true,
      locale: "en-US",
      hapticFeedback: true,
    });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("previews dictationStart exactly once when toggled from off to on, never on off or initialization", async () => {
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: true, locale: "en-US", hapticFeedback: false }, onChange);
    await settle();
    // 初始化/挂载加载桥不触发预览。
    expect(haptic).not.toHaveBeenCalled();
    const hapticToggle = () => query('[data-testid="dictation-haptic-toggle"]') as HTMLInputElement;

    // 关 → 开：触发一次 dictationStart 预览。
    act(() => hapticToggle().click());
    expect(changes.at(-1)).toEqual({
      enabled: true,
      locale: "en-US",
      hapticFeedback: true,
    });
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(haptic).toHaveBeenCalledWith("dictationStart");

    // 开 → 关：不触发预览。
    act(() => hapticToggle().click());
    expect(changes.at(-1)).toEqual({
      enabled: true,
      locale: "en-US",
      hapticFeedback: false,
    });
    expect(haptic).toHaveBeenCalledTimes(1);
  });
});

describe("passive permission state", () => {
  it("explains what enabling will ask for before any explicit request", async () => {
    prepare.mockImplementation(async () => "permissionRequired");
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    expect(statusText()).toContain("开启时需允许");
    expect(query('[data-testid="dictation-allow"]')).not.toBeNull();
    expect(query('[data-testid="dictation-retry"]')).toBeNull();
  });

  it("shows the reason and Retry when an enabled configuration lost its permission", async () => {
    // 用户已开启，但在 macOS 系统设置里撤销了麦克风权限：被动检查发现失效。
    prepare.mockImplementation(async () => "microphoneDenied");
    render({ enabled: true, locale: null, hapticFeedback: true }, () => {});
    await settle();
    expect(toggle().checked).toBe(true);
    expect(statusText()).toContain("麦克风");
    expect(query('[data-testid="dictation-permission-status"]')?.getAttribute("data-tone")).toBe(
      "problem",
    );
    expect(query('[data-testid="dictation-retry"]')).not.toBeNull();
  });

  it.each([
    ["unavailable", "dictation"],
    ["microphoneDenied", "microphone"],
    ["speechDenied", "speechRecognition"],
  ] as const)(
    "offers a direct macOS System Settings button for %s -> %s",
    async (status, target) => {
      prepare.mockImplementation(async () => status);
      render({ enabled: true, locale: null, hapticFeedback: true }, () => {});
      await settle();
      const button = query(
        '[data-testid="dictation-open-system-settings"]',
      ) as HTMLButtonElement | null;
      expect(button).not.toBeNull();
      expect(button?.textContent).toBe("打开系统设置");
      expect(button?.getAttribute("data-system-settings-target")).toBe(target);
      // 「重试」仍与系统设置按钮并列保留。
      expect(query('[data-testid="dictation-retry"]')).not.toBeNull();
      act(() => button?.click());
      expect(openSystemSettings).toHaveBeenCalledWith(target);
    },
  );

  it("does not show the System Settings button for app-level or non-actionable statuses", async () => {
    prepare.mockImplementation(async () => "unsupported");
    render({ enabled: true, locale: null, hapticFeedback: true }, () => {});
    await settle();
    expect(query('[data-testid="dictation-retry"]')).not.toBeNull();
    expect(query('[data-testid="dictation-open-system-settings"]')).toBeNull();

    // 未主动请求过时只展示 intro + 单一「允许听写」，不显示重试或系统设置按钮。
    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    prepare.mockImplementation(async () => "unavailable");
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    expect(query('[data-testid="dictation-allow"]')).not.toBeNull();
    expect(query('[data-testid="dictation-retry"]')).toBeNull();
    expect(query('[data-testid="dictation-open-system-settings"]')).toBeNull();
  });

  it("stays quiet when everything is ready", async () => {
    prepare.mockImplementation(async () => "ready");
    render({ enabled: true, locale: null, hapticFeedback: true }, () => {});
    await settle();
    // 常态就绪：没有多余状态行。
    expect(query('[data-testid="dictation-permission-status"]')).toBeNull();
    expect(query('[data-testid="dictation-retry"]')).toBeNull();
    expect(query('[data-testid="dictation-allow"]')).toBeNull();
  });

  it("rechecks passively when the window regains focus", async () => {
    prepare.mockImplementation(async () => "ready");
    render({ enabled: true, locale: null, hapticFeedback: true }, () => {});
    await settle();
    prepare.mockClear();
    prepare.mockImplementation(async () => "speechDenied");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(prepare).toHaveBeenCalledWith({ locale: "zh-CN", requestAccess: false });
    expect(query('[data-testid="dictation-retry"]')).not.toBeNull();
  });
});

describe("macOS 26+ on-device model download", () => {
  it("never triggers a download on passive status checks or focus; only explicit enable does", async () => {
    prepare.mockImplementation(async () => "resourcesRequired");
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    expect(downloadResources).not.toHaveBeenCalled();
    expect(statusText()).toContain("本机听写模型尚未下载");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(downloadResources).not.toHaveBeenCalled();
    expect(prepare.mock.calls.every(([input]) => input.requestAccess === false)).toBe(true);
  });

  it("shows waiting, determinate progress and enables only after download + recheck succeeds", async () => {
    let resolveDownload: (() => void) | null = null;
    let progressHandler: ((progress: { fraction: number | null }) => void) | null = null;
    let call = 0;
    prepare.mockImplementation(async () => {
      call += 1;
      // 1: initial passive check, 2: explicit probe, 3: post-download recheck
      return call === 1 || call === 2 ? "resourcesRequired" : "ready";
    });
    downloadResources.mockImplementation(
      (input: { locale: string; onProgress: (progress: { fraction: number | null }) => void }) => {
        progressHandler = input.onProgress;
        return new Promise<void>((resolve) => {
          resolveDownload = resolve;
        });
      },
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    expect(downloadResources).not.toHaveBeenCalled();

    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(downloadResources).toHaveBeenCalledTimes(1);
    expect(downloadResources).toHaveBeenCalledWith(expect.objectContaining({ locale: "zh-CN" }));
    // 下载在途：开关显示开启态，但草稿仍未写入 enabled: true。
    expect(toggle().checked).toBe(true);
    expect(changes).toHaveLength(0);
    expect(statusText()).toContain("正在等待系统下载本机听写模型");
    expect(query('[data-testid="dictation-resource-progress"]')).toBeNull();
    expect(query('[data-testid="dictation-permission-status"]')?.getAttribute("aria-busy")).toBe(
      "true",
    );

    await act(async () => {
      progressHandler?.({ fraction: 0.42 });
      await Promise.resolve();
    });
    expect(statusText()).toContain("42%");
    const progressbar = query('[data-testid="dictation-resource-progress"]');
    expect(progressbar?.getAttribute("role")).toBe("progressbar");
    expect(progressbar?.getAttribute("aria-valuenow")).toBe("42");
    expect(progressbar?.getAttribute("aria-valuetext")).toBe("42%");

    await act(async () => {
      progressHandler?.({ fraction: null });
      resolveDownload?.();
      await flushMicrotasks();
    });
    expect(changes.at(-1)).toEqual({ enabled: true, locale: null, hapticFeedback: true });
    expect(toggle().checked).toBe(true);
    expect(statusText()).toContain("已就绪");
  });

  it("shows a failure message with Retry and retries the download explicitly", async () => {
    let installed = false;
    prepare.mockImplementation(async () => (installed ? "ready" : "resourcesRequired"));
    downloadResources.mockRejectedValueOnce(new Error("resourceDownloadFailed"));
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    await act(async () => {
      toggle().click();
      await flushMicrotasks();
    });
    expect(downloadResources).toHaveBeenCalledTimes(1);
    expect(toggle().checked).toBe(false);
    expect(changes).toHaveLength(0);
    expect(statusText()).toContain("本机听写模型下载失败");
    expect(query('[data-testid="dictation-permission-status"]')?.getAttribute("data-tone")).toBe(
      "problem",
    );
    const retry = query('[data-testid="dictation-retry"]');
    expect(retry).not.toBeNull();
    expect(query('[data-testid="dictation-open-system-settings"]')).toBeNull();

    downloadResources.mockImplementationOnce(async () => {
      installed = true;
    });
    await act(async () => {
      retry!.click();
      await flushMicrotasks();
    });
    expect(downloadResources).toHaveBeenCalledTimes(2);
    expect(statusText()).toContain("已就绪");
    expect(toggle().checked).toBe(false);
    expect(changes).toHaveLength(0);
  });

  it("ignores stale progress and completion after switching language mid-download", async () => {
    const downloads: Array<{
      requestId: number;
      locale: string;
      onProgress: (progress: { fraction: number | null }) => void;
      resolve: () => void;
    }> = [];
    prepare.mockImplementation(async () => "resourcesRequired");
    downloadResources.mockImplementation(
      (input: {
        requestId: number;
        locale: string;
        onProgress: (progress: { fraction: number | null }) => void;
      }) => {
        return new Promise<void>((resolve) => {
          downloads.push({
            requestId: input.requestId,
            locale: input.locale,
            onProgress: input.onProgress,
            resolve,
          });
        });
      },
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();

    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(downloads).toHaveLength(1);
    expect(downloads[0].locale).toBe("zh-CN");

    await act(async () => {
      const select = query("#dictation-language") as HTMLSelectElement;
      select.value = "en-US";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(downloads).toHaveLength(2);
    expect(downloads[1].locale).toBe("en-US");
    expect(downloads[1].requestId).not.toBe(downloads[0].requestId);
    expect(cancelDownloadResources).toHaveBeenCalledWith({
      requestId: downloads[0].requestId,
    });

    // 旧语言的迟到进度不得覆盖新语言状态。
    await act(async () => {
      downloads[0].onProgress({ fraction: 0.9 });
      await Promise.resolve();
    });
    expect(statusText()).toContain("正在等待系统下载本机听写模型");
    await act(async () => {
      downloads[1].onProgress({ fraction: 0.25 });
      await Promise.resolve();
    });
    expect(statusText()).toContain("25%");

    // 旧语言下载完成（迟到的 ready）不得把开关打开或覆盖新语言。
    prepare.mockImplementation(async () => "ready");
    await act(async () => {
      downloads[0].resolve();
      await flushMicrotasks();
    });
    expect(toggle().checked).toBe(true); // 仍是新语言 enablePending
    expect(changes.at(-1)?.locale).toBe("en-US");
    expect(changes.at(-1)?.enabled).not.toBe(true);

    await act(async () => {
      downloads[1].resolve();
      await flushMicrotasks();
    });
    expect(changes.at(-1)).toEqual({ enabled: true, locale: "en-US", hapticFeedback: true });
    expect(toggle().checked).toBe(true);
  });

  it("ignores a late download resolution after the settings section unmounts", async () => {
    let resolveDownload: (() => void) | null = null;
    let requestId = 0;
    prepare.mockImplementation(async () => "resourcesRequired");
    downloadResources.mockImplementation(
      (input: { requestId: number }) =>
        new Promise<void>((resolve) => {
          requestId = input.requestId;
          resolveDownload = resolve;
        }),
    );
    const changes: AppDictationSettings[] = [];
    render({ enabled: false, locale: null, hapticFeedback: true }, (next) => changes.push(next));
    await settle();
    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(resolveDownload).not.toBeNull();
    act(() => root.unmount());
    container.remove();
    expect(cancelDownloadResources).toHaveBeenCalledWith({ requestId });
    await act(async () => {
      resolveDownload?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes).toHaveLength(0);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  it("uses a fresh native request id after the settings section remounts", async () => {
    const requestIds: number[] = [];
    prepare.mockImplementation(async () => "resourcesRequired");
    downloadResources.mockImplementation((input: { requestId: number }) => {
      requestIds.push(input.requestId);
      return new Promise<void>(() => {});
    });
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestIds).toHaveLength(1);
    const firstRequestId = requestIds[0];

    act(() => root.unmount());
    container.remove();
    expect(cancelDownloadResources).toHaveBeenCalledWith({ requestId: firstRequestId });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestIds).toHaveLength(2);
    expect(requestIds[1]).not.toBe(firstRequestId);
  });

  it("invalidates an in-flight download when the toggle is switched off", async () => {
    let resolveDownload: (() => void) | null = null;
    let progressHandler: ((progress: { fraction: number | null }) => void) | null = null;
    let requestId = 0;
    prepare.mockImplementation(async () => "resourcesRequired");
    downloadResources.mockImplementation(
      (input: {
        requestId: number;
        onProgress: (progress: { fraction: number | null }) => void;
      }) => {
        requestId = input.requestId;
        progressHandler = input.onProgress;
        return new Promise<void>((resolve) => {
          resolveDownload = resolve;
        });
      },
    );
    const changes: AppDictationSettings[] = [];
    render({ enabled: false, locale: null, hapticFeedback: true }, (next) => changes.push(next));
    await settle();
    await act(async () => {
      toggle().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(toggle().checked).toBe(true);
    await act(async () => {
      toggle().click();
      await Promise.resolve();
    });
    expect(cancelDownloadResources).toHaveBeenCalledWith({ requestId });
    expect(toggle().checked).toBe(false);
    await act(async () => {
      progressHandler?.({ fraction: 0.7 });
      resolveDownload?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(changes).toHaveLength(0);
    expect(toggle().checked).toBe(false);
    expect(statusText()).not.toContain("70%");
  });

  it("triggers a download on an explicit language switch when resources are missing", async () => {
    let call = 0;
    prepare.mockImplementation(async () => {
      call += 1;
      // initial mount passive -> ready, explicit switch check -> resourcesRequired,
      // post-download check -> ready
      return call === 2 ? "resourcesRequired" : "ready";
    });
    downloadResources.mockResolvedValue(undefined);
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    expect(downloadResources).not.toHaveBeenCalled();
    await act(async () => {
      const select = query("#dictation-language") as HTMLSelectElement;
      select.value = "en-US";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await flushMicrotasks();
    });
    expect(changes.at(-1)).toEqual({ enabled: false, locale: "en-US", hapticFeedback: true });
    expect(downloadResources).toHaveBeenCalledTimes(1);
    expect(downloadResources).toHaveBeenCalledWith(expect.objectContaining({ locale: "en-US" }));
    expect(toggle().checked).toBe(false);
  });

  it("shows resource timeout as retryable and retries with a fresh request id", async () => {
    let installed = false;
    const requestIds: number[] = [];
    prepare.mockImplementation(async () => (installed ? "ready" : "resourcesRequired"));
    downloadResources.mockImplementationOnce(
      (input: {
        requestId: number;
        locale: string;
        onProgress: (p: { fraction: number | null }) => void;
      }) => {
        void input.onProgress;
        requestIds.push(input.requestId);
        return Promise.reject(new Error("timeout"));
      },
    );
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    await act(async () => {
      toggle().click();
      await flushMicrotasks();
    });
    expect(requestIds).toHaveLength(1);
    expect(toggle().checked).toBe(false);
    expect(statusText()).toContain("准备超时");
    const retry = query('[data-testid="dictation-retry"]');
    expect(retry).not.toBeNull();

    downloadResources.mockImplementationOnce(
      async (input: {
        requestId: number;
        locale: string;
        onProgress: (p: { fraction: number | null }) => void;
      }) => {
        void input.onProgress;
        requestIds.push(input.requestId);
        installed = true;
      },
    );
    await act(async () => {
      retry!.click();
      await flushMicrotasks();
    });
    expect(requestIds).toHaveLength(2);
    expect(requestIds[1]).not.toBe(requestIds[0]);
    expect(statusText()).toContain("已就绪");
    expect(toggle().checked).toBe(false);
  });
});

describe("DictationSettingsSection progressive disclosure", () => {
  it("collapses language/haptics/status when off and expands when enabled", async () => {
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    const disclosure = query('[data-testid="dictation-settings-disclosure"]')!;
    expect(disclosure.dataset.state).toBe("closed");
    expect(disclosure.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(true);
    expect(disclosure.className).toContain("ink-disclosure");
    // 主开关仍然可见可操作
    expect(toggle().checked).toBe(false);

    render({ enabled: true, locale: "zh-CN", hapticFeedback: true }, () => {});
    await settle();
    const expanded = query('[data-testid="dictation-settings-disclosure"]')!;
    expect(expanded.dataset.state).toBe("open");
    expect(expanded.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(false);
    expect(query("#dictation-language")).not.toBeNull();
    expect(query('[data-testid="dictation-haptic-toggle"]')).not.toBeNull();
  });

  it("expands on authorization error and download error, and does not try haptics when off", async () => {
    prepare.mockImplementation(async () => "microphoneDenied");
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    expect(query('[data-testid="dictation-settings-disclosure"]')!.dataset.state).toBe("closed");

    await act(async () => {
      toggle().click();
      await flushMicrotasks();
    });
    expect(query('[data-testid="dictation-settings-disclosure"]')!.dataset.state).toBe("open");
    expect(statusText()).toContain("麦克风未授权");
    expect(query('[data-testid="dictation-retry"]')).not.toBeNull();
    expect(haptic).not.toHaveBeenCalled();

    // 下载失败：保持展开并给出重试。
    prepare.mockImplementation(async () => "resourcesRequired");
    downloadResources.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    await act(() => root.unmount());
    root = createRoot(container);
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();
    await act(async () => {
      toggle().click();
      await flushMicrotasks();
    });
    expect(query('[data-testid="dictation-settings-disclosure"]')!.dataset.state).toBe("open");
    expect(statusText().length).toBeGreaterThan(0);
    expect(haptic).not.toHaveBeenCalled();
  });

  it("does not attempt haptics on mount, disable, or while collapsed", async () => {
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: true, locale: "zh-CN", hapticFeedback: true }, onChange);
    await settle();
    expect(haptic).not.toHaveBeenCalled();
    await act(async () => {
      toggle().click();
      await flushMicrotasks();
    });
    expect(haptic).not.toHaveBeenCalled();
    expect(query('[data-testid="dictation-settings-disclosure"]')!.dataset.state).toBe("closed");
  });
});

describe("DictationSettingsSection explicit permission checking disclosure", () => {
  it("stays collapsed during the passive mount probe even while permission status is checking", async () => {
    let resolveProbe: ((status: string) => void) | null = null;
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
    );
    render({ enabled: false, locale: null, hapticFeedback: true }, () => {});
    await settle();
    expect(prepare).toHaveBeenCalledWith({ locale: "zh-CN", requestAccess: false });
    const disclosure = query('[data-testid="dictation-settings-disclosure"]')!;
    expect(disclosure.dataset.state).toBe("closed");
    expect(disclosure.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(true);
    expect(statusText()).toContain("正在检查权限");
    await act(async () => {
      resolveProbe?.("permissionRequired");
      await flushMicrotasks();
    });
    expect(disclosure.dataset.state).toBe("closed");
  });

  it("keeps the disclosure expanded with a perceptible busy state while an explicit retry checks permission", async () => {
    let resolveRetry: ((status: string) => void) | null = null;
    prepare.mockImplementation(async () => "microphoneDenied");
    const changes: AppDictationSettings[] = [];
    const onChange = (next: AppDictationSettings) => {
      changes.push(next);
      render(next, onChange);
    };
    render({ enabled: false, locale: null, hapticFeedback: true }, onChange);
    await settle();

    await act(async () => {
      toggle().click();
      await flushMicrotasks();
    });
    const disclosure = query('[data-testid="dictation-settings-disclosure"]')!;
    expect(disclosure.dataset.state).toBe("open");
    expect(query('[data-testid="dictation-retry"]')).not.toBeNull();

    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve;
        }),
    );
    await act(async () => {
      query('[data-testid="dictation-retry"]')!.click();
      await flushMicrotasks();
    });
    // 显式重试进行中：即使开关关闭且尚未到终态，也必须保持展开且不 inert，显示检查中的进度。
    expect(disclosure.dataset.state).toBe("open");
    expect(disclosure.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(false);
    expect(statusText()).toContain("正在检查权限");
    expect(query('[data-testid="dictation-permission-status"]')?.getAttribute("aria-busy")).toBe(
      "true",
    );

    await act(async () => {
      resolveRetry?.("microphoneDenied");
      await flushMicrotasks();
    });
    expect(disclosure.dataset.state).toBe("open");
    expect(statusText()).toContain("麦克风未授权");
    expect(haptic).not.toHaveBeenCalled();
  });
});
