// @vitest-environment jsdom
/**
 * @file table-cell-history.test.ts
 * @description 单元格统一撤销/重做历史（换行 + 文字同一时间顺序）回归。
 *
 * 覆盖：
 * - Shift+Enter 插行后键入文字：第一次撤销先撤文字，再撤换行（不能再出现“先删换行拼成甲乙”）；
 * - 重做按原顺序恢复；
 * - 连续换行、选区替换、删除换行（退格/删除）各有独立边界；
 * - 原有标签写法（`<BR />`、带属性）与真实零宽空格 U+200B 经撤销/重做后原样保留；
 * - 组合输入按一次上屏处理；
 * - 历史长度上限、按单元格隔离、reset 后失效。
 */
import { describe, expect, it } from "vitest";
import {
  applyCellHistoryEdit,
  handleCellBeforeInput,
  handleCellCompositionEnd,
  handleCellCompositionStart,
  handleCellInput,
  prepareCellHistory,
  redoCellHistory,
  resetCellHistory,
  undoCellHistory,
} from "../../src/wysiwyg/widgets/table/cell-history.ts";
import {
  readCellEditorContent,
  setCellEditorContent,
  writeCellVisualSelection,
} from "../../src/wysiwyg/widgets/table/cell-dom.ts";
import { insertCellLineBreak } from "../../src/wysiwyg/widgets/table/cell-line-break.ts";

function createEditor(initial: string): HTMLElement {
  const editor = document.createElement("div");
  editor.className = "cm-md-table-widget__cell-editor";
  editor.contentEditable = "plaintext-only";
  document.body.append(editor);
  setCellEditorContent(editor, initial);
  editor.focus();
  prepareCellHistory(editor);
  return editor;
}

function eventFor(editor: HTMLElement, inputType: string): Event {
  return { target: editor, inputType, isComposing: false } as unknown as Event;
}

function placeCaretAtEnd(editor: HTMLElement): void {
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** 模拟浏览器键入：beforeinput → 改 DOM → input。 */
function typeText(editor: HTMLElement, text: string): void {
  handleCellBeforeInput(eventFor(editor, "insertText"));
  const selection = window.getSelection();
  const range = selection?.getRangeAt(0);
  if (!range) {
    throw new Error("missing selection range");
  }
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  const after = document.createRange();
  after.setStart(node, text.length);
  after.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(after);
  handleCellInput(eventFor(editor, "insertText"));
}

function insertBreak(editor: HTMLElement): boolean {
  return applyCellHistoryEdit(editor, "break", () => insertCellLineBreak(editor));
}

describe("单元格统一撤销历史：换行与文字同一顺序", () => {
  it("Shift+Enter 后输入乙：先撤乙，再撤换行；重做按原顺序恢复", () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    expect(insertBreak(editor)).toBe(true);
    typeText(editor, "乙");
    expect(readCellEditorContent(editor)).toBe("甲<br>乙");

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(undoCellHistory(editor)).toBe(false);

    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>乙");
    expect(redoCellHistory(editor)).toBe(false);
    editor.remove();
  });

  it("先输入乙再换行：撤销先撤换行，再撤乙", () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    typeText(editor, "乙");
    expect(insertBreak(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙<br>");

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(undoCellHistory(editor)).toBe(false);

    expect(redoCellHistory(editor)).toBe(true);
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙<br>");
    editor.remove();
  });

  it("相邻普通键入合并为一步；中途移动光标后另起一步", () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    typeText(editor, "乙");
    typeText(editor, "丙");
    expect(readCellEditorContent(editor)).toBe("甲乙丙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(undoCellHistory(editor)).toBe(false);

    // 重做后把光标移到中间再输入：必须另起一步，不能和前面合并。
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙丙");
    writeCellVisualSelection(editor, 1, 1);
    typeText(editor, "X");
    expect(readCellEditorContent(editor)).toBe("甲X乙丙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙丙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    editor.remove();
  });

  it("连续换行与中间输入按时间顺序撤销/重做", () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    insertBreak(editor);
    typeText(editor, "乙");
    insertBreak(editor);
    typeText(editor, "丙");
    expect(readCellEditorContent(editor)).toBe("甲<br>乙<br>丙");

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>乙<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>乙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(undoCellHistory(editor)).toBe(false);

    for (let step = 0; step < 4; step += 1) {
      expect(redoCellHistory(editor)).toBe(true);
    }
    expect(readCellEditorContent(editor)).toBe("甲<br>乙<br>丙");
    editor.remove();
  });

  it("选区替换是独立边界：替换 + 输入各自一步", () => {
    const editor = createEditor("甲乙");
    placeCaretAtEnd(editor);
    // 选中「乙」（视觉坐标 1..2）。
    writeCellVisualSelection(editor, 1, 2);
    expect(insertBreak(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    typeText(editor, "中");
    expect(readCellEditorContent(editor)).toBe("甲<br>中");

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>中");
    editor.remove();
  });

  it("退格删除换行是独立一步：撤销恢复换行、重做再删", () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    insertBreak(editor);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    // 光标在新行行首（语义 br 之后）；模拟退格删除该换行。
    const brs = [...editor.querySelectorAll("br")];
    const semantic = brs[0];
    handleCellBeforeInput(eventFor(editor, "deleteContentBackward"));
    semantic?.remove();
    handleCellInput(eventFor(editor, "deleteContentBackward"));
    expect(readCellEditorContent(editor)).toBe("甲");

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    editor.remove();
  });

  it("保留原标签写法与真实零宽空格，并在撤销/重做后原样还原", () => {
    const editor = createEditor("甲<BR />乙");
    placeCaretAtEnd(editor);
    insertBreak(editor);
    typeText(editor, "丙");
    expect(readCellEditorContent(editor)).toBe("甲<BR />乙<br>丙");

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<BR />乙<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<BR />乙");
    expect(redoCellHistory(editor)).toBe(true);
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<BR />乙<br>丙");
    editor.remove();

    const attrEditor = createEditor('甲<br title="a>b">乙');
    placeCaretAtEnd(attrEditor);
    typeText(attrEditor, "丙");
    insertBreak(attrEditor);
    typeText(attrEditor, "丁");
    expect(readCellEditorContent(attrEditor)).toBe('甲<br title="a>b">乙丙<br>丁');
    expect(undoCellHistory(attrEditor)).toBe(true);
    expect(undoCellHistory(attrEditor)).toBe(true);
    expect(readCellEditorContent(attrEditor)).toBe('甲<br title="a>b">乙丙');
    expect(redoCellHistory(attrEditor)).toBe(true);
    expect(redoCellHistory(attrEditor)).toBe(true);
    expect(readCellEditorContent(attrEditor)).toBe('甲<br title="a>b">乙丙<br>丁');
    attrEditor.remove();

    const zwspEditor = createEditor("甲\u200b乙");
    placeCaretAtEnd(zwspEditor);
    insertBreak(zwspEditor);
    typeText(zwspEditor, "丙");
    expect(undoCellHistory(zwspEditor)).toBe(true);
    expect(undoCellHistory(zwspEditor)).toBe(true);
    expect(readCellEditorContent(zwspEditor)).toBe("甲\u200b乙");
    expect(redoCellHistory(zwspEditor)).toBe(true);
    expect(redoCellHistory(zwspEditor)).toBe(true);
    expect(readCellEditorContent(zwspEditor)).toBe("甲\u200b乙<br>丙");
    zwspEditor.remove();
  });

  it("IME 组合输入按一次上屏处理，独立于相邻键入", async () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    typeText(editor, "乙");
    // 开始组合并直接改变 DOM，期间的 input 事件不单独记步。
    handleCellCompositionStart(eventFor(editor, "insertCompositionText"));
    const range = window.getSelection()?.getRangeAt(0);
    if (!range) {
      throw new Error("missing selection range");
    }
    const node = document.createTextNode("丙");
    range.insertNode(node);
    const after = document.createRange();
    after.setStart(node, node.length);
    after.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(after);
    handleCellInput(eventFor(editor, "insertCompositionText"));
    handleCellCompositionEnd(eventFor(editor, "insertCompositionText"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readCellEditorContent(editor)).toBe("甲乙丙");

    typeText(editor, "丁");
    expect(readCellEditorContent(editor)).toBe("甲乙丙丁");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙丙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲乙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    editor.remove();
  });

  it("历史长度有上限，最旧步骤被丢弃", () => {
    const editor = createEditor("");
    let appended = 0;
    for (let index = 0; index < 55; index += 1) {
      applyCellHistoryEdit(editor, "other", () => {
        const text = editor.textContent ?? "";
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        range.insertNode(document.createTextNode("x"));
        appended += 1;
        void text;
        return true;
      });
    }
    expect(appended).toBe(55);
    let undone = 0;
    while (undoCellHistory(editor)) {
      undone += 1;
    }
    // 上限 50 条（含当前）⇒ 最多撤 49 步。
    expect(undone).toBe(49);
    editor.remove();
  });

  it("按单元格隔离，reset 后历史失效", () => {
    const first = createEditor("甲");
    const second = createEditor("乙");
    // 全局选区同一时刻只能属于一个单元格：操作 first 前把光标放回它。
    placeCaretAtEnd(first);
    insertBreak(first);
    typeText(first, "丙");

    // 第二个单元格的历史不受第一个影响。
    expect(undoCellHistory(second)).toBe(false);
    expect(readCellEditorContent(second)).toBe("乙");
    expect(readCellEditorContent(first)).toBe("甲<br>丙");

    expect(undoCellHistory(first)).toBe(true);
    expect(readCellEditorContent(first)).toBe("甲<br>");
    resetCellHistory(first);
    expect(undoCellHistory(first)).toBe(false);
    expect(readCellEditorContent(first)).toBe("甲<br>");
    first.remove();
    second.remove();
  });

  it("撤销后再输入会丢弃重做分支", () => {
    const editor = createEditor("甲");
    placeCaretAtEnd(editor);
    typeText(editor, "乙");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    typeText(editor, "丙");
    expect(readCellEditorContent(editor)).toBe("甲丙");
    expect(redoCellHistory(editor)).toBe(false);
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    editor.remove();
  });
});
