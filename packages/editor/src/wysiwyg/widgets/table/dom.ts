/** DOM construction and action-menu presentation for table widgets. */
import { parser } from "@lezer/markdown";
import type { MarkdownTableCellAlignment } from "@md-editor/plugin-sdk/syntax";
import { M1_MARKDOWN_EXTENSIONS } from "../../../markdown/extensions.ts";
import type { TableRowKind } from "../../editing/table-editing.ts";
import type { TableGridValue } from "./table-widget.ts";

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
  setCellEditorText(editor, text);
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
 * GFM 表格单元格内唯一合法的换行表示：内联 `<br>`（表格不支持 `\n`）。
 *
 * 识别按 Markdown 语义（仓库同一个 Lezer 解析器 + M1 扩展），不是手写正则：
 * `[link](<br>)` 是 Link/URL、`` `a<br>b` `` 是 InlineCode、`a\<br>b` 是被转义的文本，
 * 这些都不是换行；只有 inline HTMLTag 且 tag 拼写严格为 `<br>` / `<br/>` / `<br />`
 * （大小写不敏感）才是真实换行。
 *
 * 解析时给单元格正文加一个无语义前缀 `x `，让正文走 inline 解析；HTMLTag 的偏移减去
 * 前缀长度即映射回 cell 原始位置。
 */
export const CELL_LINE_BREAK_ATTRIBUTE = "data-md-cell-line-break";
/** 真实换行在源码里的原始拼写（`<br />` / `<BR>` …），保证只改相邻文字时不改写字节。 */
export const CELL_LINE_BREAK_SOURCE_ATTRIBUTE = "data-md-cell-line-break-source";
export const CELL_CARET_ANCHOR_CLASS = "cm-md-table-widget__cell-caret-anchor";
/** 本模块自己插入的占位元素（不是用户字符）：序列化时只剔除这个元素，不剥任何用户字符。 */
export const CELL_CARET_PLACEHOLDER_ATTRIBUTE = "data-md-cell-caret-placeholder";

type CellSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "break"; readonly source: string };

const CELL_INLINE_PREFIX = "x ";
const CELL_BREAK_TAG = /^<br\s*\/?>$/iu;
const cellSourceParser = parser.configure(M1_MARKDOWN_EXTENSIONS);

/** 把单元格源码切成「字面文本 / 内联换行」片段（真换行按解析出的 HTMLTag 判定）。 */
export function splitCellSource(text: string): readonly CellSegment[] {
  const breaks: { readonly from: number; readonly to: number; readonly source: string }[] = [];
  const tree = cellSourceParser.parse(CELL_INLINE_PREFIX + text);
  tree.iterate({
    enter(node) {
      if (node.name !== "HTMLTag") {
        return;
      }
      const from = node.from - CELL_INLINE_PREFIX.length;
      const to = node.to - CELL_INLINE_PREFIX.length;
      if (from < 0 || to > text.length) {
        return;
      }
      const source = text.slice(from, to);
      if (CELL_BREAK_TAG.test(source)) {
        breaks.push({ from, to, source });
      }
    },
  });
  if (breaks.length === 0) {
    return [{ kind: "text", value: text }];
  }
  const segments: CellSegment[] = [];
  let cursor = 0;
  for (const lineBreak of breaks) {
    if (lineBreak.from < cursor) {
      continue;
    }
    if (lineBreak.from > cursor) {
      segments.push({ kind: "text", value: text.slice(cursor, lineBreak.from) });
    }
    segments.push({ kind: "break", source: lineBreak.source });
    cursor = lineBreak.to;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", value: text.slice(cursor) });
  }
  return segments;
}

/** 单元格编辑区当前显示的源码文本（`setCellEditorText` 写入的原文），用于零变更判定。 */
const cellEditorSourceByDom = new WeakMap<HTMLElement, string>();

/** 读取单元格编辑区最近一次写入的源码文本（无记录时为 null）。 */
export function getCellEditorSource(editor: HTMLElement): string | null {
  return cellEditorSourceByDom.get(editor) ?? null;
}

/** 把单元格源码文本写入可编辑区：真实 `<br>` 渲染为换行，代码/转义里的同名文本保持字面。 */
export function setCellEditorText(editor: HTMLElement, text: string): void {
  cellEditorSourceByDom.set(editor, text);
  if (!text.includes("<")) {
    editor.textContent = text;
    return;
  }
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

function createCellLineBreakElement(document: Document, source: string): HTMLBRElement {
  const br = document.createElement("br");
  br.setAttribute(CELL_LINE_BREAK_ATTRIBUTE, "true");
  br.setAttribute(CELL_LINE_BREAK_SOURCE_ATTRIBUTE, source);
  return br;
}

/** 在单元格编辑区当前光标处插入一个换行（以 `<br>` 表示），并保持光标在其后。 */
export function insertCellLineBreak(editor: HTMLElement): void {
  const document = editor.ownerDocument;
  const selection = document.getSelection();
  const br = createCellLineBreakElement(document, "<br>");
  // 光标锚点：一个**非可编辑占位元素** + 其后一个空文本节点作为真正的落点。
  // 占位只用于给浏览器一个稳定的第二行位置；它不是用户字符，序列化时按元素整体剔除，
  // 因此用户在锚点内输入的任何字符（包括用户自己的零宽空格）都原样保留。
  const anchor = document.createElement("span");
  anchor.className = CELL_CARET_ANCHOR_CLASS;
  const placeholder = document.createElement("span");
  placeholder.setAttribute(CELL_CARET_PLACEHOLDER_ATTRIBUTE, "true");
  placeholder.contentEditable = "false";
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

/** 在单元格编辑区光标处插入纯文本（粘贴统一走 text/plain，换行已压成空格）。 */
export function insertCellPlainText(editor: HTMLElement, text: string): void {
  const document = editor.ownerDocument;
  const selection = document.getSelection();
  const node = document.createTextNode(text);
  if (!selection || selection.rangeCount === 0 || !editor.contains(selection.anchorNode)) {
    editor.append(node);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  range.insertNode(node);
  const tail = document.createTextNode("");
  node.after(tail);
  range.setStart(tail, 0);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * 单元格粘贴处理器：只取 `text/plain`，换行压成空格。
 *
 * 富文本粘贴会把 HTML 里的 `<br>` / 块级元素直接塞进编辑区（WKWebView 回退路径尤其如此），
 * 与「表格源码始终一条物理行」冲突；这里统一拦截成纯文本。
 */
export function createCellPasteHandler(): EventListener {
  return (event) => {
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    const cell = target?.closest?.(".cm-md-table-widget__cell");
    if (!cell) {
      return;
    }
    const clipboard = (event as ClipboardEvent).clipboardData;
    if (!clipboard) {
      return;
    }
    const plain = clipboard.getData("text/plain");
    event.preventDefault();
    event.stopPropagation();
    if (!plain) {
      return;
    }
    const cellElement = cell as HTMLElement;
    const editor =
      cellElement.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cellElement;
    insertCellPlainText(editor, plain.replace(/\r?\n/gu, " "));
  };
}
