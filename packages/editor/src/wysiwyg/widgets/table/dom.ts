/** DOM construction and action-menu presentation for table widgets. */
import type { MarkdownTableCellAlignment } from "@md-editor/plugin-sdk/syntax";
import type { TableRowKind } from "../../editing/table-editing.ts";
import type { TableGridValue } from "./table-widget.ts";
import {
  buildFormattedCellNodes,
  createCellLineBreakElement,
  splitCellSource,
} from "./inline-content.ts";

export function cssEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

export function createEditableCell(
  document: Document,
  tag: "th" | "td",
  text: string,
  rowKind: TableRowKind,
  rowIndex: number,
  colIndex: number,
  value: TableGridValue,
): HTMLElement {
  const cell = document.createElement(tag);
  cell.className = "cm-md-table-widget__cell";
  cell.dataset.rowKind = rowKind;
  cell.dataset.rowIndex = String(rowIndex);
  cell.dataset.colIndex = String(colIndex);
  if (tag === "th") {
    cell.scope = "col";
  }
  const alignment = value.alignments[colIndex] ?? "none";
  if (alignment !== "none") {
    cell.style.textAlign = alignment;
  }

  const editor = document.createElement("div");
  editor.className = "cm-md-table-widget__cell-editor";
  editor.contentEditable = "plaintext-only";
  // 兼容不支持 plaintext-only 的 WebView。
  if (editor.contentEditable !== "plaintext-only") {
    editor.contentEditable = "true";
  }
  editor.spellcheck = false;
  // S2 根因修复：文档内容**不得参与浏览器的 Tab 焦点链**。
  // 此前单元格编辑器漏设 tabindex（并非唯一 —— 代码块工具栏/图片 widget 亦然，
  // 同批一并修复，并由「文档内可聚焦元素枚举」护栏测试长期看守），于是 CM6 腿 fallthrough、
  // Tab 交还浏览器时，默认 Tab 导航把焦点移进单元格（视觉上“光标跳进表格”）。
  // 其余文档内 widget（折叠按钮 / HTML / MDX / 分割线 / default-atom / 表格 wrapper / 图片）
  // 均已是 tabindex="-1"；此处补上以保持一致。程序化 `focus()` 不受影响。
  editor.tabIndex = -1;
  // 非激活态直接显示行内格式（不是点进去才看得见内容）。
  setCellEditorFormattedText(editor, text);
  cell.append(editor);

  // A dedicated gutter keeps column resizing separate from text editing and
  // the existing column actions menu. The grip only changes rendered widths;
  // Markdown has no column-width syntax to write back to the source.
  if (tag === "th") {
    const resizeGrip = document.createElement("span");
    resizeGrip.className = "cm-md-table-widget__resize-grip";
    resizeGrip.dataset.colIndex = String(colIndex);
    resizeGrip.setAttribute("role", "separator");
    resizeGrip.setAttribute("aria-orientation", "vertical");
    resizeGrip.setAttribute("aria-label", `Resize column ${colIndex + 1}`);
    resizeGrip.contentEditable = "false";
    cell.append(resizeGrip);
  }

  return cell;
}

/**
 * 行块手柄：贴在本行第一列左侧（表格外），点击弹出该行操作菜单。
 * 菜单项：插入上方行（afterBodyIndex = rowIndex - 1）、插入下方行（rowIndex）、删除本行。
 */
export function createRowHandle(document: Document, rowIndex: number): HTMLElement {
  const handle = document.createElement("span");
  handle.className = "cm-md-table-widget__handle cm-md-table-widget__handle--row";
  handle.setAttribute("aria-hidden", "true");
  // 手柄是单元格的子节点，必须声明为非编辑区域：
  // 否则 End/光标会越过手柄，键入内容会落在手柄之后并混入提交文本。
  handle.contentEditable = "false";
  handle.append(createHandleButton(document, "row", String(rowIndex)));
  return handle;
}

/**
 * 列块手柄：贴在第 colIndex 列表头右缘，点击弹出该列操作菜单。
 * 菜单项：插入左侧列（colIndex）、插入右侧列（colIndex + 1）、删除本列
 * （列数 > 1 时可用，含最右列——下限由 deleteTableColumn 校验）。
 */
export function createColumnHandle(document: Document, colIndex: number): HTMLElement {
  const handle = document.createElement("span");
  handle.className = "cm-md-table-widget__handle cm-md-table-widget__handle--col";
  handle.setAttribute("aria-hidden", "true");
  handle.contentEditable = "false";
  handle.append(createHandleButton(document, "col", String(colIndex)));
  return handle;
}

export function createHandleButton(
  document: Document,
  toggle: "row" | "col",
  index: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  // 文档内控件不参与浏览器 Tab 焦点链（与单元格编辑器/其它 widget 一致）：
  // 否则 CM6 腿 fallthrough、Tab 交还浏览器时会落到手柄上（S2 同类缺陷）。
  button.tabIndex = -1;
  button.className = "cm-md-table-widget__btn cm-md-table-widget__btn--handle";
  button.dataset.tableToggle = toggle;
  button.setAttribute(
    "aria-label",
    toggle === "row" ? `Row ${Number(index) + 1} actions` : `Column ${Number(index) + 1} actions`,
  );
  button.title = toggle === "row" ? "行操作" : "列操作";
  // ⋮⋮ 竖排省略号：Notion 式块手柄。
  button.textContent = "⋮⋮";
  if (toggle === "row") {
    button.dataset.rowIndex = index;
  } else {
    button.dataset.colIndex = index;
  }
  return button;
}

/** 打开行/列操作菜单：按目标行/列填充菜单项并定位到对应手柄附近。 */
export function openTableMenu(
  wrapper: HTMLElement,
  menu: HTMLElement,
  documentClick: EventListener,
  toggle: "row" | "col",
  index: number,
  currentAlignment?: MarkdownTableCellAlignment,
): void {
  const document = wrapper.ownerDocument;
  menu.replaceChildren();
  if (toggle === "row") {
    menu.append(createMenuButton(document, "insert-row-above", "在上方插入行", "row", index));
    menu.append(createMenuButton(document, "insert-row-below", "在下方插入行", "row", index));
    menu.append(createMenuButton(document, "delete-row", "删除本行", "row", index, true));
  } else {
    menu.append(createMenuButton(document, "insert-col-left", "在左侧插入列", "col", index));
    menu.append(createMenuButton(document, "insert-col-right", "在右侧插入列", "col", index));
    menu.append(createMenuButton(document, "delete-col", "删除本列", "col", index, true));
    // 对齐分组：当前对齐项带勾选标记，点击经 delimiter 重写切换。
    const alignmentLabel = {
      none: "无对齐",
      left: "左对齐",
      center: "居中",
      right: "右对齐",
    } as const;
    for (const [alignment, label] of Object.entries(alignmentLabel) as [
      MarkdownTableCellAlignment,
      string,
    ][]) {
      const item = createMenuButton(document, `align-${alignment}`, label, "col", index);
      if (alignment === currentAlignment) {
        item.classList.toggle("cm-md-table-widget__menu-item--active", true);
        item.setAttribute("aria-checked", "true");
      }
      menu.append(item);
    }
  }
  // 定位：行菜单从该行第一列左缘向右展开；列菜单从该列表头右缘向右下展开。
  const anchor = wrapper.querySelector<HTMLElement>(
    toggle === "row"
      ? `[data-row-kind="body"][data-row-index="${index}"]`
      : `[data-row-kind="header"][data-col-index="${index}"]`,
  );
  if (anchor) {
    menu.style.left = `${anchor.offsetLeft + (toggle === "col" ? anchor.offsetWidth : -4)}px`;
    menu.style.top = `${anchor.offsetTop + 2}px`;
  }
  menu.hidden = false;
  // 点击表格外时关闭（capture 阶段先于 wrapper 内 bubble 的 actionClick 执行）。
  document.addEventListener("click", documentClick, true);
}

export function createMenuButton(
  document: Document,
  action: string,
  label: string,
  toggle: "row" | "col",
  index: number,
  danger = false,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  // 同上：菜单项也不进 Tab 链（菜单打开后由键盘逻辑自行管理焦点）
  button.tabIndex = -1;
  button.className = `cm-md-table-widget__btn cm-md-table-widget__menu-item${danger ? " cm-md-table-widget__menu-item--danger" : ""}`;
  button.dataset.tableAction = action;
  button.setAttribute("role", "menuitem");
  button.textContent = label;
  if (toggle === "row") {
    button.dataset.rowIndex = String(index);
  } else {
    button.dataset.colIndex = String(index);
  }
  return button;
}

export function closeTableMenu(
  wrapper: HTMLElement,
  menu: HTMLElement,
  documentClick: EventListener,
  document: Document,
): void {
  void wrapper;
  if (!menu.hidden) {
    menu.hidden = true;
    document.removeEventListener("click", documentClick, true);
  }
}

/**
 * GFM 表格单元格内唯一合法的换行表示：内联 `<br>`。
 *
 * 表格单元格在 Markdown 里只有**一条物理行**（`serializeTableRow` 会把 `\n` 压成空格），
 * 所以单元格内的多行展示必须落在这个内联 HTML 上，而不是源码换行。
 * 识别规则与格式化渲染统一在 `inline-content.ts`（同一个 Lezer 解析器 + M1 扩展）。
 */

/**
 * Shift+Enter 后的光标锚点：一个非可编辑占位元素 + 其后一个空文本节点作为真正的落点。
 * 占位只给浏览器一个稳定的第二行位置，**不是用户字符**，序列化时按元素整体剔除。
 */
export const CELL_CARET_ANCHOR_CLASS = "cm-md-table-widget__cell-caret-anchor";
/** 光标锚点里的占位标记：只识别本模块自己插入的占位，不剥任何用户字符。 */
export const CELL_CARET_PLACEHOLDER_ATTRIBUTE = "data-md-cell-caret-placeholder";

/** 单元格编辑区显示模式：`source` = 精确源码编辑态，`formatted` = 非激活格式显示态。 */
export type CellEditorDisplayMode = "source" | "formatted";

interface CellEditorContentState {
  /** 单元格源码原文（格式化显示态下仍完整保留，用于激活编辑 / 零变更判定）。 */
  readonly source: string;
  readonly mode: CellEditorDisplayMode;
}

const cellEditorContentByDom = new WeakMap<HTMLElement, CellEditorContentState>();

/** 读取单元格编辑区最近一次写入的源码文本（无记录时为 null）。 */
export function getCellEditorSource(editor: HTMLElement): string | null {
  return cellEditorContentByDom.get(editor)?.source ?? null;
}

/** 读取单元格编辑区当前显示模式（未初始化时为 null）。 */
export function getCellEditorDisplayMode(editor: HTMLElement): CellEditorDisplayMode | null {
  return cellEditorContentByDom.get(editor)?.mode ?? null;
}

/**
 * 把单元格源码文本写入可编辑区（**源码编辑态**）：真实 `<br>` 渲染为换行，
 * 代码/转义/链接里的同名文本保持字面。
 */
export function setCellEditorText(editor: HTMLElement, text: string): void {
  cellEditorContentByDom.set(editor, { source: text, mode: "source" });
  editor.dataset.cellDisplay = "source";
  const segments = splitCellSource(text);
  if (segments.every((segment) => segment.kind === "text")) {
    editor.textContent = text;
    return;
  }
  const document = editor.ownerDocument;
  editor.replaceChildren();
  for (const segment of segments) {
    if (segment.kind === "text") {
      if (segment.value.length > 0) {
        editor.append(document.createTextNode(segment.value));
      }
      continue;
    }
    editor.append(createCellLineBreakElement(document, segment.source));
  }
}

/**
 * 把单元格源码文本渲染为**非激活的格式显示态**：
 * 粗体 / 斜体 / 删除线 / 行内代码 / 普通链接与 `<br>` 以安全 DOM 呈现，源码另存于 WeakMap。
 */
export function setCellEditorFormattedText(editor: HTMLElement, text: string): void {
  const document = editor.ownerDocument;
  const nodes =
    typeof document?.createTextNode === "function" ? buildFormattedCellNodes(document, text) : null;
  // 无可渲染行内格式（纯文本/测试替身）：显示与源码逐字节一致，保持源码态，
  // 不重建 DOM（不扰动光标/选区/撤回链）。
  if (!nodes || !nodes.some((node) => node.nodeType === 1)) {
    cellEditorContentByDom.set(editor, { source: text, mode: "source" });
    editor.dataset.cellDisplay = "source";
    editor.textContent = text;
    return;
  }
  cellEditorContentByDom.set(editor, { source: text, mode: "formatted" });
  editor.dataset.cellDisplay = "formatted";
  editor.replaceChildren(...nodes);
}

/**
 * 进入编辑：把格式显示态切回精确源码（幂等）。返回是否发生了切换。
 * 必须在读取/放置光标与任何输入前调用，避免在格式 DOM 上编辑后丢字。
 */
export function activateCellEditor(editor: HTMLElement): boolean {
  const state = cellEditorContentByDom.get(editor);
  if (!state || state.mode === "source") {
    return false;
  }
  setCellEditorText(editor, state.source);
  return true;
}

/**
 * 在源码编辑态按**单元格源码偏移**显式放置折叠光标（指针落点映射用）。
 *
 * 源码态 DOM 由 `splitCellSource` 生成：文本节点 + 带源码拼写的 `<br>` 元素；
 * 这里按同一片段序列还原「源码偏移 → DOM 边界」，使 pointerdown 映射的落点不依赖
 * 浏览器在切换后布局上的二次命中（隐藏的 Markdown 定界符会让命中偏移漂移）。
 */
export function placeCellEditorCaretAtSourceOffset(editor: HTMLElement, offset: number): boolean {
  const source = getCellEditorSource(editor);
  const document = editor.ownerDocument;
  const selection = document.getSelection?.();
  if (source === null || !selection) {
    return false;
  }
  const clamped = Math.max(0, Math.min(offset, source.length));
  const range = document.createRange();
  let childIndex = 0;
  let sourcePos = 0;
  for (const segment of splitCellSource(source)) {
    const length = segment.kind === "text" ? segment.value.length : segment.source.length;
    if (clamped <= sourcePos + length) {
      const child = editor.childNodes[childIndex];
      if (segment.kind === "text" && child && child.nodeType === 3) {
        range.setStart(child, clamped - sourcePos);
      } else {
        // `<br>` 元素：偏移落在其源码拼写内时按前后边界处理，不能落进元素内部。
        range.setStart(editor, clamped > sourcePos ? childIndex + 1 : childIndex);
      }
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    }
    sourcePos += length;
    childIndex += segment.kind === "text" && segment.value.length === 0 ? 0 : 1;
  }
  range.setStart(editor, editor.childNodes.length);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/**
 * 在单元格编辑区当前光标处插入一个换行（以 `<br>` 表示），并把光标放到换行后的第二行。
 *
 * 最后一个 `insertNode` 之后必须重建范围：`Range.insertNode()` 会把原 range 收缩到插入点
 * 之前，直接 `setStart` 到新节点上才等价于「光标落在换行之后」。
 */
export function insertCellLineBreak(editor: HTMLElement): void {
  const document = editor.ownerDocument;
  const selection = document.getSelection();
  const br = createCellLineBreakElement(document, "<br>");
  const anchor = document.createElement("span");
  anchor.className = CELL_CARET_ANCHOR_CLASS;
  const placeholder = document.createElement("span");
  placeholder.setAttribute(CELL_CARET_PLACEHOLDER_ATTRIBUTE, "true");
  // 显式写属性（等同于 `contentEditable = "false"` 的属性形式）：占位不可编辑，
  // 浏览器不会把用户输入塞进占位里，序列化时再按其标记整体剔除。
  placeholder.setAttribute("contenteditable", "false");
  placeholder.append(document.createTextNode("\u200b"));
  const caretHome = document.createTextNode("");
  anchor.append(placeholder, caretHome);
  if (!selection || selection.rangeCount === 0 || !editor.contains(selection.anchorNode)) {
    editor.append(br, anchor);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  range.insertNode(br);
  br.after(anchor);
  range.setStart(caretHome, 0);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}
