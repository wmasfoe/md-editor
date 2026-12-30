/**
 * @file wysiwyg/view/suggestion-widgets.ts
 * @description
 * Inline suggestion DOM widgets: ghost text, diff addition and action badges.
 */
import { WidgetType, type EditorView } from "@codemirror/view";
import { resolveSuggestionLabels, type SuggestionLabels } from "./suggestion-model.ts";

const areLabelsEq = (a?: SuggestionLabels, b?: SuggestionLabels): boolean =>
  a === b ||
  (a?.accept === b?.accept &&
    a?.dismiss === b?.dismiss &&
    a?.tabKey === b?.tabKey &&
    a?.escKey === b?.escKey &&
    a?.viewportAbove === b?.viewportAbove &&
    a?.viewportBelow === b?.viewportBelow &&
    a?.viewportLocate === b?.viewportLocate);

/**
 * 归一化步骤标签：兼容旧调用传入的带括号写法（如 `" (1/2)"` → `"1/2"`）。
 * 展示层不再输出括号与中点，只保留纯分数文本。
 */
function normalizeSuggestionStep(step: string): string {
  const trimmed = step.trim();
  if (!trimmed) return "";
  const unwrapped = trimmed.replace(/^\((.*)\)$/, "$1").trim();
  return unwrapped;
}

/** 构建单个动作块：微键帽 `<kbd>` + 动作词标签。 */
function createSuggestionAction(
  doc: Document,
  kind: "primary" | "secondary",
  keyLabel: string,
  actionLabel: string,
): HTMLElement {
  const action = doc.createElement("span");
  action.className = `cm-md-ai-badge__action cm-md-ai-badge__action--${kind}`;

  const key = doc.createElement("kbd");
  key.className = "cm-md-ai-badge__key";
  key.textContent = keyLabel;

  const label = doc.createElement("span");
  label.className = "cm-md-ai-badge__label";
  label.textContent = actionLabel;

  action.append(key, label);
  return action;
}

/**
 * 方案 A 行内提示：无外框、无底色，由「元信息 + 细竖线 + 两枚微键帽动作」组成。
 * 结构完全由显式语义类承载，视觉样式在 `suggestionTheme` 中定义，
 * 内部不依赖外层文本样式，因此可免疫标题、斜体、加粗、删除线等上下文。
 */
export function createSuggestionBadge(
  doc: Document,
  labels: SuggestionLabels,
  step = "",
  badge?: string,
): HTMLElement {
  const resolved = resolveSuggestionLabels(labels);
  const element = doc.createElement("span");
  element.className = "cm-md-ai-badge";
  element.setAttribute("aria-hidden", "true");

  const badgeLabel = badge?.trim() ?? "";
  const normalizedStep = normalizeSuggestionStep(step);
  if (badgeLabel) {
    element.dataset.badge = badgeLabel;
  }

  // 纯续写或单条无类别 Diff 时没有元信息，只渲染两个动作；
  // 存在类别或步骤时才插入 meta + 分隔线，避免多余的空视觉块。
  if (badgeLabel || normalizedStep) {
    const meta = doc.createElement("span");
    meta.className = "cm-md-ai-badge__meta";
    if (badgeLabel) {
      const kind = doc.createElement("span");
      kind.className = "cm-md-ai-badge__kind";
      kind.textContent = badgeLabel;
      meta.append(kind);
    }
    if (normalizedStep) {
      const stepElement = doc.createElement("span");
      stepElement.className = "cm-md-ai-badge__step";
      stepElement.textContent = normalizedStep;
      meta.append(stepElement);
    }
    element.append(meta);

    const separator = doc.createElement("span");
    separator.className = "cm-md-ai-badge__sep";
    separator.setAttribute("aria-hidden", "true");
    element.append(separator);
  }

  element.append(
    createSuggestionAction(doc, "primary", resolved.tabKey, resolved.accept),
    createSuggestionAction(doc, "secondary", resolved.escKey, resolved.dismiss),
  );
  return element;
}

export class GhostTextWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly labels?: SuggestionLabels,
  ) {
    super();
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text && areLabelsEq(other.labels, this.labels);
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view?.dom?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc) return null as never;
    const span = doc.createElement("span");
    span.className = "cm-md-ai-ghost-text";
    span.setAttribute("aria-hidden", "true");

    // 外层只负责布局与入场动效；透明度挂在内容节点上，
    // 这样行内提示徽标不会被外层 opacity 二次淡化。
    const content = doc.createElement("span");
    content.className = "cm-md-ai-ghost-text__content";
    content.textContent = this.text;
    span.append(content, createSuggestionBadge(doc, this.labels ?? {}));
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export class DiffAdditionWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly options: {
      readonly isActive: boolean;
      readonly stepLabel?: string;
      readonly labels?: SuggestionLabels;
      readonly badge?: string;
    } = {
      isActive: true,
    },
  ) {
    super();
  }

  eq(other: DiffAdditionWidget): boolean {
    return (
      other.text === this.text &&
      other.options.isActive === this.options.isActive &&
      other.options.stepLabel === this.options.stepLabel &&
      other.options.badge === this.options.badge &&
      areLabelsEq(other.options.labels, this.options.labels)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view?.dom?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc) return null as never;

    if (!this.options.isActive) {
      const pending = doc.createElement("span");
      pending.className = "cm-md-ai-diff-added cm-md-ai-diff-pending";
      pending.setAttribute("aria-hidden", "true");
      pending.textContent = this.text;
      return pending;
    }

    // 激活态：透明分组包裹「替换文本」与「行内提示」两个平级兄弟，
    // 提示徽标彻底移出绿底块，绿底只覆盖真正会被写入的文本。
    const group = doc.createElement("span");
    group.className = "cm-md-ai-diff-group";
    group.setAttribute("aria-hidden", "true");

    const added = doc.createElement("span");
    added.className = "cm-md-ai-diff-added";
    added.textContent = this.text;

    group.append(
      added,
      createSuggestionBadge(
        doc,
        this.options.labels ?? {},
        this.options.stepLabel || "",
        this.options.badge,
      ),
    );
    return group;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
