// @vitest-environment jsdom
/**
 * @file table-cell-lines.test.ts
 * @description 表格单元格内换行的统一映射回归：
 *
 * - 有效 `<br>` 各种写法都识别为换行，写回保留原始写法（`<BR />`、带属性等）；
 * - 行内代码、转义尖括号、实体文本保持字面（不换行）；
 * - DOM 读写契约（文本 + `<br>`，末尾空行填充 `<br>` 只撑行盒、不算换行）；
 * - TSV 引号约定（格内换行/制表符/双引号不破坏矩形结构）。
 */
import { describe, expect, it } from "vitest";
import { isLineBreakHtmlTag, matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";
import {
  LINE_BREAK_SOURCE,
  findLineBreakSegments,
  normalizeCellLineBreaks,
  splitCellVisualLines,
} from "../../src/wysiwyg/widgets/table/line-break-tags.ts";
import {
  cellVisualLength,
  createLineBoxFiller,
  isLineBoxFiller,
  readCellEditorContent,
  readCellVisualSelection,
  setCellEditorContent,
  writeCellVisualSelection,
} from "../../src/wysiwyg/widgets/table/cell-dom.ts";
import {
  parseCellRangeTsv,
  serializeCellRangeTsv,
} from "../../src/wysiwyg/widgets/table/cell-range-tsv.ts";
import { encodeTableCellDisplay } from "../../src/wysiwyg/widgets/table/cell-text.ts";

describe("行内换行标签识别", () => {
  it("接受全部合法的 br 写法（含大小写与属性）", () => {
    for (const tag of [
      "<br>",
      "<br/>",
      "<br />",
      "<BR>",
      "<Br>",
      "<br >",
      '<br title="a>b">',
      "<br class='x'>",
    ]) {
      expect(isLineBreakHtmlTag(tag)).toBe(true);
      expect(matchLineBreakHtmlTagPrefix(`${tag}乙`)).toBe(tag);
    }
  });

  it("拒绝近似但不合法的写法", () => {
    for (const raw of ["<brx>", "<br-x>", "<br 3>", "<br / >", "<b>", "<br", "</br>"]) {
      expect(matchLineBreakHtmlTagPrefix(raw)).toBeNull();
    }
  });

  it("识别换行并跳过行内代码、转义与实体", () => {
    expect(splitCellVisualLines("甲<br />乙")).toEqual(["甲", "乙"]);
    expect(splitCellVisualLines("甲<br><br>乙")).toEqual(["甲", "", "乙"]);
    expect(splitCellVisualLines("`甲<br>乙`")).toEqual(["`甲<br>乙`"]);
    expect(splitCellVisualLines("``a ` <br> b``")).toEqual(["``a ` <br> b``"]);
    expect(splitCellVisualLines("甲\\<br>乙")).toEqual(["甲\\<br>乙"]);
    expect(splitCellVisualLines("甲&lt;br&gt;乙")).toEqual(["甲&lt;br&gt;乙"]);
  });

  it("要求代码段结束串与开头等长（CommonMark）", () => {
    // 单反引号开头，中间的 `` 长度不等不算结束，只能由末尾单个反引号闭合。
    expect(splitCellVisualLines("`a<br>``b`")).toEqual(["`a<br>``b`"]);
    // 双反引号开头可由 `` 闭合，里面的 <br> 仍是代码字面量。
    expect(splitCellVisualLines("``a`<br>``")).toEqual(["``a`<br>``"]);
  });
});

describe("展示文本 → 源码单元文本（保留原写法）", () => {
  it("既有标签原样保留，不改成统一写法", () => {
    expect(normalizeCellLineBreaks("甲<BR />乙")).toBe("甲<BR />乙");
    expect(normalizeCellLineBreaks('甲<br title="旧>值">乙')).toBe('甲<br title="旧>值">乙');
    expect(normalizeCellLineBreaks("甲<Br/>乙<BR />丙")).toBe("甲<Br/>乙<BR />丙");
  });

  it("真实换行（文本/粘贴）写成 <br>，用于新增的 Shift+Enter", () => {
    expect(normalizeCellLineBreaks("甲\n乙")).toBe(`甲${LINE_BREAK_SOURCE}乙`);
    expect(encodeTableCellDisplay(normalizeCellLineBreaks("甲\n乙"))).toBe("甲<br>乙");
    expect(encodeTableCellDisplay(normalizeCellLineBreaks("甲\n乙|丙"))).toBe("甲<br>乙\\|丙");
  });

  it("行内代码与转义不产生换行", () => {
    expect(normalizeCellLineBreaks("`甲<br>乙`")).toBe("`甲<br>乙`");
    expect(normalizeCellLineBreaks("甲\\<br>乙")).toBe("甲\\<br>乙");
  });
});

function makeEditor(): HTMLElement {
  const editor = document.createElement("div");
  editor.contentEditable = "plaintext-only";
  document.body.append(editor);
  return editor;
}

describe("单元格 DOM 读写契约", () => {
  it("写入把换行标签转成 <br> 元素、文本不含标签；读回还原原始写法", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲<BR />乙<br>丙");
    expect(editor.textContent).not.toContain("<br");
    expect(editor.querySelectorAll("br").length).toBe(2);
    expect(readCellEditorContent(editor)).toBe("甲<BR />乙<br>丙");
    editor.remove();
  });

  it("末尾换行补填充 <br> 撑行盒，读取时跳过（不算多一行）", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲<br>");
    expect(editor.querySelectorAll("br").length).toBe(2);
    expect(isLineBoxFiller(editor.lastChild as Node)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    editor.remove();
  });

  it("用户内容里的真实 U+200B 原样保留（不会被当成占位清掉）", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲\u200b乙");
    expect(readCellEditorContent(editor)).toBe("甲\u200b乙");
    editor.remove();
  });

  it("填充 <br> 与语义 <br> 区分：删除语义 <br> 后读回不含换行", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲<br>");
    const [semantic] = [...editor.querySelectorAll("br")];
    semantic?.remove();
    expect(readCellEditorContent(editor)).toBe("甲");
    editor.remove();
  });

  it("createLineBoxFiller 创建的节点被识别为填充", () => {
    const filler = createLineBoxFiller(document);
    expect(isLineBoxFiller(filler)).toBe(true);
    expect(readCellEditorContent(filler as unknown as HTMLElement)).toBe("");
  });
});

describe("矩形 TSV 引号约定", () => {
  it("含换行/制表符/双引号的字段加引号，内部双引号成对转义", () => {
    expect(
      serializeCellRangeTsv([
        ["甲\n乙", "a|b"],
        ["丙", "丁"],
      ]),
    ).toBe('"甲\n乙"\ta|b\n丙\t丁');
    expect(serializeCellRangeTsv([['甲"乙']])).toBe('"甲""乙"');
    expect(serializeCellRangeTsv([["甲\t乙"]])).toBe('"甲\t乙"');
  });

  it("解析还原矩形（含引号内换行与成对引号）", () => {
    expect(parseCellRangeTsv('"甲\n乙"\ta|b\n丙\t丁')).toEqual([
      ["甲\n乙", "a|b"],
      ["丙", "丁"],
    ]);
    expect(parseCellRangeTsv('"甲""乙"\t丙\n丁\t戊')).toEqual([
      ['甲"乙', "丙"],
      ["丁", "戊"],
    ]);
    // 外部软件导出的 CRLF 行尾与末尾换行不产生多余空行。
    expect(parseCellRangeTsv('"甲\r\n乙"\t丙\r\n丁\t戊\r\n')).toEqual([
      ["甲\n乙", "丙"],
      ["丁", "戊"],
    ]);
  });

  it("不含制表符的单格文本不会被误判成多列矩形", () => {
    const rows = parseCellRangeTsv('He said "hi".');
    expect(rows).toEqual([['He said "hi".']]);
    expect(rows.some((row) => row.length > 1)).toBe(false);
  });
});

function makeFocusedEditor(content: string): HTMLElement {
  const editor = makeEditor();
  setCellEditorContent(editor, content);
  editor.focus();
  return editor;
}

function placeCaretAtEnd(editor: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe("单元格内 Shift+Enter 换行与撤销", () => {
  it("在末尾插入换行：语义 <br> + 行盒填充，读回为甲<br>", async () => {
    const { insertCellLineBreak } =
      await import("../../src/wysiwyg/widgets/table/cell-line-break.ts");
    const editor = makeFocusedEditor("甲");
    placeCaretAtEnd(editor);
    expect(insertCellLineBreak(editor)).toBe(true);
    expect(editor.querySelectorAll("br").length).toBe(2);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    editor.remove();
  });

  it("撤销撤回换行、重做恢复换行", async () => {
    const { insertCellLineBreak } =
      await import("../../src/wysiwyg/widgets/table/cell-line-break.ts");
    const { applyCellHistoryEdit, undoCellHistory, redoCellHistory, prepareCellHistory } =
      await import("../../src/wysiwyg/widgets/table/cell-history.ts");
    const editor = makeFocusedEditor("甲");
    placeCaretAtEnd(editor);
    prepareCellHistory(editor);
    expect(applyCellHistoryEdit(editor, "break", () => insertCellLineBreak(editor))).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(undoCellHistory(editor)).toBe(false);
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    editor.remove();
  });
});

function createBlockFixture(html: string): HTMLElement {
  const editor = document.createElement("div");
  editor.className = "cm-md-table-widget__cell-editor";
  editor.contentEditable = "plaintext-only";
  document.body.append(editor);
  // 仅测试夹具构造浏览器形态 DOM；生产读取不解析 HTML、不用 innerHTML 注入。
  editor.innerHTML = html;
  editor.focus();
  return editor;
}

function findTextNode(editor: HTMLElement, needle: string): Text {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode()) !== null) {
    if ((node.textContent ?? "").includes(needle)) {
      return node as Text;
    }
  }
  throw new Error(`text node not found: ${needle}`);
}

function placeCaret(editor: HTMLElement, node: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe("浏览器块级视觉行分隔与选区语义", () => {
  it("独立块、相邻行内内容、连续块各占一行（明确分隔规则）", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["<div>甲</div><div>乙</div>", "甲<br>乙"],
      ["甲<div>乙</div>", "甲<br>乙"],
      ["<div>甲</div>乙", "甲<br>乙"],
      ["甲<div>乙</div>丙", "甲<br>乙<br>丙"],
      ["<div>甲</div><div>乙</div><div>丙</div>", "甲<br>乙<br>丙"],
      ["甲<div>乙</div><div>丙</div>丁", "甲<br>乙<br>丙<br>丁"],
      ["<div>甲<br>乙</div>", "甲<br>乙"],
      ["甲<br>乙", "甲<br>乙"],
    ];
    for (const [html, expected] of cases) {
      const editor = createBlockFixture(html);
      expect(readCellEditorContent(editor)).toBe(expected);
      editor.remove();
    }
  });

  it("空行盒：单个占位 BR 不变真实换行，相邻占位块形成真实空行", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["甲<div><br></div>", "甲<br>"],
      ["甲<div><br></div><div><br></div>", "甲<br><br>"],
      ["<div>甲</div><div><br></div><div>乙</div>", "甲<br><br>乙"],
      ["<div><br></div>", ""],
      ["<div><br></div><div><br></div>", "<br>"],
      ["<div><br></div>乙", "<br>乙"],
      ["甲<div></div>乙", "甲<br><br>乙"],
      ["甲<div><p><br></p></div>乙", "甲<br><br>乙"],
    ];
    for (const [html, expected] of cases) {
      const editor = createBlockFixture(html);
      expect(readCellEditorContent(editor)).toBe(expected);
      editor.remove();
    }
  });

  it("真实多行输入形态：行首、行尾、连续换行与原 BR 不丢失不重复", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["甲<br>乙丙<div>丁</div>", "甲<br>乙丙<br>丁"],
      ["甲<br>乙丙<div><br></div><div>丁</div>", "甲<br>乙丙<br><br>丁"],
      ["甲<br>乙丙<div><br></div>", "甲<br>乙丙<br>"],
      ["甲<br>乙<div>丁</div>", "甲<br>乙<br>丁"],
      ["甲<br>乙<div><br></div><div><br></div>", "甲<br>乙<br><br>"],
      ["甲<div>乙<br></div>", "甲<br>乙<br>"],
      ["<div>甲<br><br></div>", "甲<br><br>"],
    ];
    for (const [html, expected] of cases) {
      const editor = createBlockFixture(html);
      expect(readCellEditorContent(editor)).toBe(expected);
      editor.remove();
    }
  });

  it("旧标签大小写/属性写法、文本竖线、U+200B 与文本 LF 原样保留", () => {
    const editor = createBlockFixture("");
    setCellEditorContent(editor, "甲<Br />乙");
    const flow = document.createElement("div");
    flow.textContent = "丙|三\u200b丁";
    editor.append(flow);
    expect(readCellEditorContent(editor)).toBe("甲<Br />乙<br>丙|三\u200b丁");
    editor.remove();

    // 安全属性写法（原标签）保留；文本 LF 不被拆散/复制。
    const safe = createBlockFixture("");
    setCellEditorContent(safe, '甲<br title="旧>值">乙');
    const block = document.createElement("div");
    block.textContent = "丙\n丁";
    safe.append(block);
    expect(readCellEditorContent(safe)).toBe('甲<br title="旧>值">乙<br>丙\n丁');
    safe.remove();
  });

  it("行内元素透明展开，空行内元素不制造幽灵行；字面尖括号文本不被执行", () => {
    const editor = createBlockFixture("甲<span>乙</span>丙");
    expect(readCellEditorContent(editor)).toBe("甲乙丙");
    editor.innerHTML = "甲<span></span>乙";
    expect(readCellEditorContent(editor)).toBe("甲乙");
    editor.innerHTML = "";
    editor.append(document.createTextNode("甲<img src=x onerror=alert(1)>乙"));
    expect(readCellEditorContent(editor)).toBe("甲<img src=x onerror=alert(1)>乙");
    expect(editor.querySelector("img")).toBeNull();
    editor.remove();
  });

  it("视觉坐标与读取同一语义：块分隔占 1 单位，占位 BR 占 0", () => {
    const cases: readonly (readonly [string, number])[] = [
      ["甲<div>乙</div>", 3],
      ["甲<div><br></div>乙", 4],
      ["<div>甲</div><div>乙</div>", 3],
      ["甲<div><br></div><div><br></div>", 3],
      ["甲<br>乙", 3],
      ["甲<Br />乙", 3],
    ];
    for (const [html, expected] of cases) {
      const editor = createBlockFixture(html);
      expect(cellVisualLength(editor)).toBe(expected);
      editor.remove();
    }
  });

  it("选区读取与写回对块 DOM 往返一致（含块内、空行、行首/行尾）", () => {
    const editor = createBlockFixture("甲<div><br></div>乙");
    // 视觉文本：甲(0-1)、块分隔(1-2)、空行(2)、块分隔(2-3)、乙(3-4)
    const firstText = findTextNode(editor, "甲");
    const lastText = findTextNode(editor, "乙");
    const middleBlock = editor.querySelector("div")!;

    placeCaret(editor, firstText, 1);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 1, head: 1 });
    placeCaret(editor, middleBlock, 0);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 2, head: 2 });
    placeCaret(editor, lastText, 0);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 3, head: 3 });
    placeCaret(editor, lastText, 1);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 4, head: 4 });

    const total = cellVisualLength(editor);
    expect(total).toBe(4);
    for (let target = 0; target <= total; target += 1) {
      expect(writeCellVisualSelection(editor, target, target)).toBe(true);
      expect(readCellVisualSelection(editor)).toEqual({
        anchor: target,
        head: target,
      });
    }
    // 选区方向保持（anchor > head）。
    expect(writeCellVisualSelection(editor, 4, 1)).toBe(true);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 4, head: 1 });
    editor.remove();
  });

  it("规范化 DOM（历史）保留块内行与光标，不吞行、不跳光标", async () => {
    const {
      applyCellHistoryEdit,
      handleCellBeforeInput,
      handleCellInput,
      prepareCellHistory,
      redoCellHistory,
      undoCellHistory,
    } = await import("../../src/wysiwyg/widgets/table/cell-history.ts");
    const editor = createBlockFixture("");
    setCellEditorContent(editor, "甲<Br />乙");
    editor.focus();
    placeCaret(editor, findTextNode(editor, "乙"), 1);
    prepareCellHistory(editor);

    // 模拟浏览器多行输入：DOM 变成块级结构，光标落在最后一行末尾。
    handleCellBeforeInput({
      target: editor,
      inputType: "insertText",
      isComposing: false,
    } as unknown as Event);
    // 保留原 `<Br />` 元素对象（原写法在私有 WeakMap），只替换周围文本并追加块，
    // 与浏览器原生多行输入对既有节点的影响一致。
    const originalBr = editor.querySelector("br")!;
    const emptyLine = document.createElement("div");
    emptyLine.append(document.createElement("br"));
    const lastLine = document.createElement("div");
    lastLine.textContent = "丁";
    editor.replaceChildren(
      document.createTextNode("甲"),
      originalBr,
      document.createTextNode("乙丙"),
      emptyLine,
      lastLine,
    );
    placeCaret(editor, findTextNode(editor, "丁"), 1);
    handleCellInput({
      target: editor,
      inputType: "insertText",
      isComposing: false,
    } as unknown as Event);

    expect(readCellEditorContent(editor)).toBe("甲<Br />乙丙<br><br>丁");
    expect(editor.querySelectorAll("div").length).toBe(0);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 7, head: 7 });

    // 撤销精确回到输入前（原标签原样、无换行丢失），重做恢复多行。
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<Br />乙");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<Br />乙丙<br><br>丁");
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 7, head: 7 });

    // 方向保留的选区快照在规范化后同样还原。
    writeCellVisualSelection(editor, 7, 2);
    applyCellHistoryEdit(editor, "other", () => {
      editor.append(document.createTextNode("x"));
      return true;
    });
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<Br />乙丙<br><br>丁");
    editor.remove();
  });

  it("IME 组合上屏产生块级 DOM：归一不吞行/不跳光标，按一次撤销处理", async () => {
    const {
      handleCellCompositionEnd,
      handleCellCompositionStart,
      handleCellInput,
      prepareCellHistory,
      redoCellHistory,
      undoCellHistory,
    } = await import("../../src/wysiwyg/widgets/table/cell-history.ts");
    const editor = createBlockFixture("");
    setCellEditorContent(editor, "甲<br>乙");
    editor.focus();
    placeCaret(editor, findTextNode(editor, "乙"), 1);
    prepareCellHistory(editor);

    handleCellCompositionStart({ target: editor } as unknown as Event);
    const br = editor.querySelector("br")!;
    const nextLine = document.createElement("div");
    nextLine.textContent = "丁";
    editor.replaceChildren(
      document.createTextNode("甲"),
      br,
      document.createTextNode("乙丙"),
      nextLine,
    );
    placeCaret(editor, findTextNode(editor, "丁"), 1);
    // 组合期的 input 事件不单独记步。
    handleCellInput({
      target: editor,
      inputType: "insertCompositionText",
      isComposing: true,
    } as unknown as Event);
    handleCellCompositionEnd({ target: editor } as unknown as Event);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readCellEditorContent(editor)).toBe("甲<br>乙丙<br>丁");
    expect(editor.querySelectorAll("div").length).toBe(0);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 6, head: 6 });

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>乙");
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>乙丙<br>丁");
    editor.remove();
  });
});

/** n 个字面反斜杠（拼接构造，避免测试源码里反斜杠转义歧义）。 */
function bs(n: number): string {
  return "\\".repeat(n);
}

describe("配对反斜杠：偶数个反斜杠紧贴换行标签（零多余空格）", () => {
  it("findLineBreakSegments：末尾 1 个反斜杠归入换行跨度，拆行不露它并保留标签原写法", () => {
    expect(findLineBreakSegments(`C:${bs(2)}<br>乙`)).toEqual([
      { kind: "text", text: `C:${bs(1)}` },
      { kind: "break", raw: `${bs(1)}<br>` },
      { kind: "text", text: "乙" },
    ]);
    expect(splitCellVisualLines(`C:${bs(2)}<br>乙`)).toEqual([`C:${bs(1)}`, "乙"]);
    expect(splitCellVisualLines(`C:${bs(4)}<BR />乙`)).toEqual([`C:${bs(3)}`, "乙"]);
    expect(splitCellVisualLines(`C:${bs(2)}<Br title="x>y"/>乙`)).toEqual([`C:${bs(1)}`, "乙"]);
    expect(splitCellVisualLines(`C:${bs(2)}<br>`)).toEqual([`C:${bs(1)}`, ""]);
    expect(normalizeCellLineBreaks(`C:${bs(2)}<BR />乙`)).toBe(`C:${bs(2)}<BR />乙`);
    expect(normalizeCellLineBreaks(`C:${bs(2)}<Br title="x>y"/>乙`)).toBe(
      `C:${bs(2)}<Br title="x>y"/>乙`,
    );
  });

  it("旧文档里奇数反斜杠后的空格是普通正文，不再被吞（C:\\ <br>乙 保留空格）", () => {
    expect(findLineBreakSegments(`C:${bs(1)} <br>乙`)).toEqual([
      { kind: "text", text: `C:${bs(1)} ` },
      { kind: "break", raw: "<br>" },
      { kind: "text", text: "乙" },
    ]);
    expect(splitCellVisualLines(`C:${bs(1)} <br>乙`)).toEqual([`C:${bs(1)} `, "乙"]);
    expect(splitCellVisualLines(`C:${bs(1)} <BR />乙`)).toEqual([`C:${bs(1)} `, "乙"]);
    expect(splitCellVisualLines(`C:${bs(1)} <br>`)).toEqual([`C:${bs(1)} `, ""]);
    expect(normalizeCellLineBreaks(`C:${bs(1)} <BR />乙`)).toBe(`C:${bs(1)} <BR />乙`);
    expect(normalizeCellLineBreaks(`C:${bs(1)} <Br title="x>y"/>乙`)).toBe(
      `C:${bs(1)} <Br title="x>y"/>乙`,
    );
  });

  it("奇数个反斜杠后的 `<` 被转义（不是标签）；代码、实体、不合法标签保持字面", () => {
    expect(findLineBreakSegments(`C:${bs(1)}<br>乙`)).toEqual([
      { kind: "text", text: `C:${bs(1)}<br>乙` },
    ]);
    expect(splitCellVisualLines(`C:${bs(1)}<br>乙`)).toEqual([`C:${bs(1)}<br>乙`]);
    expect(splitCellVisualLines(`C:${bs(3)}<br>乙`)).toEqual([`C:${bs(3)}<br>乙`]);
    expect(splitCellVisualLines("`C:\\ <br>`乙")).toEqual(["`C:\\ <br>`乙"]);
    expect(splitCellVisualLines("C:\\ &lt;br&gt;乙")).toEqual(["C:\\ &lt;br&gt;乙"]);
    expect(splitCellVisualLines(`C:${bs(2)} <brX>乙`)).toEqual([`C:${bs(2)} <brX>乙`]);
    for (const sample of [
      `C:${bs(3)}<br>乙`,
      "`C:\\ <br>`乙",
      "C:\\ &lt;br&gt;乙",
      `C:${bs(1)} <brX>乙`,
      `C:${bs(2)} <brX>乙`,
    ]) {
      expect(normalizeCellLineBreaks(sample)).toBe(sample);
    }
  });

  it("新换行紧邻奇数反斜杠写配对反斜杠（\\\\<br>）；偶数/普通不加；幂等且零多余空格", () => {
    expect(normalizeCellLineBreaks(`C:${bs(1)}\n乙`)).toBe(`C:${bs(2)}<br>乙`);
    expect(normalizeCellLineBreaks(`C:${bs(1)}\r\n乙`)).toBe(`C:${bs(2)}<br>乙`);
    expect(normalizeCellLineBreaks(`C:${bs(3)}\n乙`)).toBe(`C:${bs(4)}<br>乙`);
    expect(normalizeCellLineBreaks(`C:${bs(2)}\n乙`)).toBe(`C:${bs(2)}<br>乙`);
    expect(normalizeCellLineBreaks("甲\n乙")).toBe("甲<br>乙");
    // 幂等：已写出的配对反斜杠不会被再补一个，也不会被吞掉。
    const paired = normalizeCellLineBreaks(`C:${bs(1)}\n乙`);
    expect(paired).toBe(`C:${bs(2)}<br>乙`);
    expect(normalizeCellLineBreaks(paired)).toBe(paired);
    expect(normalizeCellLineBreaks(`C:${bs(2)}<br>乙`)).toBe(`C:${bs(2)}<br>乙`);
    // 源码里不出现任何多余空格（旧保护空格方案的 U+0020）。
    expect(paired).not.toContain(" ");
  });

  it("DOM 读写隐藏配对反斜杠、保留标签写法，视觉长度与选区偏移一致", () => {
    const editor = createBlockFixture("");
    setCellEditorContent(editor, `C:${bs(2)}<BR />乙`);
    expect(editor.textContent).toBe(`C:${bs(1)}乙`);
    expect(editor.querySelectorAll("br").length).toBe(1);
    expect(readCellEditorContent(editor)).toBe(`C:${bs(2)}<BR />乙`);
    // 普通复制走视觉行拆分：只保留反斜杠和一个真实换行，不露配对反斜杠。
    expect(splitCellVisualLines(readCellEditorContent(editor)).join("\n")).toBe(`C:${bs(1)}\n乙`);
    expect(cellVisualLength(editor)).toBe(5);

    const textNode = findTextNode(editor, `C:${bs(1)}`);
    const yiNode = findTextNode(editor, "乙");
    placeCaret(editor, textNode, 3);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 3, head: 3 });
    placeCaret(editor, yiNode, 0);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 4, head: 4 });
    placeCaret(editor, yiNode, 1);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 5, head: 5 });

    for (let target = 0; target <= 5; target += 1) {
      expect(writeCellVisualSelection(editor, target, target)).toBe(true);
      expect(readCellVisualSelection(editor)).toEqual({ anchor: target, head: target });
    }
    // 旧保护空格方案：空格是真实正文，参与视觉长度（不会被隐藏）。
    const spaced = createBlockFixture("");
    setCellEditorContent(spaced, `C:${bs(1)} <BR />乙`);
    expect(spaced.textContent).toBe(`C:${bs(1)} 乙`);
    expect(readCellEditorContent(spaced)).toBe(`C:${bs(1)} <BR />乙`);
    expect(cellVisualLength(spaced)).toBe(6);
    spaced.remove();
    editor.remove();
  });

  it("新插入换行在奇数反斜杠 DOM 后读回配对反斜杠，且不进入 DOM 文本", async () => {
    const { applyCellHistoryEdit, prepareCellHistory } =
      await import("../../src/wysiwyg/widgets/table/cell-history.ts");
    const { insertCellLineBreak } =
      await import("../../src/wysiwyg/widgets/table/cell-line-break.ts");
    const editor = createBlockFixture("");
    setCellEditorContent(editor, `C:${bs(1)}`);
    editor.focus();
    placeCaret(editor, findTextNode(editor, `C:${bs(1)}`), 3);
    prepareCellHistory(editor);
    expect(applyCellHistoryEdit(editor, "break", () => insertCellLineBreak(editor))).toBe(true);
    expect(editor.textContent).toBe(`C:${bs(1)}`);
    expect(editor.querySelectorAll("br").length).toBe(2); // 语义 br + 行盒填充
    expect(readCellEditorContent(editor)).toBe(`C:${bs(2)}<br>`);
    expect(splitCellVisualLines(readCellEditorContent(editor))).toEqual([`C:${bs(1)}`, ""]);
    // 提交 → 再渲染不跳变：源码解码后回填，单元格仍显示一个反斜杠。
    setCellEditorContent(editor, `C:${bs(2)}<br>`);
    expect(editor.textContent).toBe(`C:${bs(1)}`);
    editor.remove();
  });

  it("同格粘贴相同视觉文本不改写 DOM/源码/历史，保留原配对反斜杠与标签写法", async () => {
    const { handleCellPaste } = await import("../../src/wysiwyg/widgets/table/cell-clipboard.ts");
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-table-widget";
    const cell = document.createElement("td");
    cell.className = "cm-md-table-widget__cell";
    cell.dataset.rowKind = "body";
    cell.dataset.rowIndex = "0";
    cell.dataset.colIndex = "0";
    const editor = document.createElement("div");
    editor.className = "cm-md-table-widget__cell-editor";
    editor.contentEditable = "plaintext-only";
    cell.append(editor);
    wrapper.append(cell);
    document.body.append(wrapper);
    setCellEditorContent(editor, `C:${bs(2)}<BR />乙`);
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const beforeDom = editor.innerHTML;
    const beforeSelection = readCellVisualSelection(editor);
    expect(beforeSelection).toEqual({ anchor: 0, head: 5 });

    let prevented = false;
    let stopped = false;
    const event = {
      target: editor,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? `C:${bs(1)}\n乙` : ""),
      },
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    };
    expect(handleCellPaste(event as unknown as Event, {} as never, wrapper, "table:1")).toBe(true);
    expect(prevented).toBe(true);
    expect(stopped).toBe(true);
    expect(editor.innerHTML).toBe(beforeDom);
    expect(readCellEditorContent(editor)).toBe(`C:${bs(2)}<BR />乙`);
    expect(readCellVisualSelection(editor)).toEqual({ anchor: 5, head: 5 });

    // 旧保护空格文档的视觉文本含真实空格：粘贴无空格文本不再视为同内容。
    const spacedWrapper = document.createElement("div");
    spacedWrapper.className = "cm-md-table-widget";
    const spacedCell = document.createElement("td");
    spacedCell.className = "cm-md-table-widget__cell";
    spacedCell.dataset.rowKind = "body";
    spacedCell.dataset.rowIndex = "0";
    spacedCell.dataset.colIndex = "0";
    const spacedEditor = document.createElement("div");
    spacedEditor.className = "cm-md-table-widget__cell-editor";
    spacedEditor.contentEditable = "plaintext-only";
    spacedCell.append(spacedEditor);
    spacedWrapper.append(spacedCell);
    document.body.append(spacedWrapper);
    setCellEditorContent(spacedEditor, `C:${bs(1)} <BR />乙`);
    spacedEditor.focus();
    const spacedRange = document.createRange();
    spacedRange.selectNodeContents(spacedEditor);
    const spacedSelection = window.getSelection();
    spacedSelection?.removeAllRanges();
    spacedSelection?.addRange(spacedRange);
    const spacedBefore = spacedEditor.innerHTML;
    let spacedPrevented = false;
    const spacedEvent = {
      target: spacedEditor,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? `C:${bs(1)}\n乙` : ""),
      },
      preventDefault: () => {
        spacedPrevented = true;
      },
      stopPropagation: () => {},
    };
    expect(
      handleCellPaste(spacedEvent as unknown as Event, {} as never, spacedWrapper, "table:1"),
    ).toBe(false);
    expect(spacedPrevented).toBe(false);
    expect(spacedEditor.innerHTML).toBe(spacedBefore);
    spacedWrapper.remove();

    // 不同内容不走同内容短路（交回默认插入路径）。
    let otherPrevented = false;
    const otherEvent = {
      target: editor,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? `C:${bs(1)}\n丙` : ""),
      },
      preventDefault: () => {
        otherPrevented = true;
      },
      stopPropagation: () => {},
    };
    expect(handleCellPaste(otherEvent as unknown as Event, {} as never, wrapper, "table:1")).toBe(
      false,
    );
    expect(otherPrevented).toBe(false);
    expect(editor.innerHTML).toBe(beforeDom);
    wrapper.remove();
  });

  it("DOM 侧三种换行形态（原生 br / 块分隔 / 空行盒）都在奇数反斜杠后补配对反斜杠", () => {
    // 浏览器原生插入的 <br>、块级 DIV 分隔、空行盒占位 BR 是三条独立产出路径，
    // 都必须走同一配对判定：否则保存后 `<` 被反斜杠转义、换行丢失（本用例锁定的缺陷）。
    const read = (html: string): string => {
      const editor = createBlockFixture(html);
      const content = readCellEditorContent(editor);
      editor.remove();
      return content;
    };
    // 1 个 / 3 个（奇数）反斜杠 → 补 1 个配对反斜杠；2 个（偶数）→ 不加。
    expect(read(`C:${bs(1)}<br>乙`)).toBe(`C:${bs(2)}<br>乙`);
    expect(read(`C:${bs(1)}<div>乙</div>`)).toBe(`C:${bs(2)}<br>乙`);
    expect(read(`C:${bs(1)}<div><br></div>`)).toBe(`C:${bs(2)}<br>`);
    expect(read(`C:${bs(3)}<br>乙`)).toBe(`C:${bs(4)}<br>乙`);
    expect(read(`C:${bs(2)}<br>乙`)).toBe(`C:${bs(2)}<br>乙`);
    expect(read(`C:${bs(2)}<div>乙</div>`)).toBe(`C:${bs(2)}<br>乙`);
    // 普通文本不加配对反斜杠。
    expect(read("甲<br>乙")).toBe("甲<br>乙");
    expect(read("甲<div>乙</div>")).toBe("甲<br>乙");
    // 既有配对反斜杠（源码写法）经 setCellEditorContent 往返后只有一份，不叠加。
    const paired = createBlockFixture("");
    setCellEditorContent(paired, `C:${bs(2)}<BR />乙`);
    expect(readCellEditorContent(paired)).toBe(`C:${bs(2)}<BR />乙`);
    paired.remove();
    // 反斜杠被别的文本隔开时不算尾部 run。
    expect(read("C:\\ 甲<div>乙</div>")).toBe("C:\\ 甲<br>乙");
  });

  it("配对反斜杠按当前尾部反斜杠奇偶重算：用户再敲/删一个不会多出转义", () => {
    const editor = createBlockFixture("");
    setCellEditorContent(editor, `C:${bs(2)}<br>乙`);
    // 源码 2 个反斜杠：DOM 文本只剩 1 个（配对反斜杠归到换行跨度）。
    expect(editor.textContent).toBe(`C:${bs(1)}乙`);
    const textNode = findTextNode(editor, `C:${bs(1)}`);
    // 用户又在换行前敲了 1 个反斜杠：尾部变偶数，配对反斜杠消失（不累加）。
    textNode.textContent = `C:${bs(2)}`;
    expect(readCellEditorContent(editor)).toBe(`C:${bs(2)}<br>乙`);
    // 再删掉 1 个：尾部变奇数，重新补 1 个配对反斜杠。
    textNode.textContent = `C:${bs(1)}`;
    expect(readCellEditorContent(editor)).toBe(`C:${bs(2)}<br>乙`);
    // 4 个反斜杠（偶数）同样只按奇偶算，不累计叠加。
    textNode.textContent = `C:${bs(4)}`;
    expect(readCellEditorContent(editor)).toBe(`C:${bs(4)}<br>乙`);
    editor.remove();
  });

  it("退格合并删除逻辑换行时配对反斜杠一并消失，保留原反斜杠与后文，撤销恢复", async () => {
    const {
      handleCellBeforeInput,
      handleCellInput,
      prepareCellHistory,
      redoCellHistory,
      undoCellHistory,
    } = await import("../../src/wysiwyg/widgets/table/cell-history.ts");
    const editor = createBlockFixture("");
    setCellEditorContent(editor, `C:${bs(2)}<BR />乙`);
    editor.focus();
    const textNode = findTextNode(editor, `C:${bs(1)}`);
    const yiNode = findTextNode(editor, "乙");
    placeCaret(editor, yiNode, 0);
    prepareCellHistory(editor);

    handleCellBeforeInput({
      target: editor,
      inputType: "deleteContentBackward",
      isComposing: false,
    } as unknown as Event);
    // 浏览器退格在行首删除语义 <br>（行盒填充/BR 节点），合并为同一行。
    const semanticBr = [...editor.querySelectorAll("br")].find((br) => !isLineBoxFiller(br))!;
    semanticBr.remove();
    // 合并相邻文本节点，模拟浏览器退格后的单行 DOM。
    textNode.textContent = `C:${bs(1)}乙`;
    yiNode.remove();
    editor.replaceChildren(textNode);
    placeCaret(editor, textNode, 4);
    handleCellInput({
      target: editor,
      inputType: "deleteContentBackward",
      isComposing: false,
    } as unknown as Event);
    expect(readCellEditorContent(editor)).toBe(`C:${bs(1)}乙`);
    expect(editor.textContent).toBe(`C:${bs(1)}乙`);

    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe(`C:${bs(2)}<BR />乙`);
    expect(editor.textContent).toBe(`C:${bs(1)}乙`);
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe(`C:${bs(1)}乙`);
    expect(editor.textContent).toBe(`C:${bs(1)}乙`);
    editor.remove();
  });
});

describe("行内代码跨度内的换行与管道转义（CommonMark §6.1 / GFM §4.10）", () => {
  it("真实换行在代码跨度内折成单个 ASCII 空格，绝不写成 <br>", () => {
    expect(normalizeCellLineBreaks("`a\nb`")).toBe("`a b`");
    expect(normalizeCellLineBreaks("`a\r\nb`")).toBe("`a b`");
    expect(normalizeCellLineBreaks("`a\rb`")).toBe("`a b`");
    expect(normalizeCellLineBreaks("`a\n\nb`")).toBe("`a  b`");
    expect(normalizeCellLineBreaks("前 `a\nb` 后")).toBe("前 `a b` 后");
    expect(normalizeCellLineBreaks("``a\n` b``")).toBe("``a ` b``");
    // 代码跨度内的字面 `<br>` 与反斜杠保持原样，不再被当成换行。
    expect(normalizeCellLineBreaks("`a<br>b`")).toBe("`a<br>b`");
    expect(normalizeCellLineBreaks(`\`C:${bs(1)}\n乙\``)).toBe(`\`C:${bs(1)} 乙\``);
    // 未闭合反引号不是代码跨度：真实换行仍写成 <br>。
    expect(normalizeCellLineBreaks("`a\nb")).toBe("`a<br>b");
    // 幂等：折成空格后再规范化不再变化。
    const collapsed = normalizeCellLineBreaks("`a\nb`");
    expect(normalizeCellLineBreaks(collapsed)).toBe(collapsed);
  });
});
