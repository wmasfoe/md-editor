import { describe, expect, it, vi } from "vitest";

import {
  AI_REQUEST_PREEMPTED_REASON,
  AiRequestScheduler,
  STANDARD_LOCAL_MODEL_ID,
  createLocalAffinityKey,
  type LocalInferenceRequest,
} from "../../src/index.ts";
import {
  createEmptyStyleProfileDocument,
  findStyleRelinkCandidate,
  hashStyleText,
  type StyleInferencePort,
  type StyleLearningHost,
  type StyleProfileDocument,
} from "../../src/style/index.ts";
import {
  BOOTSTRAP_ROUNDS,
  ROUND_CHANGE_THRESHOLD,
  STYLE_RUNTIME_BUSY_ERROR,
  StyleLearningEngine,
  wasClearedSince,
} from "../../src/style/engine-entry.ts";
import { sample as makeSample, spacedTechArticle, workspace as makeWorkspace } from "./fixtures.ts";

/** 内存中的工作区与存储 */
class FakeHost implements StyleLearningHost {
  public files = new Map<string, string>();
  public document: StyleProfileDocument | null = null;
  public reads: string[] = [];
  public saves = 0;

  public constructor(public rootPath = "/notes/blog") {}

  public async scanSamples() {
    return {
      rootPath: this.rootPath,
      truncated: false,
      samples: [...this.files.entries()].map(([relPath, content]) => ({
        relPath,
        sha256: `sha-${hashStyleText(content)}`,
        bytes: content.length,
        modifiedMs: 1,
      })),
    };
  }

  public async readSample(relPath: string) {
    this.reads.push(relPath);
    const content = this.files.get(relPath);
    if (content === undefined) throw new Error("missing");
    return content;
  }

  public async loadProfile() {
    return this.document;
  }

  public async saveProfile(document: StyleProfileDocument) {
    this.saves += 1;
    this.document = structuredClone(document);
  }

  /** 与桌面宿主相同的语义：基于最新文档应用修改，写入时递增 revision */
  public async updateProfile(mutate: (latest: StyleProfileDocument) => StyleProfileDocument) {
    const latest = this.document ?? createEmptyStyleProfileDocument();
    const next = { ...mutate(latest), revision: (latest.revision ?? 0) + 1 };
    await this.saveProfile(next);
    return structuredClone(next);
  }
}

const FORMAL = "formality=formal;organization=conclusion-first;exampleUsage=frequent";

function setup(
  options: { files?: number; output?: (request: LocalInferenceRequest) => Promise<string> } = {},
) {
  const host = new FakeHost();
  for (let index = 0; index < (options.files ?? 9); index += 1) {
    host.files.set(`post-${index}.md`, spacedTechArticle(`Topic${index}`));
  }
  const scheduler = new AiRequestScheduler(2);
  const bridge = vi.fn(options.output ?? (async () => FORMAL));
  const schedule = vi.fn(scheduler.schedule.bind(scheduler)) as StyleInferencePort["schedule"];
  const inference: StyleInferencePort = { schedule, bridge };
  const engine = new StyleLearningEngine({
    host,
    inference,
    now: () => new Date("2026-11-09T00:00:00Z"),
  });
  return {
    host,
    scheduler,
    bridge,
    schedule: schedule as unknown as ReturnType<typeof vi.fn>,
    engine,
  };
}

describe("style learning engine", () => {
  it("U-EN-1: bootstraps on first run with enough samples into active rules", async () => {
    const { engine, host } = setup({ files: 15 });
    const outcome = await engine.run();

    expect(outcome.status).toBe("learned");
    const workspace = host.document!.workspaces[0]!;
    expect(workspace.roundCount).toBe(BOOTSTRAP_ROUNDS);
    expect(workspace.changesSinceRound).toBe(0);
    const active = workspace.rules
      .filter((rule) => rule.status === "active")
      .map((rule) => rule.dimension);
    expect(active).toEqual(
      expect.arrayContaining([
        "cjkLatinSpacing",
        "cjkPunctuationWidth",
        "formality",
        "organization",
      ]),
    );
  });

  it("U-EN-1: does not start with fewer than five samples, then waits for N changes", async () => {
    const few = setup({ files: 4 });
    expect((await few.engine.run()).status).toBe("updated");
    expect(few.bridge).not.toHaveBeenCalled();

    const { engine, host, bridge } = setup({ files: 6 });
    await engine.run();
    const calls = bridge.mock.calls.length;
    host.files.set("new-1.md", spacedTechArticle("New"));
    const outcome = await engine.run();
    console.log(
      "status",
      outcome.status,
      "files",
      host.files.size,
      "ws",
      JSON.stringify(host.document!.workspaces.map((w) => [w.id, w.rootPath, w.samples.length])),
      "global",
      JSON.stringify(host.document!.global.rules),
    );
    expect(host.document!.workspaces[0]!.changesSinceRound).toBe(1);
    expect(bridge.mock.calls.length).toBe(calls);

    for (let index = 0; index < ROUND_CHANGE_THRESHOLD; index += 1) {
      host.files.set(`batch-${index}.md`, spacedTechArticle(`Batch${index}`));
    }
    expect((await engine.run()).status).toBe("learned");
    expect(host.document!.workspaces[0]!.roundCount).toBe(BOOTSTRAP_ROUNDS + 1);
    // 只为新样本调用模型，未变化的样本复用已存标签。
    expect(bridge.mock.calls.length - calls).toBe(ROUND_CHANGE_THRESHOLD + 1);
  });

  it("U-EN-2: removed samples are dropped and re-aggregated without calling the model", async () => {
    const { engine, host, bridge } = setup({ files: 6 });
    await engine.run();
    const calls = bridge.mock.calls.length;
    host.files.delete("post-0.md");
    host.files.delete("post-1.md");

    const outcome = await engine.run();
    console.log(
      "status",
      outcome.status,
      "files",
      host.files.size,
      "ws",
      JSON.stringify(host.document!.workspaces.map((w) => [w.id, w.rootPath, w.samples.length])),
      "global",
      JSON.stringify(host.document!.global.rules),
    );
    const workspace = host.document!.workspaces[0]!;
    expect(workspace.samples.map((s) => s.relPath)).not.toContain("post-0.md");
    expect(bridge.mock.calls.length).toBe(calls);
    // 支持文件不足 5 个，已生效规则退场。
    expect(workspace.rules.find((rule) => rule.dimension === "formality")?.status).toBe("retired");
  });

  it("U-EN-3: only the local Standard model is requested through the bridge", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { engine, bridge } = setup({ files: 6 });
    await engine.run();
    expect(bridge).toHaveBeenCalled();
    for (const [request] of bridge.mock.calls) {
      expect(request.modelId).toBe(STANDARD_LOCAL_MODEL_ID);
      expect(request.task).toBe("style-analysis");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("U-EN-3: an unavailable Standard model reports failure without writing a round", async () => {
    const { engine, host } = setup({
      files: 6,
      output: async () => {
        throw new Error("本地模型 md-editor-writer-standard 尚未下载");
      },
    });
    const outcome = await engine.run();
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toContain("尚未下载");
    expect(host.document!.workspaces[0]!.roundCount).toBe(0);
  });

  it("skips background classification silently when the local runtime is unavailable", async () => {
    for (const code of [
      "local-ai-runtime-missing",
      "local-ai-runtime-incompatible",
      "local-ai-runtime-corrupt",
    ]) {
      const runtimeError = Object.assign(new Error("本地推理运行时不可用"), { code });
      const { engine, host } = setup({
        files: 6,
        output: async () => {
          throw runtimeError;
        },
      });
      const outcome = await engine.run();
      expect(outcome.status).toBe("skipped");
      expect(outcome.error).toBeUndefined();
      expect(outcome.document).toBeUndefined();
      expect(host.document!.workspaces[0]!.roundCount).toBe(0);
    }
  });

  it("U-EN-4: a preempted chunk is discarded and no partial round is written", async () => {
    let release!: () => void;
    const started = new Promise<void>((resolve) => (release = resolve));
    const { engine, host, scheduler } = setup({
      files: 6,
      output: (_request) =>
        new Promise<string>((_resolve, reject) => {
          release();
          // 抢占时调度器中止 run 的 signal；fake bridge 不监听，直接挂起，
          // 由调度器拒绝 promise 来模拟。
          void reject;
        }),
    });
    const run = engine.run();
    await started;
    const user = scheduler.schedule({
      scope: { documentId: "draft.md", task: "completion" },
      priority: "urgent",
      affinityKey: createLocalAffinityKey("md-editor-writer-lite", "completion"),
      run: async () => "continued",
    });
    await expect(user.promise).resolves.toBe("continued");
    const outcome = await run;
    expect(outcome.status).toBe("preempted");
    expect(host.document!.workspaces[0]!.roundCount).toBe(0);
    expect(AI_REQUEST_PREEMPTED_REASON).toBe("preempted");
  });

  it("U-EN-5: failures are returned as status instead of thrown", async () => {
    const host = new FakeHost();
    host.scanSamples = async () => {
      throw new Error("当前没有打开的工作区");
    };
    const engine = new StyleLearningEngine({
      host,
      inference: { schedule: vi.fn(), bridge: vi.fn() } as unknown as StyleInferencePort,
    });
    await expect(engine.run()).resolves.toMatchObject({
      status: "failed",
      error: "当前没有打开的工作区",
    });
  });

  it("U-EN-6: every classification chunk is scheduled exclusively through the shared port", async () => {
    const { engine, bridge, schedule } = setup({ files: 6 });
    await engine.run();
    expect(schedule).toHaveBeenCalledTimes(bridge.mock.calls.length);
    for (const [options] of schedule.mock.calls) {
      expect(options).toMatchObject({
        exclusive: true,
        priority: "background",
        affinityKey: `local:${STANDARD_LOCAL_MODEL_ID}:none`,
        scope: { task: "style-analysis" },
      });
    }
  });

  it("U-EN-7: a busy runtime gives up this idle window without retrying", async () => {
    const { engine, host, bridge } = setup({
      files: 6,
      output: async () => {
        throw new Error(STYLE_RUNTIME_BUSY_ERROR);
      },
    });
    const outcome = await engine.run();
    expect(outcome.status).toBe("busy");
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(host.document!.workspaces[0]!.roundCount).toBe(0);
  });

  it("U-EN-8: a modified sample drops its old features immediately and is re-classified next round", async () => {
    const { engine, host, bridge } = setup({ files: 6 });
    await engine.run();
    const before = host.document!.workspaces[0]!.samples.find((s) => s.relPath === "post-0.md")!;
    expect(Object.keys(before.labels).length).toBeGreaterThan(0);

    host.files.set("post-0.md", "我们用React写界面,再用TypeScript写类型.".repeat(12));
    const calls = bridge.mock.calls.length;
    const outcome = await engine.run();
    console.log(
      "status",
      outcome.status,
      "files",
      host.files.size,
      "ws",
      JSON.stringify(host.document!.workspaces.map((w) => [w.id, w.rootPath, w.samples.length])),
      "global",
      JSON.stringify(host.document!.global.rules),
    );
    const after = host.document!.workspaces[0]!.samples.find((s) => s.relPath === "post-0.md")!;
    expect(after.sha256).not.toBe(before.sha256);
    expect(after.labels).toEqual({});
    expect(after.stats.cjkLatinSpacing?.value).toBe(0);
    expect(bridge.mock.calls.length).toBe(calls);
  });

  it("marks a swapped directory unlinked and relinks only when enabled", async () => {
    const { engine, host } = setup({ files: 6 });
    await engine.run();
    const original = host.document!.workspaces[0]!;

    // 原目录被替换成完全不同的内容。
    host.files = new Map([["other.md", spacedTechArticle("Unrelated")]]);
    await engine.run();
    expect(host.document!.workspaces.find((w) => w.id === original.id)?.linkState).toBe("unlinked");

    // 原内容出现在新路径下，开启找回后改绑。
    host.rootPath = "/notes/moved-blog";
    host.files = new Map(
      original.samples.map((s, i) => [s.relPath, spacedTechArticle(`Topic${i}`)]),
    );
    const unlinkedDocument = structuredClone(host.document!);
    const noRelink = await engine.run();
    expect(noRelink.relinked).toBeUndefined();
    // 未开启找回时按新目录学习，原画像保持失去关联。
    expect(noRelink.workspaceId).not.toBe(original.id);
    expect(host.document!.workspaces.find((w) => w.id === original.id)?.linkState).toBe("unlinked");

    host.document = unlinkedDocument;
    const relinked = await engine.run({ autoRelink: true });
    expect(relinked.relinked).toEqual({ profileId: original.id, previousRoot: "/notes/blog" });
    expect(host.document!.workspaces.find((w) => w.id === original.id)).toMatchObject({
      linkState: "linked",
      rootPath: "/notes/moved-blog",
    });
  });

  it("excludes accepted AI sentences recorded for the workspace", async () => {
    const { engine, host } = setup({ files: 6 });
    await engine.run();
    const workspaceId = host.document!.workspaces[0]!.id;
    const aiSentence = "这是 AI 续写的一句话。";
    host.document = {
      ...host.document!,
      aiSegments: { [workspaceId]: { "ai.md": [hashStyleText(aiSentence)] } },
    };
    host.files.set("ai.md", `${aiSentence}`.repeat(30));
    await engine.run();
    const sample = host.document!.workspaces[0]!.samples.find((s) => s.relPath === "ai.md")!;
    expect(sample.eligible).toBe(false);
  });

  it("starts from an empty document when none is stored", () => {
    expect(createEmptyStyleProfileDocument()).toMatchObject({ version: 1, workspaces: [] });
  });
});

describe("style learning engine with edit feedback", () => {
  /** 学习一次后，给工作区写入编辑特征，再新增足够的文章触发下一轮 */
  async function learnWithFeedback(
    dimension: "sentenceLength" | "formality",
    value: string,
    count: number,
  ) {
    const { engine, host } = setup({ files: 6 });
    await engine.run();
    const workspace = host.document!.workspaces[0]!;
    const before = workspace.rules.find((rule) => rule.dimension === dimension);
    host.document = {
      ...host.document!,
      editFeedback: {
        [workspace.id]: Array.from({ length: count }, (_, i) => ({
          at: `2099-01-0${i + 1}`,
          dimension,
          value,
        })),
      },
    };
    for (let index = 0; index < ROUND_CHANGE_THRESHOLD; index += 1) {
      host.files.set(`more-${index}.md`, spacedTechArticle(`More${index}`));
    }
    await engine.run();
    const latest = host.document!.workspaces[0]!.rules.find(
      (rule) => rule.dimension === dimension,
    )!;
    return { before, latest };
  }

  it("U-EF-3: feedback fills a dimension the samples cannot decide", async () => {
    const { latest } = await learnWithFeedback("sentenceLength", "short", 4);
    // 样本统计本轮判定为 medium，与反馈冲突：反馈不覆盖样本结论。
    expect(latest.rounds.at(-1)!.value).toBe("medium");
    expect(latest.rounds.at(-1)!.supportSampleIds.some((id) => id.startsWith("edit:"))).toBe(false);
  });

  it("U-EF-3: feedback agreeing with the samples adds support to the latest round", async () => {
    const { before, latest } = await learnWithFeedback("formality", "formal", 3);
    const round = latest.rounds.at(-1)!;
    expect(round.value).toBe("formal");
    expect(round.supportSampleIds.filter((id) => id.startsWith("edit:"))).toHaveLength(3);
    expect(latest.rounds.length).toBeGreaterThan(before?.rounds.length ?? 0);
  });
});

describe("style learning engine data consistency", () => {
  it("keeps custom rules and AI segments written by others during a run", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { engine, host } = setup({
      files: 6,
      output: async () => {
        await gate;
        return FORMAL;
      },
    });
    const run = engine.run();
    await vi.waitFor(() => expect(host.saves).toBeGreaterThan(0));
    // 学习进行中，设置窗口新增了自定义规则，编辑器记录了采纳的 AI 句子。
    host.document = {
      ...host.document!,
      custom: [{ kind: "note", id: "n1", text: "少用感叹号。" }],
      aiSegments: { "ws-x": { "a.md": ["n1:abc"] } },
    };
    release();
    await expect(run).resolves.toMatchObject({ status: "learned" });
    expect(host.document!.custom).toEqual([{ kind: "note", id: "n1", text: "少用感叹号。" }]);
    expect(host.document!.aiSegments).toEqual({ "ws-x": { "a.md": ["n1:abc"] } });
    expect(host.document!.workspaces[0]!.roundCount).toBe(BOOTSTRAP_ROUNDS);
  });

  it("does not rewrite the profile when nothing changed", async () => {
    const { engine, host } = setup({ files: 4 });
    await engine.run();
    const saves = host.saves;
    expect((await engine.run()).status).toBe("idle");
    expect(host.saves).toBe(saves);
  });

  it("cancelling the run cancels scheduled classification and writes no labels", async () => {
    const controller = new AbortController();
    let started = 0;
    const { engine, host } = setup({
      files: 6,
      output: (_request) =>
        new Promise<string>(() => {
          started += 1;
          controller.abort();
        }),
    });
    const outcome = await engine.run({ signal: controller.signal });
    expect(outcome.status).toBe("preempted");
    expect(started).toBe(1);
    expect(
      host.document!.workspaces[0]!.samples.every(
        (sample) => Object.keys(sample.labels).length === 0,
      ),
    ).toBe(true);
  });

  it("does not re-classify samples already labelled before a preemption", async () => {
    let calls = 0;
    let preemptOnce = true;
    const { engine, host, scheduler } = setup({
      files: 6,
      output: async () => {
        calls += 1;
        if (calls === 3 && preemptOnce) {
          preemptOnce = false;
          // 用户请求抢占第 3 个分类块。
          scheduler.schedule({
            scope: { documentId: "draft.md", task: "completion" },
            priority: "urgent",
            affinityKey: createLocalAffinityKey("md-editor-writer-lite", "completion"),
            run: async () => "x",
          });
          await new Promise(() => {});
        }
        return FORMAL;
      },
    });
    expect((await engine.run()).status).toBe("preempted");
    const labelledAfterFirst = host.document!.workspaces[0]!.samples.filter(
      (sample) => Object.keys(sample.labels).length > 0,
    ).length;
    expect(labelledAfterFirst).toBe(2);
    calls = 0;
    expect((await engine.run()).status).toBe("learned");
    expect(calls).toBe(6 - labelledAfterFirst);
  });
});

describe("style learning engine after data is cleared", () => {
  it("discards the round when data was cleared while it ran", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { engine, host } = setup({
      files: 6,
      output: async () => {
        await gate;
        return FORMAL;
      },
    });
    // 已经保存过一次（有 revision 与 epoch）。
    host.document = { ...createEmptyStyleProfileDocument(), revision: 3 };
    const run = engine.run();
    await vi.waitFor(() => expect(host.saves).toBeGreaterThan(0));
    // 学习进行中，用户在设置窗口清除了数据。
    host.document = null;
    host.saves = 0;
    release();
    await expect(run).resolves.toEqual({ status: "discarded" });
    expect(host.document).toBeNull();
    expect(host.saves).toBe(0);
  });

  it("detects a cleared or replaced document by revision and epoch", () => {
    const saved = { ...createEmptyStyleProfileDocument(), revision: 2 };
    expect(wasClearedSince(saved, { ...createEmptyStyleProfileDocument() })).toBe(true);
    expect(wasClearedSince(saved, { ...saved, revision: 5 })).toBe(false);
    expect(wasClearedSince(saved, { ...createEmptyStyleProfileDocument(), revision: 5 })).toBe(
      true,
    );
    expect(
      wasClearedSince(createEmptyStyleProfileDocument(), createEmptyStyleProfileDocument()),
    ).toBe(false);
  });
});

describe("style learning engine ownership", () => {
  it("discards the round when another writer renamed samples or undid a relink meanwhile", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { engine, host } = setup({
      files: 6,
      output: async () => {
        await gate;
        return FORMAL;
      },
    });
    const run = engine.run();
    await vi.waitFor(() => expect(host.saves).toBeGreaterThan(0));
    const workspace = host.document!.workspaces[0]!;
    // 学习进行中，应用内重命名同步改写了样本路径。
    host.document = {
      ...host.document!,
      revision: (host.document!.revision ?? 0) + 1,
      workspaces: [
        {
          ...workspace,
          samples: workspace.samples.map((sample) => ({
            ...sample,
            relPath: `renamed/${sample.relPath}`,
          })),
        },
      ],
    };
    const renamed = structuredClone(host.document);
    release();
    await expect(run).resolves.toEqual({ status: "discarded" });
    expect(host.document).toEqual(renamed);
  });

  it("keeps edit feedback written by the editor during a run", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { engine, host } = setup({
      files: 6,
      output: async () => {
        await gate;
        return FORMAL;
      },
    });
    const run = engine.run();
    await vi.waitFor(() => expect(host.saves).toBeGreaterThan(0));
    const id = host.document!.workspaces[0]!.id;
    const feedback = [{ at: "2099-01-01", dimension: "cjkLatinSpacing" as const, value: "spaced" }];
    host.document = { ...host.document!, editFeedback: { [id]: feedback } };
    release();
    await expect(run).resolves.toMatchObject({ status: "learned" });
    expect(host.document!.editFeedback).toEqual({ [id]: feedback });
  });

  it("does not relink to a folder where the user undid a relink", () => {
    const declined = makeWorkspace("w1", {
      linkState: "unlinked",
      relinkDeclined: ["/notes/new"],
      samples: ["a", "b", "c"].map((id) => makeSample(id, { paragraphHashes: [`${id}-1`] })),
    });
    const hashes = new Set(["a-1", "b-1", "c-1"]);
    expect(findStyleRelinkCandidate([declined], hashes, "/notes/new")).toBeUndefined();
    expect(findStyleRelinkCandidate([declined], hashes, "/notes/other")?.profileId).toBe("w1");
  });
});

describe("deleting samples refreshes the global layer", () => {
  it("retires a global rule when its supporting workspace drops below five files", async () => {
    const { engine, host } = setup({ files: 6 });
    await engine.run();
    const first = host.document!.workspaces[0]!;
    // 两个工作区都生效为正式语气 → 全局层生效。
    host.document = {
      ...host.document!,
      workspaces: [first, { ...first, id: "ws-2", rootPath: "/notes/second" }],
      global: {
        roundCount: 3,
        rules: [
          {
            dimension: "formality",
            value: "formal",
            status: "active",
            rounds: [{ round: 3, value: "formal", supportSampleIds: ["w1:a", "w2:a"] }],
          },
        ],
      },
    };
    // 删除 2/6 个文件：身份仍然关联（段落 hash 匹配率 > 0.3），但支持文件降到 4 个。
    for (const relPath of [...host.files.keys()].slice(0, 2)) host.files.delete(relPath);

    await engine.run();
    const workspace = host.document!.workspaces.find((entry) => entry.id === first.id)!;
    expect(workspace.samples).toHaveLength(4);
    expect(workspace.rules.every((rule) => rule.status !== "active")).toBe(true);
    // 全局层随之重算：只剩一个工作区支持 formal，规则退场。
    expect(host.document!.global.rules[0]!.status).toBe("retired");
  });
});
