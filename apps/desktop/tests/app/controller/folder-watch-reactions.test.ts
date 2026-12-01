/**
 * 文件监听失败策略：监听事件触发的刷新一旦失败，必须吞掉拒绝、停止监听、只提示一次。
 *
 * 回归对象是 INKPOINT-F/G/H/J/M/N：旧接线 `void refreshOpenedFolder(...)` 让
 * `refresh_markdown_folder` 的拒绝直接冒成全局 unhandledrejection，于是每次工作区被
 * 删除或改名都会进 Sentry，用户却看不到任何提示。
 */
import { describe, expect, it, vi } from "vitest";
import {
  createFolderWatchReactions,
  type FolderWatchNotice,
  type FolderWatchPorts,
} from "../../../src/app/controller/folder-watch-reactions";

interface Recorder {
  readonly ports: FolderWatchPorts;
  readonly notices: FolderWatchNotice[];
  readonly clearFolder: ReturnType<typeof vi.fn>;
  readonly stopWatching: ReturnType<typeof vi.fn>;
}

function createRecorder(refreshFolder: () => Promise<void>): Recorder {
  const notices: FolderWatchNotice[] = [];
  const clearFolder = vi.fn();
  const stopWatching = vi.fn();
  return {
    notices,
    clearFolder,
    stopWatching,
    ports: {
      refreshFolder,
      clearFolder,
      stopWatching,
      notify: (notice) => notices.push(notice),
    },
  };
}

/** 等一轮微任务 + 宏任务，让任何逃逸的 rejection 有机会被 process 捕获。 */
async function flushUnhandledRejections(): Promise<unknown[]> {
  const captured: unknown[] = [];
  const onUnhandled = (reason: unknown) => captured.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  return captured;
}

describe("文件监听失败策略", () => {
  it("刷新成功时不打扰用户，也不停止监听", async () => {
    const recorder = createRecorder(async () => {});
    const reactions = createFolderWatchReactions(recorder.ports);

    reactions.onFolderChanged();
    expect(await flushUnhandledRejections()).toEqual([]);

    expect(recorder.notices).toEqual([]);
    expect(recorder.stopWatching).not.toHaveBeenCalled();
    expect(recorder.clearFolder).not.toHaveBeenCalled();
  });

  it("刷新失败时不冒未捕获 rejection，停止监听并提示一次", async () => {
    const recorder = createRecorder(async () => {
      throw new Error("Failed to resolve root folder /tmp/gone: No such file or directory");
    });
    const reactions = createFolderWatchReactions(recorder.ports);

    reactions.onFolderChanged();
    expect(await flushUnhandledRejections()).toEqual([]);

    expect(recorder.stopWatching).toHaveBeenCalledTimes(1);
    expect(recorder.notices).toEqual(["folder-refresh-failed"]);
  });

  it("根目录消失时清空工作区状态，且重复事件只提示一次", () => {
    const recorder = createRecorder(async () => {});
    const reactions = createFolderWatchReactions(recorder.ports);

    reactions.onFolderMissing();
    reactions.onFolderMissing();

    expect(recorder.clearFolder).toHaveBeenCalledTimes(1);
    expect(recorder.stopWatching).toHaveBeenCalledTimes(1);
    expect(recorder.notices).toEqual(["folder-missing"]);
  });

  it("根目录消失后迟到的刷新失败不再重复提示", async () => {
    const recorder = createRecorder(async () => {
      throw new Error("Failed to resolve root folder /tmp/gone: No such file or directory");
    });
    const reactions = createFolderWatchReactions(recorder.ports);

    reactions.onFolderMissing();
    reactions.onFolderChanged();
    expect(await flushUnhandledRejections()).toEqual([]);

    expect(recorder.notices).toEqual(["folder-missing"]);
    // 停止监听在两种情况下都会发生，事件本身不再触发第二次。
    expect(recorder.stopWatching).toHaveBeenCalledTimes(2);
  });
});
