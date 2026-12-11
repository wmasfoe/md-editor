import { WidgetType, type EditorView } from "@codemirror/view";
import type { WysiwygDiagnostics } from "../../diagnostics.ts";
import type { MarkdownCodeBlockKind } from "@md-editor/plugin-sdk/syntax";
import {
  CODE_BLOCK_LANGUAGE_CHOICES,
  type CodeBlockLabels,
  copyCodeBlockBodyById,
  selectCodeBlockBodyById,
  setCodeBlockLanguageById,
} from "../editing/code-block-commands.ts";

export interface CodeBlockToolbarWidgetValue {
  readonly recordId: string;
  readonly blockKind: MarkdownCodeBlockKind;
  readonly languageLabel: string;
  readonly active: boolean;
  readonly diagnostics: WysiwygDiagnostics | null;
  /** 卡片右移列数：大于 0 时工具栏随代码行一起右移到容器内容列。 */
  readonly insetColumns: number;
  /** 工具条文案（宿主语言由 translator facet 决定，缺省英文）。 */
  readonly labels: CodeBlockLabels;
}

/** 状态文本（「复制中 / 已复制 / 复制失败」）自动清除延迟：给足读屏与视觉确认时间。 */
const STATUS_CLEAR_DELAY_MS = 1500;

/** 每个工具条自己的状态清除计时器（重复写入即重置，Widget 销毁时清理）。 */
const statusTimerByToolbar = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

const cleanupByDom = new WeakMap<HTMLElement, readonly (() => void)[]>();

function keepEditorSelection(event: Event): void {
  event.preventDefault();
}

export class CodeBlockToolbarWidget extends WidgetType {
  constructor(readonly value: CodeBlockToolbarWidgetValue) {
    super();
  }

  eq(other: CodeBlockToolbarWidget): boolean {
    return (
      this.value.recordId === other.value.recordId &&
      this.value.blockKind === other.value.blockKind &&
      this.value.languageLabel === other.value.languageLabel &&
      this.value.active === other.value.active &&
      this.value.insetColumns === other.value.insetColumns &&
      // 文案随宿主语言变化，必须参与相等性判断，否则切换语言后工具条不刷新。
      labelsEqual(this.value.labels, other.value.labels)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const row = view.dom.ownerDocument.createElement("div");
    row.className = "cm-md-code-toolbar-row";
    const toolbar = view.dom.ownerDocument.createElement("div");
    toolbar.className = "cm-md-code-toolbar";
    const selectButton = view.dom.ownerDocument.createElement("button");
    const copyButton = view.dom.ownerDocument.createElement("button");
    const cleanups: Array<() => void> = [];
    const currentRecordId = () => toolbar.dataset.recordId ?? this.value.recordId;
    const labels = this.value.labels;

    if (this.value.blockKind === "fenced") {
      const language = view.dom.ownerDocument.createElement("select");
      language.className = "cm-md-code-toolbar__language";
      language.setAttribute("aria-label", labels.languageAria);
      for (const choice of languageChoices(this.value.languageLabel)) {
        const option = view.dom.ownerDocument.createElement("option");
        option.value = choice.token;
        option.textContent = choice.label;
        language.append(option);
      }
      const onLanguageChange = () => {
        setCodeBlockLanguageById(view, currentRecordId(), language.value);
      };
      language.addEventListener("change", onLanguageChange);
      cleanups.push(() => language.removeEventListener("change", onLanguageChange));
      toolbar.append(language);
    }

    selectButton.type = "button";
    selectButton.className = "cm-md-code-toolbar__select";
    selectButton.textContent = labels.select;
    selectButton.setAttribute("aria-label", labels.selectAria);

    copyButton.type = "button";
    copyButton.className = "cm-md-code-toolbar__copy";
    copyButton.textContent = labels.copy;
    copyButton.setAttribute("aria-label", labels.copyAria);

    const status = view.dom.ownerDocument.createElement("span");
    status.className = "cm-md-code-toolbar__status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const onSelectBody = () => {
      selectCodeBlockBodyById(view, currentRecordId());
    };
    const onCopyBody = () => {
      copyButton.disabled = true;
      setToolbarStatus(toolbar, labels.copying);
      void copyCodeBlockBodyById(view, currentRecordId())
        .then((ok) => {
          if (!toolbar.isConnected) return;
          setToolbarStatus(toolbar, ok ? labels.copied : labels.copyFailed);
        })
        .finally(() => {
          if (!toolbar.isConnected) return;
          copyButton.disabled = false;
        });
    };
    const onKeyDown = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== "Escape") return;
      event.preventDefault();
      view.focus();
    };

    copyButton.addEventListener("pointerdown", keepEditorSelection);
    selectButton.addEventListener("click", onSelectBody);
    copyButton.addEventListener("click", onCopyBody);
    toolbar.addEventListener("keydown", onKeyDown);
    cleanups.push(
      () => copyButton.removeEventListener("pointerdown", keepEditorSelection),
      () => selectButton.removeEventListener("click", onSelectBody),
      () => copyButton.removeEventListener("click", onCopyBody),
      () => toolbar.removeEventListener("keydown", onKeyDown),
    );
    cleanupByDom.set(row, cleanups);
    toolbar.append(selectButton, copyButton, status);
    row.append(toolbar);
    updateCodeBlockToolbarDom(row, this.value);
    this.value.diagnostics?.recordWidgetLifecycle("code-block", "create");
    return row;
  }

  updateDOM(dom: HTMLElement): boolean {
    updateCodeBlockToolbarDom(dom, this.value);
    this.value.diagnostics?.recordWidgetLifecycle("code-block", "update");
    return true;
  }

  destroy(dom: HTMLElement): void {
    // 先清状态计时器：销毁后仍在跑的定时器会拿到已脱离文档的节点。
    clearToolbarStatusTimer(resolveToolbarElement(dom));
    const cleanups = cleanupByDom.get(dom);
    if (cleanups) {
      for (const cleanup of cleanups) {
        cleanup();
      }
      cleanupByDom.delete(dom);
    }
    this.value.diagnostics?.recordWidgetLifecycle("code-block", "destroy");
  }
}

function updateCodeBlockToolbarDom(dom: HTMLElement, value: CodeBlockToolbarWidgetValue): void {
  // dom 既可能是承载缩进的行容器（widget 根），也可能是工具栏本身。
  const toolbar = resolveToolbarElement(dom);
  if (toolbar !== dom) {
    dom.className = "cm-md-code-toolbar-row";
    dom.style.setProperty("--md-code-inset", String(value.insetColumns));
  }
  const language = toolbar.querySelector<HTMLSelectElement>(".cm-md-code-toolbar__language");
  toolbar.className = "cm-md-code-toolbar";
  toolbar.classList.toggle("cm-md-code-toolbar--active", value.active);
  toolbar.dataset.recordId = value.recordId;
  toolbar.dataset.codeBlockKind = value.blockKind;
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", value.labels.toolbarAria);
  const languageValue = language ? languageValueForLabel(value.languageLabel) : null;
  if (language && languageValue !== null) {
    language.value = languageValue;
  }
  syncToolbarLabels(toolbar, value.labels);
}

/**
 * 把可变文案（按钮文本 / aria-label / 语言下拉 aria-label）同步到既有 DOM。
 *
 * Widget 更新走 `updateDOM`（不重建节点），文案必须在这里重写；否则切换宿主语言后
 * 只有 `eq()` 变化引发重建时才刷新，增量更新会残留旧语言。
 */
function syncToolbarLabels(toolbar: HTMLElement, labels: CodeBlockLabels): void {
  const language = toolbar.querySelector<HTMLSelectElement>(".cm-md-code-toolbar__language");
  language?.setAttribute("aria-label", labels.languageAria);
  const select = toolbar.querySelector<HTMLButtonElement>(".cm-md-code-toolbar__select");
  const copy = toolbar.querySelector<HTMLButtonElement>(".cm-md-code-toolbar__copy");
  if (select) {
    select.textContent = labels.select;
    select.setAttribute("aria-label", labels.selectAria);
  }
  if (copy) {
    copy.textContent = labels.copy;
    copy.setAttribute("aria-label", labels.copyAria);
  }
}

function resolveToolbarElement(dom: HTMLElement): HTMLElement {
  if (dom.classList.contains("cm-md-code-toolbar")) {
    return dom;
  }
  return dom.querySelector<HTMLElement>(".cm-md-code-toolbar") ?? dom;
}

function languageChoices(
  currentLabel: string,
): readonly { readonly label: string; readonly token: string }[] {
  const choices = [...CODE_BLOCK_LANGUAGE_CHOICES];
  if (
    currentLabel &&
    currentLabel !== "Plain" &&
    !choices.some((choice) => choice.label === currentLabel || choice.token === currentLabel)
  ) {
    choices.push({ label: `Custom: ${currentLabel}`, token: currentLabel });
  }
  return choices;
}

function languageValueForLabel(label: string): string {
  if (!label || label === "Plain") {
    return "";
  }
  return (
    CODE_BLOCK_LANGUAGE_CHOICES.find((choice) => choice.label === label || choice.token === label)
      ?.token ?? label
  );
}

/**
 * 写入状态文本并安排自动清除。
 *
 * 只读体检 #4：原实现写入后没有任何清除逻辑，「已复制」会永久停留在工具条上，
 * 并且因为它是 `role="status"` 的 live region，读屏的常驻文本也一直不消失。
 * 每次写入都重置计时器（连点复制不会出现"提前消失"或"永不清除"两种极端）。
 */
function setToolbarStatus(toolbar: HTMLElement, text: string): void {
  clearToolbarStatusTimer(toolbar);
  const status = toolbar.querySelector<HTMLElement>(".cm-md-code-toolbar__status");
  if (!status) return;
  status.textContent = text;
  if (!text) return;
  statusTimerByToolbar.set(
    toolbar,
    setTimeout(() => {
      statusTimerByToolbar.delete(toolbar);
      if (!status.isConnected) return;
      // 清空 live region 文本：保留节点，读屏不再残留上一轮状态。
      status.textContent = "";
    }, STATUS_CLEAR_DELAY_MS),
  );
}

function clearToolbarStatusTimer(toolbar: HTMLElement): void {
  const timer = statusTimerByToolbar.get(toolbar);
  if (timer === undefined) return;
  clearTimeout(timer);
  statusTimerByToolbar.delete(toolbar);
}

/** 文案集合逐字段比较（Widget.eq 需要）。 */
function labelsEqual(a: CodeBlockLabels, b: CodeBlockLabels): boolean {
  return CODE_BLOCK_LABEL_FIELDS.every((field) => a[field] === b[field]);
}

const CODE_BLOCK_LABEL_FIELDS = [
  "toolbarAria",
  "languageAria",
  "select",
  "selectAria",
  "copy",
  "copyAria",
  "copying",
  "copied",
  "copyFailed",
] as const satisfies readonly (keyof CodeBlockLabels)[];
