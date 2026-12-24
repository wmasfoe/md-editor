/**
 * 官网 AI 展区两阶段连贯流（修病句 → 灵犀续写）预设数据与坐标生成器
 */

import type { Locale } from "../lib/i18n/types";

export interface AiGrammarItem {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly originalText: string;
  readonly explanation: string;
}

export interface AiContinuationStep {
  readonly stepIndex: number;
  readonly text: string;
}

export interface AiShowcaseFlowData {
  readonly initialMarkdown: string;
  readonly grammarItems: readonly AiGrammarItem[];
  readonly continuationOnlyMarkdown: string;
  readonly continuationSteps: readonly AiContinuationStep[];
}

export type AiShowcaseStage = "grammar" | "continuation";

/**
 * Shift grammar items that follow an accepted edit so host-side retriggers
 * keep using coordinates that match the current document.
 */
export function remapGrammarItemsAfterEdit(
  items: readonly AiGrammarItem[],
  edit: { readonly from: number; readonly to: number; readonly text: string },
): readonly AiGrammarItem[] {
  const delta = edit.text.length - (edit.to - edit.from);
  if (delta === 0) return items;
  return items.map((item) =>
    item.from >= edit.to ? { ...item, from: item.from + delta, to: item.to + delta } : item,
  );
}

export interface GrammarDismissalOutcome {
  readonly grammarIndex: number;
  readonly enterContinuation: boolean;
}

/**
 * Map the editor's post-dismiss grammar queue back to showcase flow state.
 * Remaining items keep the host index aligned with the editor's active item;
 * an exhausted queue marks every grammar item consumed and hands off to phase 2.
 */
export function resolveGrammarDismissal(
  active: { readonly activeIndex?: number } | null | undefined,
  grammarTotal: number,
): GrammarDismissalOutcome {
  if (!active) {
    return { grammarIndex: grammarTotal, enterContinuation: true };
  }
  const activeIndex = active.activeIndex ?? 0;
  const upperBound = Math.max(0, grammarTotal - 1);
  return {
    grammarIndex: Math.min(Math.max(0, activeIndex), upperBound),
    enterContinuation: false,
  };
}

function buildGrammarItems(
  text: string,
  rawItems: readonly { originalText: string; replacement: string; explanation: string }[],
): AiGrammarItem[] {
  let searchCursor = 0;
  const items: AiGrammarItem[] = [];

  for (const raw of rawItems) {
    const from = text.indexOf(raw.originalText, searchCursor);
    if (from === -1) {
      throw new Error(`Sample text does not contain target: "${raw.originalText}"`);
    }
    const to = from + raw.originalText.length;
    items.push({
      id: `grammar-${items.length}`,
      from,
      to,
      text: raw.replacement,
      originalText: raw.originalText,
      explanation: raw.explanation,
    });
    searchCursor = to;
  }

  return items;
}

const ZH_GRAMMAR_TEXT =
  "在数字时代的浪潮中，我们常常遗忘了书写的本真. 纸张与墨水的触感，渐渐被机械的敲击声所代取，然而真正的思考，往往需要一份从容与沉静。";

const ZH_HANT_GRAMMAR_TEXT =
  "在數位時代的浪潮中，我們常常遺忘了書寫的本真. 紙張與墨水的觸感，漸漸被機械的敲擊聲所代取，然而真正的思考，往往需要一份從容與沉靜。";

const JA_GRAMMAR_TEXT =
  "デジタル時代の喧騒の中で、私たちは書くことの本質を忘れがちです. 紙とインクの感触は機械的な打鍵音に取って代わられたが、真の思考には静けさとゆとりが求められます。";

const EN_GRAMMAR_TEXT =
  "In an era of relentless distraction, true thinking demand a quiet sanctuary. Between thoughtful margins thoughts crystallize into lasting prose.";

export const SHOWCASE_AI_FLOW_DATA: Record<Locale, AiShowcaseFlowData> = {
  zh: {
    initialMarkdown: ZH_GRAMMAR_TEXT,
    grammarItems: buildGrammarItems(ZH_GRAMMAR_TEXT, [
      {
        originalText: ".",
        replacement: "。",
        explanation: "半角英文句号规范为中文全角句号",
      },
      {
        originalText: "所代取",
        replacement: "所取代",
        explanation: "纠正动宾语序倒装，使行文更地道",
      },
      {
        originalText: "，然而",
        replacement: "；然而",
        explanation: "转折长复句改用分号断句，语意更沉着",
      },
    ]),
    continuationOnlyMarkdown: "写作本是一场沉静的对话。",
    continuationSteps: [
      {
        stepIndex: 0,
        text: "在宣纸方寸之间，",
      },
      {
        stepIndex: 1,
        text: "任由思绪静静流淌，",
      },
      {
        stepIndex: 2,
        text: "重拾落笔成章的纯粹愉悦。",
      },
    ],
  },
  "zh-Hant": {
    initialMarkdown: ZH_HANT_GRAMMAR_TEXT,
    grammarItems: buildGrammarItems(ZH_HANT_GRAMMAR_TEXT, [
      {
        originalText: ".",
        replacement: "。",
        explanation: "半角英文句號規範為中文全角句號",
      },
      {
        originalText: "所代取",
        replacement: "所取代",
        explanation: "糾正動賓語序倒裝，使行文更道地",
      },
      {
        originalText: "，然而",
        replacement: "；然而",
        explanation: "轉折長複句改用分號斷句，語意更沉著",
      },
    ]),
    continuationOnlyMarkdown: "寫作本是一場沉靜的對話。",
    continuationSteps: [
      {
        stepIndex: 0,
        text: "在宣紙方寸之間，",
      },
      {
        stepIndex: 1,
        text: "任由思緒靜靜流淌，",
      },
      {
        stepIndex: 2,
        text: "重拾落筆成章的純粹愉悅。",
      },
    ],
  },
  ja: {
    initialMarkdown: JA_GRAMMAR_TEXT,
    grammarItems: buildGrammarItems(JA_GRAMMAR_TEXT, [
      {
        originalText: ".",
        replacement: "。",
        explanation: "半角ピリオドを全角句点に修正",
      },
      {
        originalText: "取って代わられたが",
        replacement: "取って代わられつつありますが",
        explanation: "文末の敬体（です・ます調）に合わせて統一",
      },
      {
        originalText: "が求められます",
        replacement: "こそが不可欠です",
        explanation: "文脈の強調と自然な筆致への推敲",
      },
    ]),
    continuationOnlyMarkdown: "書くことは、静かな自己との対話です。",
    continuationSteps: [
      {
        stepIndex: 0,
        text: "白紙の余白に、",
      },
      {
        stepIndex: 1,
        text: "思考が静かに紡がれ、",
      },
      {
        stepIndex: 2,
        text: "言葉が本来の輝きを取り戻します。",
      },
    ],
  },
  en: {
    initialMarkdown: EN_GRAMMAR_TEXT,
    grammarItems: buildGrammarItems(EN_GRAMMAR_TEXT, [
      {
        originalText: "demand",
        replacement: "demands",
        explanation: "Subject-verb agreement: singular subject requires 'demands'",
      },
      {
        originalText: "thoughts",
        replacement: ", thoughts",
        explanation: "Introductory prepositional phrase requires a trailing comma",
      },
      {
        originalText: "lasting prose.",
        replacement: "enduring prose.",
        explanation: "Refined lexical choice to match literary tone",
      },
    ]),
    continuationOnlyMarkdown: "Writing is a quiet conversation with oneself.",
    continuationSteps: [
      {
        stepIndex: 0,
        text: " With each stroke,",
      },
      {
        stepIndex: 1,
        text: " ideas find their quiet form,",
      },
      {
        stepIndex: 2,
        text: " anchored in enduring clarity.",
      },
    ],
  },
};
