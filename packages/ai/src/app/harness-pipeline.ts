/**
 * @file app/harness-pipeline.ts
 * @module @md-editor/ai
 * @description
 * AiWritingHarness 分层管线：把「上下文装配 → Prompt 构造 → 模型执行 → 护栏后处理」解耦，
 * 便于未来在不改动编排门面的前提下扩展云端 Harness 逻辑或新增任务类型。
 *
 * 所有端侧/云侧分支只由路由器承诺的 `target` 决定，绝不读取旧 `provider` 字符串。
 */

import type { ModelClient, ModelContext } from "../domain/model-client.ts";
import type { AiRouteTarget } from "../domain/routing.ts";
import type {
  AiContextSnapshot,
  AiDocumentContext,
  AiSettings,
  AiWritingSuggestion,
  UnifiedEditDecision,
  UnifiedEditItem,
  ValidatedDiffItem,
} from "../domain/types.ts";
import { applyStyleToGrammarDiffs } from "../style/grammar-style.ts";
import { gateStyleProfile } from "../style/gate.ts";
import type { MergedStyleProfile } from "../style/types.ts";
import {
  buildEditSuggestionFromDiffs,
  parseAiWritingSuggestion,
  parseTupleDiffOutput,
  parseUnifiedEditOutput,
  resolveTripleDefenseDiffs,
  sanitizeContinuationOutput,
} from "./harness-guardrails.ts";
import {
  buildCloudContinuationModelContext,
  buildCloudGecModelContext,
  buildCloudUnifiedEditModelContext,
  buildLocalContinuationModelContext,
  buildLocalGecModelContext,
  buildLocalUnifiedEditModelContext,
  type UnifiedMicroContextSlice,
} from "./harness-prompts.ts";

/** 上下文装配输入：只包含数据与已承诺的目标端，不承担路由决策 */
export interface HarnessContextAssemblyInput {
  readonly settings: AiSettings;
  readonly target: AiRouteTarget;
  readonly snapshot: AiContextSnapshot;
  readonly profile?: MergedStyleProfile;
  readonly documentContext?: AiDocumentContext;
}

/** 装配后的 Harness 上下文：已通过闸门的画像、文档上下文与目标端 */
export interface AssembledHarnessContext {
  readonly settings: AiSettings;
  readonly target: AiRouteTarget;
  readonly modelId: string;
  readonly snapshot: AiContextSnapshot;
  readonly profile?: MergedStyleProfile;
  readonly documentContext?: AiDocumentContext;
}

/**
 * 上下文装配层：统一处理画像闸门与文档上下文回退，供所有任务复用。
 */
export function assembleContextForTarget(
  input: HarnessContextAssemblyInput,
): AssembledHarnessContext {
  const profile = gateStyleProfile(
    input.settings,
    input.settings.styleLearning,
    input.profile,
    input.target,
  );
  return {
    settings: input.settings,
    target: input.target,
    modelId: input.settings.localModel.modelId,
    snapshot: input.snapshot,
    profile,
    documentContext: input.documentContext ?? input.snapshot.documentContext,
  };
}

export interface HarnessContinuationInput extends HarnessContextAssemblyInput {
  readonly client: ModelClient;
  readonly isGhostText?: boolean;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface HarnessGrammarFixInput extends HarnessContextAssemblyInput {
  readonly client: ModelClient;
  readonly targetText: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface HarnessUnifiedEditInput extends HarnessContextAssemblyInput {
  readonly client: ModelClient;
  readonly micro: UnifiedMicroContextSlice;
  readonly isGhostText?: boolean;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

/**
 * AiWritingHarness 统一管线：编排层只负责调度与生命周期，具体分层逻辑全部收口于此。
 */
export class AiWritingHarnessPipeline {
  /** 构造续写 Prompt（按目标端选择本地 FIM/ChatML 或云端协议中立上下文） */
  public buildContinuationContext(
    assembled: AssembledHarnessContext,
    input: Omit<HarnessContinuationInput, keyof HarnessContextAssemblyInput | "client">,
  ): ModelContext {
    const isGhostText = input.isGhostText !== false;
    if (assembled.target === "local") {
      return buildLocalContinuationModelContext(assembled.snapshot, assembled.modelId, {
        isGhostText,
        profile: assembled.profile,
        documentContext: assembled.documentContext,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
      });
    }
    return buildCloudContinuationModelContext(assembled.snapshot, {
      isGhostText,
      profile: assembled.profile,
      documentContext: assembled.documentContext,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
  }

  /** 构造语法纠错 Prompt（本地纯文本 + GBNF，云端带文档上下文与习惯容错说明） */
  public buildGrammarFixContext(
    assembled: AssembledHarnessContext,
    input: Omit<HarnessGrammarFixInput, keyof HarnessContextAssemblyInput | "client">,
  ): ModelContext {
    if (assembled.target === "local") {
      return buildLocalGecModelContext(input.targetText, {
        signal: input.signal,
        timeoutMs: input.timeoutMs,
      });
    }
    return buildCloudGecModelContext(input.targetText, {
      documentContext: assembled.documentContext,
      document: assembled.snapshot.document,
      profile: assembled.profile,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
  }

  /** 构造统一单次决策 Prompt（本地 Lite 分流 FIM/GEC，云端走 Action-First） */
  public buildUnifiedEditContext(
    assembled: AssembledHarnessContext,
    input: Omit<HarnessUnifiedEditInput, keyof HarnessContextAssemblyInput | "client">,
  ): ModelContext {
    if (assembled.target === "local") {
      return buildLocalUnifiedEditModelContext(assembled.snapshot, assembled.modelId, {
        isGhostText: input.isGhostText,
        profile: assembled.profile,
        documentContext: assembled.documentContext,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
        features: assembled.settings.features,
      });
    }
    return buildCloudUnifiedEditModelContext(assembled.snapshot, {
      isGhostText: input.isGhostText,
      profile: assembled.profile,
      documentContext: assembled.documentContext,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
  }

  /** 完整续写管线：装配上下文 → 构造 Prompt → 模型执行 → 护栏后处理 */
  public async runContinuation(input: HarnessContinuationInput): Promise<AiWritingSuggestion> {
    const { client, ...contextInput } = input;
    const assembled = assembleContextForTarget(contextInput);
    const modelContext = this.buildContinuationContext(assembled, {
      isGhostText: input.isGhostText,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    const response = await client.generate(modelContext);
    const isGhostText = input.isGhostText !== false;
    const continuation = sanitizeContinuationOutput(response.text, {
      before: input.snapshot.before,
      after: input.snapshot.after,
      isGhostText,
    });
    if (!continuation) {
      return { hasContinuation: false, hasEdit: false, edit: null };
    }
    return { hasContinuation: true, continuation, hasEdit: false, edit: null };
  }

  /** 完整语法纠错管线：装配上下文 → 构造 Prompt → 模型执行 → 四重锚点 + 风格护栏 */
  public async runGrammarFix(input: HarnessGrammarFixInput): Promise<AiWritingSuggestion> {
    const { client, targetText, ...contextInput } = input;
    const assembled = assembleContextForTarget(contextInput);
    const modelContext = this.buildGrammarFixContext(assembled, {
      targetText,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    const response = await client.generate(modelContext);

    const withStyle = (diffs: readonly ValidatedDiffItem[]) =>
      buildEditSuggestionFromDiffs(applyStyleToGrammarDiffs(targetText, diffs, assembled.profile));

    const tupleDiffs = parseTupleDiffOutput(response.text);
    if (tupleDiffs.length > 0) {
      const validated = resolveTripleDefenseDiffs(targetText, tupleDiffs);
      return withStyle(validated);
    }

    if (response.text.trim() === "[]") {
      return withStyle([]);
    }

    // 兼容部分云端模型偶发返回 JSON 对象格式 { edit: { original, replacement, reason } }
    if (assembled.target === "cloud") {
      const fallbackParsed = parseAiWritingSuggestion(response.text, targetText);
      if (fallbackParsed.hasEdit && fallbackParsed.edit) {
        return {
          hasContinuation: false,
          hasEdit: true,
          edit: fallbackParsed.edit,
        };
      }
    }

    return { hasContinuation: false, hasEdit: false, edit: null };
  }

  /** 完整统一编辑管线：装配上下文 → 构造 Prompt → 模型执行 → 动作解析与特性过滤 */
  public async runUnifiedEdit(input: HarnessUnifiedEditInput): Promise<UnifiedEditDecision> {
    const { client, micro, ...contextInput } = input;
    const assembled = assembleContextForTarget(contextInput);
    const modelContext = this.buildUnifiedEditContext(assembled, {
      micro,
      isGhostText: input.isGhostText,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    const response = await client.generate(modelContext);
    const decision = parseUnifiedEditOutput(response.text, {
      slice: micro.slice,
      cursorOffset: micro.cursorOffset,
    });

    // 依据当前开启的特性进行严格过滤，关闭的特性不应产出建议
    const filteredItems = decision.items.filter((item: UnifiedEditItem) => {
      if (item.action === "continuation") {
        return assembled.settings.features.continuation;
      }
      if (item.action === "edit") {
        return assembled.settings.features.editing;
      }
      return false;
    });

    if (filteredItems.length === 0) {
      return {
        action: "none",
        items: [],
        slicePrefixLength: micro.prefix.length,
        rawModelOutput: decision.rawModelOutput,
      };
    }

    const action: UnifiedEditDecision["action"] =
      filteredItems[0].action === "continuation" ? "continuation" : "edit";

    return {
      action,
      items: filteredItems,
      slicePrefixLength: micro.prefix.length,
      rawModelOutput: decision.rawModelOutput,
    };
  }
}
