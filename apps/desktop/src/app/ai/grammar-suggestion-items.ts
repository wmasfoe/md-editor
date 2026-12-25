/**
 * @file grammar-suggestion-items.ts
 * @description
 * Convert grammar/style edit results into generic editor suggestion items.
 *
 * The desktop host owns both the opaque item ids and the mapping from model
 * diff categories to localized display badges.
 */
import type { AiWritingSuggestion } from "@md-editor/ai";
import type { SuggestionItem } from "@md-editor/editor";

export interface GrammarSuggestionTarget {
  /** 被检查文本在文档中的起点 */
  readonly from: number;
  readonly to: number;
  /** 被检查的文本 */
  readonly text: string;
  /** 当前完整文档，用于丢弃已与建议一致的修改 */
  readonly markdown: string;
}

export interface GrammarSuggestionOptions {
  readonly badges?: {
    readonly fix?: string;
    readonly style?: string;
  };
  readonly createId?: (index: number) => string;
}

export function toGrammarSuggestionItems(
  suggestion: AiWritingSuggestion,
  target: GrammarSuggestionTarget,
  options: GrammarSuggestionOptions = {},
): SuggestionItem[] {
  const edit = suggestion.edit;
  if (!suggestion.hasEdit || !edit) return [];

  const diffs = edit.diffs?.length
    ? edit.diffs
    : [
        {
          utf16From: edit.utf16From,
          utf16To: edit.utf16To,
          original: edit.original,
          replacement: edit.replacement,
          kind: undefined,
        },
      ];

  const items: SuggestionItem[] = [];
  let index = 0;
  for (const diff of diffs) {
    let from: number;
    let to: number;
    if (typeof diff.utf16From === "number" && typeof diff.utf16To === "number") {
      from = target.from + diff.utf16From;
      to = target.from + diff.utf16To;
    } else if (diff.original && target.text.includes(diff.original)) {
      // 没有精确偏移时按原文定位（兼容部分云端模型返回的 JSON 结果）。
      from = target.from + target.text.indexOf(diff.original);
      to = from + diff.original.length;
    } else {
      from = target.from;
      to = target.to;
    }
    const current = target.markdown.slice(from, to);
    if (!diff.replacement || diff.original === diff.replacement || current === diff.replacement) {
      continue;
    }
    const kind = diff.kind;
    const badge = kind ? options.badges?.[kind] : undefined;
    items.push({
      id: options.createId?.(index) ?? `grammar-${target.from}-${from}-${to}-${index}`,
      from,
      to,
      text: diff.replacement,
      originalText: diff.original || current,
      explanation: edit.reason,
      ...(badge ? { badge } : {}),
    });
    index += 1;
  }
  return items.toSorted((a, b) => a.from - b.from);
}
