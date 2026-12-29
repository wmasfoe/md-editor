/**
 * 站点功能展区的纯逻辑：AI 演示状态机与 MDX 源码拼装。
 * 组件只负责渲染和键盘接线，行为可被单元测试直接覆盖。
 */

import type { SiteFeaturesCopy, SiteFeaturesUiLocale } from "./copy";

export type AiRunMode = "local" | "cloud";
export type AiSuggestionKind = "polish" | "continue";
export type AiDemoStatus = "idle" | "suggesting" | "accepted" | "dismissed" | "clean";

export interface AiSuggestion {
  readonly kind: AiSuggestionKind;
  readonly nextText: string;
  readonly addition: string;
}

export interface AiDemoState {
  readonly text: string;
  readonly mode: AiRunMode;
  readonly suggestion: AiSuggestion | null;
  readonly status: AiDemoStatus;
}

export interface MdxRenderedCopy {
  readonly heading: string;
  readonly paragraph: string;
  readonly calloutTitle: string;
  readonly calloutBody: string;
}

export function createAiDemoState(copy: SiteFeaturesCopy): AiDemoState {
  return {
    text: copy.sections.ai.draft.initialText,
    mode: "local",
    suggestion: null,
    status: "idle",
  };
}

/** 把预设的润色替换逐条应用到当前文本；没有命中任何替换时返回 null。 */
export function applyPolishEdits(
  text: string,
  edits: readonly { readonly from: string; readonly to: string }[],
): string | null {
  let next = text;
  let changed = false;

  for (const edit of edits) {
    if (!edit.from || !next.includes(edit.from)) {
      continue;
    }
    next = next.replace(edit.from, edit.to);
    changed = true;
  }

  return changed ? next : null;
}

/** 续写拼接：中文直接接在句尾，英文在缺少空白时补一个空格。 */
export function appendContinuation(
  base: string,
  addition: string,
  locale: SiteFeaturesUiLocale,
): string {
  if (!addition) {
    return base;
  }
  if (!base) {
    return addition;
  }
  if (locale === "en" && !/\s$/.test(base)) {
    return `${base} ${addition}`;
  }
  return `${base}${addition}`;
}

export function requestAiSuggestion(
  state: AiDemoState,
  kind: AiSuggestionKind,
  copy: SiteFeaturesCopy,
): AiDemoState {
  const { draft } = copy.sections.ai;

  if (kind === "polish") {
    const polished = applyPolishEdits(state.text, draft.polishEdits);
    if (!polished || polished === state.text) {
      return { ...state, suggestion: null, status: "clean" };
    }
    return {
      ...state,
      suggestion: { kind, nextText: polished, addition: "" },
      status: "suggesting",
    };
  }

  const addition = draft.continuationText;
  return {
    ...state,
    suggestion: {
      kind,
      nextText: appendContinuation(state.text, addition, copy.locale),
      addition,
    },
    status: "suggesting",
  };
}

export function acceptAiSuggestion(state: AiDemoState): AiDemoState {
  if (!state.suggestion) {
    return state;
  }
  return {
    ...state,
    text: state.suggestion.nextText,
    suggestion: null,
    status: "accepted",
  };
}

export function dismissAiSuggestion(state: AiDemoState): AiDemoState {
  if (!state.suggestion) {
    return state;
  }
  return { ...state, suggestion: null, status: "dismissed" };
}

export function updateAiText(state: AiDemoState, text: string): AiDemoState {
  if (text === state.text) {
    return state;
  }
  return { ...state, text, suggestion: null, status: "idle" };
}

export function setAiMode(state: AiDemoState, mode: AiRunMode): AiDemoState {
  if (state.mode === mode) {
    return state;
  }
  return { ...state, mode };
}

export function resetAiDemo(copy: SiteFeaturesCopy): AiDemoState {
  return createAiDemoState(copy);
}

/** 由本地化的渲染内容拼出 MDX 源码，保证源码与效果始终对应同一份文案。 */
export function buildMdxSource(rendered: MdxRenderedCopy): string {
  return [
    `# ${rendered.heading}`,
    "",
    rendered.paragraph,
    "",
    `<Callout type="info" title="${rendered.calloutTitle}">`,
    `  ${rendered.calloutBody}`,
    "</Callout>",
  ].join("\n");
}
