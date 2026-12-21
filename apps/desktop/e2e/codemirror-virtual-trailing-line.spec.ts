import { expect, test, type Page } from "@playwright/test";

const USER_HTML_SNIPPET = [
  "但是，我们",
  "",
  "",
  "<head>",
  '    <meta charset="UTF-8" />',
  '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
  "    <title>Inkpoint</title>",
  "  </head>",
].join("\n");

async function openHarness(page: Page): Promise<void> {
  await page.goto("/?surface=codemirror-editor");
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics()))
    .toMatchObject({ rendererAccess: "available", cmEditorCount: 1 });
}

async function diagnostics(page: Page) {
  return page.evaluate(() => {
    const harness = window.__CODEMIRROR_EDITOR_E2E__;
    if (!harness) throw new Error("CodeMirror editor harness is unavailable.");
    return harness.getDiagnostics();
  });
}

async function replaceDocument(page: Page, markdown: string): Promise<void> {
  await page.evaluate((nextMarkdown) => {
    window.__CODEMIRROR_EDITOR_E2E__?.replaceDocument(nextMarkdown, "wysiwyg");
  }, markdown);
  await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(markdown);
}

async function readMarkdown(page: Page): Promise<string> {
  return (await diagnostics(page)).renderer?.markdown ?? "";
}

async function readSelection(page: Page): Promise<{ from: number; to: number }> {
  const renderer = (await diagnostics(page)).renderer;
  return {
    from: renderer?.selectionAnchor ?? -1,
    to: renderer?.selectionHead ?? -1,
  };
}

test.describe("Virtual Trailing Line E2E", () => {
  test("VTL-01: renders virtual line widget at bottom when HTML block ends document without blank line", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, USER_HTML_SNIPPET);

    // 验证 HTML 渲染块存在
    const widget = page.locator(".cm-md-html-block-widget");
    await expect(widget).toHaveCount(1);

    // 验证文末挂载了虚拟空行
    const virtualLine = page.locator(".cm-virtual-trailing-line");
    await expect(virtualLine).toHaveCount(1);
    await expect(virtualLine).toHaveAttribute("data-virtual-line", "true");

    // 验证底层文档完全零污染（0 字节增加）
    const diag = await diagnostics(page);
    expect(diag.renderer?.markdown).toBe(USER_HTML_SNIPPET);
  });

  test("VTL-02: does NOT render virtual line widget when document already has real trailing blank line", async ({
    page,
  }) => {
    await openHarness(page);
    // 末尾带双换行，形成真实的空行
    const withBlankLine = `${USER_HTML_SNIPPET}\n\n`;
    await replaceDocument(page, withBlankLine);

    const widget = page.locator(".cm-md-html-block-widget");
    await expect(widget).toHaveCount(1);

    // 文档末尾已有真实空行，绝不渲染虚拟空行
    const virtualLine = page.locator(".cm-virtual-trailing-line");
    await expect(virtualLine).toHaveCount(0);
  });

  test("VTL-03: pressing Enter on selected atom at EOF exits atom and creates new paragraph", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, USER_HTML_SNIPPET);

    const widget = page.locator(".cm-md-html-block-widget");
    await widget.click();
    await expect(widget).toHaveAttribute("aria-selected", "true");

    // 按回车键：退出原子组件并在下方开辟新行
    await page.keyboard.press("Enter");
    await expect(widget).toHaveAttribute("aria-selected", "false");

    // 输入正文
    await page.keyboard.type("这是新开的一行");

    // 验证 markdown 成功在 HTML 块下方以空行隔离追加新正文
    const expected = `${USER_HTML_SNIPPET}\n\n这是新开的一行`;
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(expected);
  });

  test("VTL-04: clicking virtual trailing line activates caret and typing materializes text", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, USER_HTML_SNIPPET);

    const virtualLine = page.locator(".cm-virtual-trailing-line");
    await expect(virtualLine).toHaveCount(1);

    // 单击虚拟空行
    await virtualLine.click();
    await expect(virtualLine).toHaveClass(/cm-virtual-trailing-line--active/);

    // 键入文本
    await page.keyboard.type("点击虚拟行后输入");

    // 验证即时物化为真实文档行
    const expected = `${USER_HTML_SNIPPET}\n\n点击虚拟行后输入`;
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(expected);
  });

  test("VTL-05: clicking the padding below the virtual line activates that line", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, USER_HTML_SNIPPET);

    const virtualLine = page.locator(".cm-virtual-trailing-line");
    await expect(virtualLine).toHaveCount(1);
    await clickBelow(page, virtualLine);

    await expect(virtualLine).toHaveClass(/cm-virtual-trailing-line--active/);
    const diag = await diagnostics(page);
    expect(diag.renderer?.markdown).toBe(USER_HTML_SNIPPET);
    expect(diag.renderer?.selectionHead).toBe(USER_HTML_SNIPPET.length);
  });

  test("VTL-06: clicking the padding below a real last line places the caret on that line", async ({
    page,
  }) => {
    await openHarness(page);
    const withBlankLine = `${USER_HTML_SNIPPET}\n\n`;
    await replaceDocument(page, withBlankLine);
    await expect(page.locator(".cm-virtual-trailing-line")).toHaveCount(0);

    const content = page.locator(".cm-content");
    await clickBelow(page, content.locator(".cm-line").last());

    const diag = await diagnostics(page);
    expect(diag.renderer?.markdown).toBe(withBlankLine);
    expect(diag.renderer?.selectionHead).toBe(withBlankLine.length);
  });

  test("VTL-07: arrow-down off a terminal table parks the caret on the virtual line, typing appends below the table", async ({
    page,
  }) => {
    await openHarness(page);
    const table = ["## 标题", "", "| a | b |", "| --- | --- |", "| 1 | 2 |", ""].join("\n");
    await replaceDocument(page, table);

    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(0, 0));
    // 标题 → 空行 → 整表原子选中 → 离开整表：3 次 ArrowDown。
    for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowDown");

    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);
    expect((await diagnostics(page)).renderer?.markdown).toBe(table);

    await page.keyboard.type("x");

    // 正文成为表格下方的独立段落，而不是被吞进表格的新行。
    await expect(page.locator(".cm-md-table-widget tbody tr")).toHaveCount(1);
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(`${table}\nx`);
  });

  test("VTL-08: Enter, Backspace and Delete on the virtual line leave the file byte-identical", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, USER_HTML_SNIPPET);
    await page.locator(".cm-virtual-trailing-line").click();
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);

    await page.keyboard.press("Enter");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");

    expect((await diagnostics(page)).renderer?.markdown).toBe(USER_HTML_SNIPPET);
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);
  });

  test("VTL-09: Escape out of a comment at the end of the document does not trap the caret", async ({
    page,
  }) => {
    await openHarness(page);
    const doc = "Before\n\n<!-- note -->";
    await replaceDocument(page, doc);
    await page.evaluate(
      (pos) => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(pos, pos),
      doc.indexOf("note"),
    );

    await page.keyboard.press("Escape");
    // 注释不是需要虚拟空行的块：文末没有虚拟行，也就不该有被它吞掉的按键。
    await expect(page.locator(".cm-virtual-trailing-line")).toHaveCount(0);
    expect((await diagnostics(page)).renderer?.selectionHead).toBe(doc.length);

    await page.keyboard.press("Enter");
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(`${doc}\n`);
  });

  test("VTL-10: pasting rich HTML onto the virtual line lands as Markdown below the block", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, USER_HTML_SNIPPET);
    await page.locator(".cm-virtual-trailing-line").click();
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);

    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "Title");
      data.setData("text/html", "<h2>Title</h2><ul><li>one</li><li>two</li></ul>");
      document
        .querySelector(".cm-content")
        ?.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
        );
    });

    await expect
      .poll(async () => (await diagnostics(page)).renderer?.markdown ?? "")
      .toContain(`${USER_HTML_SNIPPET}\n\n## Title`);
    expect((await diagnostics(page)).renderer?.markdown).not.toContain("<h2>");
  });

  // 块下方只能有一个可落脚的空行：要么是虚拟行（文档没有空行），要么是文档自己的空行（已有空行）。
  // 回归：虚拟行曾是普通 widget，CM6 在文末另补一个空 .cm-line，用户看到两个空行。
  for (const [label, doc, expectVirtual] of [
    ["表格，无尾随换行", "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |", true],
    ["表格，1 个尾随换行", "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n", true],
    [
      "表格，2 个尾随换行（文档自带空行）",
      "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n",
      false,
    ],
    ["分割线，1 个尾随换行", "开头\n\n---\n", true],
  ] as const) {
    test(`VTL-11: exactly one landing row below the terminal block - ${label}`, async ({
      page,
    }) => {
      await openHarness(page);
      await replaceDocument(page, doc);
      await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(0, 0));

      const { blockFound, below } = await page.evaluate(() => {
        const kids = Array.from(document.querySelectorAll<HTMLElement>(".cm-content > *"));
        const at = kids.findIndex((el) => /cm-md-(table|thematic-break)-widget/.test(el.className));
        return {
          blockFound: at >= 0,
          // 找不到块时返回空数组：不能 slice(at + 1)，at 为 -1 时会拿到全部子节点。
          below:
            at < 0
              ? []
              : kids.slice(at + 1).map((el) => ({
                  virtual: el.classList.contains("cm-virtual-trailing-line"),
                  empty: (el.textContent ?? "") === "",
                  height: Math.round(el.getBoundingClientRect().height),
                })),
        };
      });
      // 先确认块存在。widget 类名改了就在这里失败，而不是以“长度不为 1”误导排查。
      expect(blockFound).toBe(true);

      if (expectVirtual) {
        // 只有虚拟行这一行，不能再多一个空 .cm-line。
        expect(below).toHaveLength(1);
        expect(below[0].virtual).toBe(true);
      } else {
        // 文档自带空行：没有虚拟行，落脚行就是文档里的空行。
        expect(below.some((row) => row.virtual)).toBe(false);
        expect(below.length).toBeGreaterThan(0);
        expect(below.every((row) => row.empty)).toBe(true);
      }
      // 无论哪种，保存内容都和打开时一字不差。
      expect((await diagnostics(page)).renderer?.markdown).toBe(doc);
    });
  }

  // 光标到达文末的每一条路径，键入都必须成为块下方的独立段落：不进块、不写到块前面。
  // 回归两种失败：
  // 1. 虚拟行只在点击 / ArrowDown 时点亮，Cmd/Ctrl+End 后键入会并进块（表格多出一行）；
  // 2. 虚拟行用零长度 replace 吃掉 CM6 合成的文末空行后，文末没有文本行，
  //    Cmd/Ctrl+End 后键入会写到块的前面。
  const TERMINAL_DOCS = [
    ["表格，无尾随换行", "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"],
    ["表格，1 个尾随换行", "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n"],
    ["分割线，1 个尾随换行", "开头\n\n---\n"],
    ["HTML，1 个尾随换行", "开头\n\n<div>HTML</div>\n"],
    ["Frontmatter，无尾随换行", "---\ntitle: demo\n---"],
  ] as const;
  const ARRIVALS = [
    "Cmd/Ctrl+End",
    "Cmd/Ctrl+ArrowDown",
    "程序化设置选区",
    "撤销一次物化",
  ] as const;

  for (const [label, doc] of TERMINAL_DOCS) {
    for (const arrival of ARRIVALS) {
      test(`VTL-12: typing after reaching the end via ${arrival} lands below the block - ${label}`, async ({
        page,
      }) => {
        // CM6 上游把文末绑定写成 `{ mac: "Cmd-ArrowDown", run: cursorDocEnd }` —— 即
        // `Cmd/Ctrl+ArrowDown` 只在 darwin 上是“到文末”，Linux/Windows 的文末是 `Ctrl+End`，
        // 已由上面的 `Cmd/Ctrl+End` 用例覆盖。这里显式 skip 而不是换成 `Control+End`，
        // 否则同一路径会用误导性的用例名再跑一遍。
        test.skip(
          arrival === "Cmd/Ctrl+ArrowDown" && process.platform !== "darwin",
          "Cmd+ArrowDown 是 CM6 的 macOS 专属文末绑定；非 macOS 文末路径已由 Cmd/Ctrl+End 用例覆盖",
        );

        await openHarness(page);
        await replaceDocument(page, doc);
        await page.locator(".cm-content").focus();
        await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(1, 1));

        if (arrival === "Cmd/Ctrl+End") {
          await page.keyboard.press("ControlOrMeta+End");
        } else if (arrival === "Cmd/Ctrl+ArrowDown") {
          await page.keyboard.press("ControlOrMeta+ArrowDown");
        } else if (arrival === "程序化设置选区") {
          await page.evaluate(
            (end) => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(end, end),
            doc.length,
          );
        } else {
          await page.locator(".cm-virtual-trailing-line").click();
          await page.keyboard.type("X");
          await page.keyboard.press("ControlOrMeta+z");
          await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(doc);
        }

        await expect
          .poll(async () => (await diagnostics(page)).renderer?.selectionHead)
          .toBe(doc.length);
        await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);

        await page.keyboard.type("Q");
        // 块与正文之间留一个空行：无尾随换行补 \n\n，有 1 个补 \n。
        const separator = doc.endsWith("\n") ? "\n" : "\n\n";
        await expect
          .poll(async () => (await diagnostics(page)).renderer?.markdown)
          .toBe(`${doc}${separator}Q`);
      });
    }
  }

  test("VTL-13: Escape on the virtual line does not drop the next keystroke into the table", async ({
    page,
  }) => {
    await openHarness(page);
    const doc = "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    await replaceDocument(page, doc);
    await page.locator(".cm-virtual-trailing-line").click();
    await page.keyboard.press("Escape");
    // 光标没离开虚拟行，虚拟行就保持激活。
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);
    await page.keyboard.type("Q");
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(`${doc}\nQ`);
    await expect(page.locator(".cm-md-table-widget tbody tr")).toHaveCount(1);
  });

  // 回归：引用/列表行末两次 Enter 退出块后，光标落在文末真实空行上。
  // 虚拟行的 no-op 键位不得吞掉 Enter/Backspace（否则「回车和删除都没反应」），
  // ArrowLeft 也不得把上方引用整块选中（否则紧接着的删除键删掉整段引用）。
  test("VTL-15: Enter, Backspace and ArrowLeft keep working on the real empty line after a terminal quote", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, "");
    await page.locator(".cm-content").click();
    await page.keyboard.type("> text");
    expect(await readMarkdown(page)).toBe("> text");

    await page.keyboard.press("Enter");
    expect(await readMarkdown(page)).toBe("> text\n>\n> ");
    await page.keyboard.press("Enter");
    await expect.poll(() => readMarkdown(page)).toBe("> text\n\n");
    await expect.poll(() => readSelection(page)).toEqual({ from: 8, to: 8 });

    // 文末真实空行：Enter 再开一行，Backspace 删回。
    await page.keyboard.press("Enter");
    await expect.poll(() => readMarkdown(page)).toBe("> text\n\n\n");
    await expect.poll(() => readSelection(page)).toEqual({ from: 9, to: 9 });
    await page.keyboard.press("Backspace");
    await expect.poll(() => readMarkdown(page)).toBe("> text\n\n");
    await expect.poll(() => readSelection(page)).toEqual({ from: 8, to: 8 });

    // ArrowLeft 回到引用行尾（空光标），不得整块选中引用。
    await page.keyboard.press("ArrowLeft");
    const selection = await page.evaluate(() => {
      const renderer = window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer;
      return { from: renderer?.selectionAnchor ?? -1, to: renderer?.selectionHead ?? -1 };
    });
    expect(selection).toEqual({ from: 6, to: 6 });
    // 引用行尾的 Backspace 是原生删字符（不是被吞掉、也不是删 marker）。
    await page.keyboard.press("Backspace");
    await expect.poll(() => readMarkdown(page)).toBe("> tex\n\n");
  });

  test("VTL-15b: quote, unordered list and task exit keep navigation, restore and typing exact", async ({
    page,
  }) => {
    await openHarness(page);
    const cases = [
      { label: "quote", source: "> 甲" },
      { label: "unordered list", source: "- 甲" },
      { label: "task list", source: "- [ ] 甲" },
    ] as const;
    for (const { source } of cases) {
      const contentEnd = source.length;
      const newParagraphStart = contentEnd + 2;
      const startAtContentEnd = async () => {
        await replaceDocument(page, source);
        await page.locator(".cm-content").click();
        await page.evaluate((position) => {
          window.__CODEMIRROR_EDITOR_E2E__?.setSelection(position, position);
        }, contentEnd);
        await expect
          .poll(() => readSelection(page))
          .toEqual({
            from: contentEnd,
            to: contentEnd,
          });
      };

      await startAtContentEnd();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: newParagraphStart,
          to: newParagraphStart,
        });

      // 连续 Enter 多一行，再 Backspace 精确还原退出段落与光标。
      await page.keyboard.press("Enter");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n\n`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: newParagraphStart + 1,
          to: newParagraphStart + 1,
        });
      await page.keyboard.press("Backspace");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: newParagraphStart,
          to: newParagraphStart,
        });

      // 左键一步跳过分隔空行到内容末，右键一步回到新段开头；后续键入落在新段。
      await page.keyboard.press("ArrowLeft");
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: contentEnd,
          to: contentEnd,
        });
      await page.keyboard.press("ArrowRight");
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: newParagraphStart,
          to: newParagraphStart,
        });
      await page.keyboard.type("乙");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n乙`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: newParagraphStart + 1,
          to: newParagraphStart + 1,
        });

      // 重置后验证左键回内容末再键入中：文字落在原容器内容行，不吞字、不误删空行。
      await startAtContentEnd();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n`);
      await page.keyboard.press("ArrowLeft");
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: contentEnd,
          to: contentEnd,
        });
      await page.keyboard.type("中");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}中\n\n`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: contentEnd + 1,
          to: contentEnd + 1,
        });

      // 退出后再多按一次 Enter：刻意多出的空行可停靠、可编辑，不会落入容器或吞字。
      await startAtContentEnd();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n\n`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: contentEnd + 3,
          to: contentEnd + 3,
        });
      await page.keyboard.press("ArrowLeft");
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: contentEnd + 2,
          to: contentEnd + 2,
        });
      await page.keyboard.type("丙");
      await expect.poll(() => readMarkdown(page)).toBe(`${source}\n\n丙\n`);
      await expect
        .poll(() => readSelection(page))
        .toEqual({
          from: contentEnd + 3,
          to: contentEnd + 3,
        });
    }
  });

  // 回归：光标在虚拟行上时 WYSIWYG → 源码 → WYSIWYG 原路切回，激活态必须恢复，
  // 否则键入直接落进文末块里（引用 lazy continuation / HTML 块内容 / 表格新行）。
  test("VTL-18: mode round-trip re-arms the virtual line so typing lands below the block", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, "> text\n");
    await page.locator(".cm-content").click();
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(7, 7));
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);

    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setMode("source"));
    await expect.poll(async () => (await diagnostics(page)).renderer?.mode).toBe("source");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setMode("wysiwyg"));
    await expect.poll(async () => (await diagnostics(page)).renderer?.mode).toBe("wysiwyg");
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);

    await page.keyboard.type("Q");
    await expect.poll(() => readMarkdown(page)).toBe("> text\n\nQ");
  });

  // 回归：文末引用/列表**没有**尾随换行时，点击落脚行点亮虚拟行后，
  // ArrowLeft 也不得整块选中容器（否则下一键删掉整段）。
  test("VTL-17: ArrowLeft on an armed virtual line without trailing newline does not select the whole quote", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, "> text");
    // 与 placeCaretAtDocumentEnd 同路径：点击文末留白点亮虚拟行。
    await page.locator(".cm-virtual-trailing-line").click();
    await expect(page.locator(".cm-virtual-trailing-line--active")).toHaveCount(1);

    await page.keyboard.press("ArrowLeft");
    const selection = await page.evaluate(() => {
      const renderer = window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer;
      return { from: renderer?.selectionAnchor ?? -1, to: renderer?.selectionHead ?? -1 };
    });
    expect(selection).not.toEqual({ from: 0, to: 6 });
    expect(selection.from).toBe(selection.to);
    expect(await readMarkdown(page)).toBe("> text");

    // 紧接着的 Backspace 只删光标前一个字符（光标在内容行内第 5 偏移），
    // 不删整段：文档从 "> text" 变成 "> tet"，而不是 ""。
    await page.keyboard.press("Backspace");
    expect(await readMarkdown(page)).toBe("> tet");
  });

  // 回归：引用行末 IME 组字。旧实现里块 marker 的保护范围在组字首字母插入后
  // 被 map 扩到组字文本上，第二次 compositionupdate 被 change-protection 拒绝，
  // 表现为中文输入法只能上屏第一个字母、候选词不再更新。
  test("VTL-16: IME composition on an empty quote line keeps updating through candidate changes", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, "");
    await page.locator(".cm-content").click();
    await page.keyboard.type("> ");
    expect(await readMarkdown(page)).toBe("> ");

    const client = await page.context().newCDPSession(page);
    const compose = (text: string) =>
      client.send("Input.imeSetComposition", {
        text,
        selectionStart: 0,
        selectionEnd: text.length,
      });
    await compose("z");
    await expect.poll(() => readMarkdown(page)).toBe("> z");
    await compose("这是");
    await expect.poll(() => readMarkdown(page)).toBe("> 这是");
    await compose("这是S");
    await expect.poll(() => readMarkdown(page)).toBe("> 这是S");
    await client.detach();
  });

  test("VTL-14: the caret is drawn inside the virtual line", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
    await page.locator(".cm-content").focus();
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(1, 1));
    await page.keyboard.press("ControlOrMeta+End");

    // 光标层在下一帧（requestMeasure）才重绘，立即读会拿到旧位置；轮询到稳定为止。
    await expect
      .poll(() =>
        page.evaluate(() => {
          const line = document.querySelector(".cm-virtual-trailing-line")?.getBoundingClientRect();
          const cursors = Array.from(document.querySelectorAll(".cm-cursor-primary")).map((el) =>
            el.getBoundingClientRect(),
          );
          if (!line || cursors.length !== 1) return `line=${!!line} cursors=${cursors.length}`;
          // 只画一个光标，且落在虚拟行的垂直范围内（允许 2px 取整误差）。
          const inside = cursors[0].top >= line.top - 2 && cursors[0].bottom <= line.bottom + 2;
          return inside
            ? "inside"
            : `cursor ${cursors[0].top}-${cursors[0].bottom} line ${line.top}-${line.bottom}`;
        }),
      )
      .toBe("inside");
  });
});

async function clickBelow(page: Page, anchor: ReturnType<Page["locator"]>): Promise<void> {
  await anchor.scrollIntoViewIfNeeded();
  const anchorBox = await anchor.boundingBox();
  const scrollerBox = await page.locator(".cm-scroller").boundingBox();
  if (!anchorBox || !scrollerBox) {
    throw new Error("editor geometry is unavailable");
  }
  const y = Math.min(anchorBox.y + anchorBox.height + 28, scrollerBox.y + scrollerBox.height - 6);
  if (y <= anchorBox.y + anchorBox.height) {
    throw new Error("no visible padding below the last line");
  }
  await page.mouse.click(anchorBox.x + Math.min(anchorBox.width / 2, 120), y);
}
