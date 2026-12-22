/**
 * @file app/writing-service.ts
 * @module @md-editor/ai
 * @description
 * 三端（Desktop / Web / uTools）统一复用的 AI 写作编排服务（App Harness 核心门面）。
 *
 * 严格遵循依赖倒置与四态承诺路由：
 * - 每个入口先调用 `resolveTaskRoute` 选定唯一执行端，失败直接阻断，绝不静默跨端降级；
 * - 再按承诺目标注入 `ModelClient`、runtime 亲和键与画像闸门；
 * - 上下文装配 / Prompt 构造 / 模型执行 / 护栏后处理全部下沉到 `AiWritingHarnessPipeline`。
 */

import { createAbortError } from "../adapters/http-transport.ts";
import type { ModelClient } from "../domain/model-client.ts";
import {
  getAiCompletionReadiness,
  resolveTaskRoute,
  type AiRouteTarget,
  type AiTaskRouteRequest,
  type AiTaskRouteResult,
} from "../domain/routing.ts";
import type {
  AiConnectionTestResult,
  AiContextSnapshot,
  AiDocumentContext,
  AiLocalModelDescriptor,
  AiSettings,
  AiWritingSuggestion,
  UnifiedEditDecision,
} from "../domain/types.ts";
import {
  type DocumentContextManager,
  distillDocumentProgressive,
  documentContextManager,
} from "./document-context.ts";
import { AiWritingHarnessPipeline } from "./harness-pipeline.ts";
import { createUnifiedMicroSlice } from "./harness-prompts.ts";
import { AiRequestScheduler, createLocalAffinityKey } from "./request-scheduler.ts";
import type { MergedStyleProfile } from "../style/types.ts";

export interface AiWritingServiceDeps {
  /** 由组合根注入的 `ModelClient` 解析函数 */
  readonly resolveClient: (
    settings: AiSettings,
    overrides?: { readonly fetchImpl?: typeof fetch; readonly target?: AiRouteTarget },
  ) => ModelClient;
  /** 当前宿主平台是否支持离线本地模型（默认 true；Web 与 uTools 传 false） */
  readonly allowLocal?: boolean;
  /** 可选自定义请求调度器 */
  readonly scheduler?: AiRequestScheduler;
  /** 可选自定义文档上下文管理器 */
  readonly documentContext?: DocumentContextManager;
  /** 可选自定义 Harness 管线（便于扩展或测试） */
  readonly pipeline?: AiWritingHarnessPipeline;
}

export interface AiContinuationOptions {
  /** 是否为单行幽灵文本（默认 true；快捷键主动续写可设为 false 以允许多行段落） */
  readonly isGhostText?: boolean;
  /** 触发方式：手动快捷键默认 manual，编辑器自动触发场景传 automatic */
  readonly trigger?: "manual" | "automatic";
  /**
   * 当前工作区的合并写作偏好（未经过闸门）。服务内统一按 `settings.styleLearning`
   * 判断能否附带：开关关闭、Lite 模型或云端未授权时都不会进入 prompt。
   */
  readonly profile?: MergedStyleProfile;
  readonly documentContext?: AiDocumentContext;
  readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface AiGrammarFixOptions {
  readonly trigger?: "manual" | "automatic";
  readonly documentContext?: AiDocumentContext;
  /**
   * 当前工作区的合并写作偏好（未经过闸门）。通过闸门后：
   * 云端纠错提示中说明哪些写法是用户习惯；结果中丢弃与习惯冲突的修改，
   * 并按机械维度追加 `kind: "style"` 的风格建议。
   */
  readonly profile?: MergedStyleProfile;
  readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface AiUnifiedEditOptions {
  readonly isGhostText?: boolean;
  readonly trigger?: "manual" | "automatic";
  /**
   * 当前工作区的合并写作偏好（未经过闸门）。服务内统一按 `settings.styleLearning`
   * 判断能否附带：开关关闭、Lite 模型或云端未授权时都不会进入 prompt。
   */
  readonly profile?: MergedStyleProfile;
  readonly documentContext?: AiDocumentContext;
  readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export class AiWritingService {
  public readonly scheduler: AiRequestScheduler;
  public readonly documentContext: DocumentContextManager;
  private readonly resolveClient: AiWritingServiceDeps["resolveClient"];
  private readonly allowLocal: boolean;
  private readonly pipeline: AiWritingHarnessPipeline;

  public constructor(deps: AiWritingServiceDeps) {
    this.resolveClient = deps.resolveClient;
    this.allowLocal = deps.allowLocal !== false;
    this.scheduler = deps.scheduler ?? new AiRequestScheduler(2);
    this.documentContext = deps.documentContext ?? documentContextManager;
    this.pipeline = deps.pipeline ?? new AiWritingHarnessPipeline();
  }

  /**
   * 检查当前配置是否满足指定任务的发起前置条件。
   */
  public checkReadiness(
    settings: AiSettings,
    intent: "continuation" | "editing" | "both" | "distill" = "both",
  ): string | null {
    return getAiCompletionReadiness(settings, intent, { allowLocal: this.allowLocal });
  }

  /**
   * 物理中断指定文档（或全部文档）指定任务类型的全部在途与排队请求。
   */
  public abort(
    documentId?: string,
    task?: "completion" | "gec" | "distill",
    reason = "aborted",
  ): void {
    this.scheduler.cancelDocument(documentId, task, reason);
  }

  /**
   * 发起光标处续写（Pre-Model 上下文切片 -> ModelClient.generate -> Post-Model 重叠消除与思维链剥离）。
   */
  public async continueWriting(
    settings: AiSettings,
    snapshot: AiContextSnapshot,
    options: AiContinuationOptions = {},
  ): Promise<AiWritingSuggestion> {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const route = this.resolveRoute(settings, {
      task: "continuation",
      trigger: options.trigger ?? "manual",
      localModelCatalog: options.localModelCatalog,
    });
    if (!route.ok) {
      throw new Error(route.message);
    }

    const isGhostText = options.isGhostText !== false;
    const client = this.resolveClient(settings, {
      fetchImpl: options.fetchImpl,
      target: route.target,
    });
    const documentId = snapshot.document?.filePath || "untitled";

    const scheduled = this.scheduler.schedule({
      scope: {
        documentId,
        task: "completion",
      },
      priority: isGhostText ? "normal" : "urgent",
      affinityKey: runtimeAffinityKey(route.target, settings, "completion"),
      run: async ({ signal: schedulerSignal }) => {
        const signal = combineSignals(options.signal, schedulerSignal);
        if (signal?.aborted) {
          throw createAbortError();
        }
        return this.pipeline.runContinuation({
          client,
          settings,
          target: route.target,
          snapshot,
          isGhostText,
          profile: options.profile,
          documentContext: options.documentContext,
          signal,
          timeoutMs: options.timeoutMs,
        });
      },
    });

    return scheduled.promise;
  }

  /**
   * 发起局部语法、错别字与标点修复（Pre-Model 纯文本构造 -> ModelClient.generate -> Post-Model 四重锚点定位校验）。
   */
  public async fixGrammar(
    settings: AiSettings,
    snapshot: AiContextSnapshot,
    options: AiGrammarFixOptions = {},
  ): Promise<AiWritingSuggestion> {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const route = this.resolveRoute(settings, {
      task: "editing",
      trigger: options.trigger ?? "manual",
      localModelCatalog: options.localModelCatalog,
    });
    if (!route.ok) {
      throw new Error(route.message);
    }

    const targetText =
      snapshot.selectedText || getParagraphBoundedTargetText(snapshot.before, snapshot.after);
    if (!targetText.trim()) {
      return {
        hasContinuation: false,
        hasEdit: false,
        edit: null,
      };
    }

    const client = this.resolveClient(settings, {
      fetchImpl: options.fetchImpl,
      target: route.target,
    });
    const documentId = snapshot.document?.filePath || "untitled";

    const scheduled = this.scheduler.schedule({
      scope: {
        documentId,
        task: "gec",
      },
      priority: "normal",
      affinityKey: runtimeAffinityKey(route.target, settings, "gec"),
      run: async ({ signal: schedulerSignal }) => {
        const signal = combineSignals(options.signal, schedulerSignal);
        if (signal?.aborted) {
          throw createAbortError();
        }
        return this.pipeline.runGrammarFix({
          client,
          settings,
          target: route.target,
          snapshot,
          targetText,
          profile: options.profile,
          documentContext: options.documentContext,
          signal,
          timeoutMs: options.timeoutMs,
        });
      },
    });

    return scheduled.promise;
  }

  /**
   * 类 Cursor Tab 统一单次前向推理（Action-First 协议）：
   * 一次前向推理同时决断就地 Diff 修复或 Ghost Text 续写，端到端延迟降低 60%+。
   */
  public async predictUnifiedEdit(
    settings: AiSettings,
    snapshot: AiContextSnapshot,
    options: AiUnifiedEditOptions = {},
  ): Promise<UnifiedEditDecision> {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const route = this.resolveRoute(settings, {
      task: "unified-edit",
      trigger: options.trigger ?? "manual",
      localModelCatalog: options.localModelCatalog,
    });
    if (!route.ok) {
      throw new Error(route.message);
    }

    const micro = createUnifiedMicroSlice(snapshot);
    if (!micro.slice.trim()) {
      return { action: "none", items: [] };
    }

    const client = this.resolveClient(settings, {
      fetchImpl: options.fetchImpl,
      target: route.target,
    });
    const documentId = snapshot.document?.filePath || "untitled";

    const scheduled = this.scheduler.schedule({
      scope: {
        documentId,
        task: "completion",
      },
      priority: options.isGhostText === false ? "urgent" : "normal",
      affinityKey: runtimeAffinityKey(route.target, settings, "completion"),
      run: async (ctx) => {
        const schedulerSignal = ctx?.signal;
        const signal = combineSignals(options.signal, schedulerSignal);
        if (signal?.aborted) {
          throw createAbortError();
        }
        return this.pipeline.runUnifiedEdit({
          client,
          settings,
          target: route.target,
          snapshot,
          micro,
          isGhostText: options.isGhostText,
          profile: options.profile,
          documentContext: options.documentContext,
          signal,
          timeoutMs: options.timeoutMs,
        });
      },
    });

    return scheduled.promise;
  }

  /**
   * 执行单次全篇或渐进式文档宏观提炼。
   */
  public async distillDocument(
    settings: AiSettings,
    options: {
      readonly markdown: string;
      readonly title?: string;
      readonly filePath?: string;
      readonly trigger?: "manual" | "automatic";
      readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
      readonly onProgress?: (context: AiDocumentContext) => void;
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
      readonly fetchImpl?: typeof fetch;
    },
  ): Promise<AiDocumentContext> {
    const route = this.resolveRoute(settings, {
      task: "distill",
      trigger: options.trigger ?? "manual",
      localModelCatalog: options.localModelCatalog,
    });
    if (!route.ok) {
      throw new Error(route.message);
    }

    const client = this.resolveClient(settings, {
      fetchImpl: options.fetchImpl,
      target: route.target,
    });
    return distillDocumentProgressive({
      client,
      markdown: options.markdown,
      title: options.title,
      filePath: options.filePath,
      onProgress: options.onProgress,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
  }

  /**
   * 调度带内容哈希去重与旧任务抢占取消的后台文档提炼（固定 automatic 触发）。
   */
  public scheduleDistillation(
    filePath: string,
    markdown: string,
    options: {
      readonly settings: AiSettings;
      readonly title?: string;
      readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
      readonly onUpdate?: (context: AiDocumentContext) => void;
      readonly timeoutMs?: number;
      readonly fetchImpl?: typeof fetch;
    },
  ): Promise<AiDocumentContext> {
    const route = this.resolveRoute(options.settings, {
      task: "distill",
      trigger: "automatic",
      localModelCatalog: options.localModelCatalog,
    });
    if (!route.ok) {
      // 路由阻断时回退确定性提取，绝不偷偷切换执行端发起模型请求。
      return Promise.resolve(this.documentContext.getOrExtract(filePath, markdown, options.title));
    }

    const client = this.resolveClient(options.settings, {
      fetchImpl: options.fetchImpl,
      target: route.target,
    });
    const scheduled = this.scheduler.schedule({
      scope: {
        documentId: filePath || "untitled",
        task: "distill",
      },
      priority: "background",
      affinityKey: runtimeAffinityKey(route.target, options.settings, "distill"),
      run: async ({ signal: schedulerSignal }) => {
        return this.documentContext.scheduleDistillation(filePath, markdown, {
          client,
          title: options.title,
          onUpdate: options.onUpdate,
          timeoutMs: options.timeoutMs,
          signal: schedulerSignal,
        });
      },
    });

    return scheduled.promise;
  }

  /**
   * 测试当前云端协议端点或本地模型的真实连通性（用于设置弹窗「测试连接」按钮）。
   */
  public async testConnection(
    settings: AiSettings,
    options: {
      readonly targetOverride?: AiRouteTarget;
      readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
      readonly fetchImpl?: typeof fetch;
    } = {},
  ): Promise<AiConnectionTestResult> {
    const route = this.resolveRoute(settings, {
      task: "distill",
      trigger: "probe",
      targetOverride: options.targetOverride,
      localModelCatalog: options.localModelCatalog,
    });
    if (!route.ok) {
      return {
        ok: false,
        message: route.message,
      };
    }

    const startTime = Date.now();
    try {
      const client = this.resolveClient(settings, {
        fetchImpl: options.fetchImpl,
        target: route.target,
      });
      const response = await client.generate({
        instruction: "Reply with OK only.",
        prompt: "ping",
        maxTokens: 16,
        temperature: 0,
        task: "distill",
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? 12_000,
      });

      const latencyMs = response.latencyMs ?? Date.now() - startTime;
      return {
        ok: true,
        message: `连接成功 (${latencyMs} ms)`,
        latencyMs,
      };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "连接失败，请检查 Base URL、模型名称与 API Key。";
      return {
        ok: false,
        message,
        latencyMs: Date.now() - startTime,
      };
    }
  }

  private resolveRoute(
    settings: AiSettings,
    request: Omit<AiTaskRouteRequest, "allowLocal">,
  ): AiTaskRouteResult {
    return resolveTaskRoute(settings, { ...request, allowLocal: this.allowLocal });
  }
}

/**
 * 安全合并多个 AbortSignal（只要任意一个触发 abort，组合 Signal 即触发 abort）。
 */
function combineSignals(s1?: AbortSignal, s2?: AbortSignal): AbortSignal | undefined {
  if (!s1) return s2;
  if (!s2) return s1;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([s1, s2]);
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  s1.addEventListener("abort", onAbort, { once: true });
  s2.addEventListener("abort", onAbort, { once: true });
  if (s1.aborted || s2.aborted) {
    controller.abort();
  }
  return controller.signal;
}

/**
 * 提取光标所在当前段落的待检文本，杜绝跨段落越界到全篇开头。
 */
function getParagraphBoundedTargetText(before: string, after: string): string {
  const lastDoubleNewline = Math.max(before.lastIndexOf("\n\n"), before.lastIndexOf("\r\n\r\n"));
  const paragraphStart = lastDoubleNewline === -1 ? 0 : lastDoubleNewline + 2;
  const paragraphBefore = before.slice(paragraphStart);
  const boundedBefore =
    paragraphBefore.length <= 400 ? paragraphBefore : paragraphBefore.slice(-400);

  const nextDoubleNewline = after.indexOf("\n\n");
  const paragraphAfter = nextDoubleNewline === -1 ? after : after.slice(0, nextDoubleNewline);
  const boundedAfter = paragraphAfter.length <= 200 ? paragraphAfter : paragraphAfter.slice(0, 200);

  return `${boundedBefore}${boundedAfter}`.trim();
}

/**
 * 计算请求的 runtime 亲和键：本地请求按“模型 + LoRA 任务”隔离，
 * 云端请求不触碰本地 runtime 状态，返回 null 以允许与本地任务并行。
 */
function runtimeAffinityKey(
  target: AiRouteTarget,
  settings: AiSettings,
  lora: string,
): string | null {
  return target === "local" ? createLocalAffinityKey(settings.localModel.modelId, lora) : null;
}
