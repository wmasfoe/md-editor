import { describe, expect, it } from "vitest";
import { renderStaticHtml, renderStaticDocument, type StaticCustomRenderer } from "../src/index.ts";

describe("@md-editor/compiler renderStaticHtml", () => {
  it("renders basic Markdown elements with Inkpoint dimmed inline markers", () => {
    const md =
      "# Hello World\n\nThis is a **bold** and *italic* text with ~~strikethrough~~, `code`, and ==highlight==.";
    const result = renderStaticHtml(md);

    expect(result.title).toBe("Hello World");
    expect(result.html).toContain("<h1");
    expect(result.html).toContain("Hello World</h1>");
    expect(result.html).toContain('<span class="cm-md-marker cm-md-marker--bold">**</span>');
    expect(result.html).toContain('<strong class="cm-md-inline cm-md-bold">bold</strong>');
    expect(result.html).toContain('<span class="cm-md-marker cm-md-marker--italic">*</span>');
    expect(result.html).toContain('<em class="cm-md-inline cm-md-italic">italic</em>');
    expect(result.html).toContain(
      '<span class="cm-md-marker cm-md-marker--strikethrough">~~</span>',
    );
    expect(result.html).toContain(
      '<del class="cm-md-inline cm-md-strikethrough">strikethrough</del>',
    );
    expect(result.html).toContain('<span class="cm-md-marker cm-md-marker--inline-code">`</span>');
    expect(result.html).toContain('<code class="cm-md-inline cm-md-inline-code">code</code>');
    expect(result.html).toContain('<span class="cm-md-marker cm-md-marker--highlight">==</span>');
    expect(result.html).toContain('<mark class="cm-md-inline cm-md-highlight">highlight</mark>');
  });

  it("can disable syntax markers for clean HTML output", () => {
    const md = "**pure bold** and *pure italic*";
    const result = renderStaticHtml(md, { includeMarkers: false });
    expect(result.html).not.toContain("cm-md-marker");
    expect(result.html).toContain("<strong>pure bold</strong>");
    expect(result.html).toContain("<em>pure italic</em>");
  });

  it("renders GFM tables properly", () => {
    const tableMd = `
| Feature | Status |
| :--- | :--- |
| Table | Supported |
| Code | Highlighted |
`;
    const result = renderStaticHtml(tableMd);
    expect(result.html).toContain("<table");
    expect(result.html).toContain("<th");
    expect(result.html).toContain("Feature");
    expect(result.html).toContain("Status");
    expect(result.html).toContain("<td");
    expect(result.html).toContain("Supported");
  });

  it("renders GFM table rows per example 204: pads short rows and ignores excess cells", () => {
    const tableMd = ["| abc | def |", "| --- | --- |", "| bar |", "| bar | baz | boo |", ""].join(
      "\n",
    );
    const result = renderStaticHtml(tableMd, { includeMarkers: false });
    const table = result.html.match(/<table[\s\S]*?<\/table>/u)?.[0] ?? "";
    expect(table).not.toBe("");
    expect(table.match(/<th\b/gu)).toHaveLength(2);
    expect(table.match(/<td\b/gu)).toHaveLength(4);
    expect(table).not.toContain("boo");
    expect(table).toContain("<td>bar</td>");
    expect(table).toContain("<td>baz</td>");
    expect(table).toMatch(/<tr>\s*<td>bar<\/td>\s*<td><\/td>\s*<\/tr>/u);
  });

  it("keeps header/delimiter column-count mismatches as non-table", () => {
    for (const tableMd of [
      "| a | b |\n| --- |\n| 1 | 2 |",
      "| a |\n| --- | --- |\n| 1 | 2 |",
      "| a | b |\n| --- |\n| 1 | 2 | overflow |",
    ]) {
      const result = renderStaticHtml(tableMd, { includeMarkers: false });
      expect(result.html).not.toContain("<table");
    }
  });

  it("renders GFM task lists with disabled checkboxes without redundant [x] text or paragraph linebreaks", () => {
    const taskMd = `
- [x] Completed task with **bold** text
- [ ] Incomplete task
`;
    const result = renderStaticHtml(taskMd);
    expect(result.html).toContain('class="contains-task-list"');
    expect(result.html).toContain('class="task-list-item"');
    expect(result.html).toContain('<input type="checkbox" checked="" disabled="">');
    expect(result.html).toContain('<input type="checkbox" disabled="">');
    expect(result.html).toContain("Completed task with");
    expect(result.html).toContain("Incomplete task");
    // Ensure no raw [x] or [ ] tokens leaked into the output
    expect(result.html).not.toContain("[x]");
    expect(result.html).not.toContain("[ ]");
    // Ensure tight list items are rendered inline without breaking into <p> tags
    expect(result.html).not.toContain("<p>");
  });

  it("keeps empty GFM task items with a real separator as disabled checkboxes", () => {
    // 用户场景：在已有任务项末尾按 Enter，编辑器续出 `- [ ] `（尾部真实 ASCII 空格）后再保存。
    // GFM §5.3 以「列表项首段开头的标记 + 紧随空白」判定任务项，正文为空同样成立。
    const cases: { md: string; checked: boolean }[] = [
      { md: "- [ ] ", checked: false },
      { md: "- [x] ", checked: true },
      { md: "- [X] ", checked: true },
      { md: "- [ ]\t", checked: false },
      { md: "- [x] \n  continued", checked: true },
      { md: "- [x] 甲\n- [ ] ", checked: false },
      { md: "- [x] 甲\n- [x]\t", checked: true },
      { md: "12. [x] 甲\n13. [ ] ", checked: false },
      { md: "- [x] 甲\n\n- [ ] ", checked: false },
    ];

    for (const { md, checked } of cases) {
      const { html } = renderStaticHtml(md, { includeMarkers: false });
      const checkbox = checked
        ? '<input type="checkbox" checked="" disabled="">'
        : '<input type="checkbox" disabled="">';
      // 空任务项必须产出真正的禁用 checkbox，且不得把标记退化成正文文本
      expect(html, `case ${JSON.stringify(md)}`).toContain(checkbox);
      expect(html, `case ${JSON.stringify(md)}`).not.toContain("[ ]");
      expect(html, `case ${JSON.stringify(md)}`).not.toContain("[x]");
    }
  });

  it("leaves bare task markers without a separator as literal text", () => {
    // 没有分隔空白/tab 的裸标记不是任务项（GFM 要求标记后紧跟空白），保持既有行为
    const cases = ["- [ ]", "- [x]", "- [x]\n  continued", "- [ ]\u3000", "- [x]\u00a0"];

    for (const md of cases) {
      const { html } = renderStaticHtml(md, { includeMarkers: false });
      expect(html, `case ${JSON.stringify(md)}`).not.toContain('type="checkbox"');
    }
  });

  it("drops only the list item's own checkbox token in loose lists", () => {
    // 宽松列表：marked 把任务复选框作为首段 paragraph 的首个 inline 子节点，
    // 它与 ListItemToken.task/checked 渲染的受控 input 重复。只能跳过这一个真实
    // checkbox token，其后正文（第二个合法 `[x]`、行内代码、链接、图片、强调）必须原样保留。
    const cases: { md: string; text: string; keep?: string }[] = [
      { md: "- [x] 甲\n\n- [x] 乙", text: "甲乙" },
      { md: "- [ ] 甲\n\n- [ ] 乙", text: "甲乙" },
      // 第二个合法 `[x]` 是正文，必须留下；仅列表项自己的标记被剔除
      { md: "- [x] 甲\n\n- [x] [x]", text: "甲[x]" },
      { md: "- [x] 甲\n\n- [x] `c` [l](https://e.com)", text: "甲cl", keep: "<code>c</code>" },
      { md: "- [x] 甲\n\n- [x] ![i](a.png)", text: "甲", keep: '<img src="a.png" alt="i" />' },
      { md: "- [x] 甲\n\n- [x] ==h== **b**", text: "甲hb", keep: "<strong" },
    ];

    for (const { md, text, keep } of cases) {
      const { html } = renderStaticHtml(md, { includeMarkers: false });
      // 提取可见文本：每个任务项自己的标记不得作为正文重复出现
      const visible = html
        .replace(/<input\b[^>]*>/g, "")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, "");
      expect(visible, `case ${JSON.stringify(md)}`).toBe(text);
      // 需要保留的后续正文标记（存在时才断言，避免条件断言）
      expect(keep === undefined || html.includes(keep), `case ${JSON.stringify(md)}`).toBe(true);
    }
  });

  it("restores task markers nested under a parent item only with local evidence", () => {
    // 嵌套层的分隔空白在进入内层 list 词法器前已被 trim，只能靠外层 list 的局部证据恢复：
    // 最末行的尾分隔空白 + 沿末项下沉到同源行末项 + 尾部标记与原行相符。
    const cases: { md: string; checked: boolean }[] = [
      { md: "- 父项\n  - [ ] ", checked: false },
      { md: "- 父项\n  - [ ]\t", checked: false },
      { md: "- 父项\n  - [x] ", checked: true },
      { md: "- 父项\n  - [X]\t", checked: true },
      { md: "- 父项\n  - [ ] \n\n尾", checked: false },
      { md: "- 父\n    - 子\n      - [ ] ", checked: false },
    ];

    for (const { md, checked } of cases) {
      const { html } = renderStaticHtml(md, { includeMarkers: false });
      const checkbox = checked
        ? '<input type="checkbox" checked="" disabled="">'
        : '<input type="checkbox" disabled="">';
      expect(html, `case ${JSON.stringify(md)}`).toContain(checkbox);
      expect(html, `case ${JSON.stringify(md)}`).not.toContain("[ ]");
      expect(html, `case ${JSON.stringify(md)}`).not.toContain("[x]");
    }
  });

  it("does not turn neighbouring non-empty or separator-less items into tasks", () => {
    // 负例：同列表里已有任务、普通正文、引用链接紧邻空项时，不得误判或误剥。
    // marked 会在处理末项前 trim，并可能误剥前面的 `[x]`，因此这些形状必须逐个钉住。
    const cases: { md: string; html: string }[] = [
      { md: "- 父项\n  - [ ]", html: "<li>[ ]</li>" },
      { md: "- [x] 甲\n- [ ]", html: "<li>[ ]</li>" },
      { md: "- [x] 甲\n- 乙", html: "<li>乙</li>" },
      { md: "- [x]\n  continued", html: "[x]" },
      { md: "- [ ] \n  [参考](https://example.com)", html: '<a href="https://example.com">' },
      { md: "- [x] 甲\n- [ ] \n- 乙", html: "<li>乙</li>" },
    ];

    for (const { md, html } of cases) {
      const out = renderStaticHtml(md, { includeMarkers: false }).html;
      expect(out, `case ${JSON.stringify(md)}`).toContain(html);
    }
  });

  it("keeps task marker text inside the item body intact", () => {
    // 只消耗作为前缀的任务标志，不能把正文里的第二个 `[x]` 也剥掉
    const { html } = renderStaticHtml("- [x] [x]", { includeMarkers: false });
    expect(html).toContain('<input type="checkbox" checked="" disabled="">');
    expect(html).toContain("[x]</li>");

    const withCode = renderStaticHtml("- [x] `c` [l](https://e.com)", {
      includeMarkers: false,
    }).html;
    expect(withCode).toContain('<input type="checkbox" checked="" disabled="">');
    expect(withCode).toContain("<code>c</code>");
    expect(withCode).toContain('<a href="https://e.com">l</a>');
  });

  it("renders code blocks with syntax highlighting", () => {
    const codeMd = `\`\`\`rust
fn main() {
    println!("Hello Inkpoint");
}
\`\`\``;
    const result = renderStaticHtml(codeMd);
    expect(result.html).toContain('<pre><code class="hljs language-rust">');
    expect(result.html).toContain('class="hljs-keyword"');
    expect(result.html).toContain("fn");
  });

  it("renders danger/caution x-circle icons with evenodd so the X is cut out", () => {
    const result = renderStaticHtml("> [!CAUTION]\n> Stop.");
    expect(result.html).toContain('fill-rule="evenodd"');
    expect(result.html).toContain('class="cm-callout cm-callout--caution"');
  });

  it("renders GFM Alert callouts with SVG icons and default titles", () => {
    const calloutMd = `> [!NOTE]
> This is an important note for Inkpoint.`;
    const result = renderStaticHtml(calloutMd);
    expect(result.html).toContain('class="cm-callout cm-callout--note"');
    expect(result.html).toContain('class="cm-callout__title">Note</strong>');
    expect(result.html).toContain("<svg");
    expect(result.html).toContain("This is an important note for Inkpoint.");
  });

  it("renders Container Directives :::tip [custom title]", () => {
    const directiveMd = `:::tip Pro Tip
Make sure to drink water.
:::`;
    const result = renderStaticHtml(directiveMd);
    expect(result.html).toContain('class="cm-callout cm-callout--tip"');
    expect(result.html).toContain('class="cm-callout__title">Pro Tip</strong>');
    expect(result.html).toContain("Make sure to drink water.");
  });

  it("supports StaticCustomRenderer for intercepting AST output", () => {
    const md = "# Custom Heading\n\nParagraph text.";
    const customRenderer: StaticCustomRenderer = {
      heading: (token, next) => `<section class="custom-sec">${next()}</section>`,
      paragraph: (token) => `<p class="custom-lead">${token.text}</p>\n`,
    };

    const result = renderStaticHtml(md, { customRenderer });
    expect(result.html).toContain('<section class="custom-sec">');
    expect(result.html).toContain('<p class="custom-lead">Paragraph text.</p>');
  });

  it("extracts frontmatter at document offset 0", () => {
    const mdWithFm = `---
title: My Document
author: Inkpoint
---
# Main Content
Body here.`;
    const result = renderStaticHtml(mdWithFm);
    expect(result.frontmatterRaw).toBe("title: My Document\nauthor: Inkpoint");
    expect(result.title).toBe("Main Content");
    expect(result.html).not.toContain("author: Inkpoint");
    expect(result.html).toContain("Main Content</h1>");
  });

  it("handles empty document gracefully", () => {
    const result = renderStaticHtml("   \n\n  ");
    expect(result.html).toContain("空文档");
  });

  it("renders complete static document with inlined theme styles", () => {
    const md = "# Document Title\n\nSome text content.";
    const doc = renderStaticDocument(md);
    expect(doc).toContain("<!doctype html>");
    expect(doc).toContain('<html lang="en">');
    expect(doc).toContain("<title>Document Title</title>");
    expect(doc).toContain("--theme-bg: #ffffff;");
    expect(doc).toContain("@media (prefers-color-scheme: dark)");
    expect(doc).toContain('<div id="content">');
    expect(doc).toContain("Document Title</h1>");
  });

  it("preserves explicit language identifier like mermaid without auto-detection overwrite", () => {
    const mermaidMd = `\`\`\`mermaid
graph TD
  A --> B
\`\`\``;
    const result = renderStaticHtml(mermaidMd);
    expect(result.html).toContain('<pre><code class="hljs language-mermaid">');
    expect(result.html).toContain("graph TD");
    expect(result.html).toContain("A --&gt; B");
  });

  it("generates GitHub-compatible heading slugs and legacy alias targets for Chinese and punctuated titles", () => {
    const md = `## 一、 全景图：AI 短剧到底是怎么做出来的？\n\n## 二、 核心环节：短剧“洗稿”怎么操作？（视频扒稿 & 小说改编）`;
    const result = renderStaticHtml(md);

    // Primary ID should be GitHub standard slug (punctuation dropped, spaces to hyphens)
    expect(result.html).toContain('id="一-全景图ai-短剧到底是怎么做出来的"');
    // Legacy slug alias should also be present for backward compatibility
    expect(result.html).toContain('id="一-全景图-ai-短剧到底是怎么做出来的"');

    expect(result.html).toContain('id="二-核心环节短剧洗稿怎么操作视频扒稿-小说改编"');
    expect(result.html).toContain('id="二-核心环节-短剧-洗稿-怎么操作-视频扒稿-小说改编"');
  });

  it("includes client-side interactive anchor jump script in static document", () => {
    const md = `[Jump](#一-全景图ai-短剧到底是怎么做出来的)\n\n## 一、 全景图：AI 短剧到底是怎么做出来的？`;
    const doc = renderStaticDocument(md);
    expect(doc).toContain("resolveHeadingElement");
    expect(doc).toContain("scrollIntoView");
  });
});
