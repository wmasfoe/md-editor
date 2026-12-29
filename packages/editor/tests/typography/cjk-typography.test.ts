import { collectMdxExpressionRanges } from "../../src/markdown/mdx-expression-ranges.ts";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  mdxAutoModeFacet,
  mdxModeFacet,
  markdownRangeIndexField,
} from "../../src/markdown/range-index.ts";
import {
  buildCjkTypographyPlan,
  collectBareUrlRanges,
  collectCjkTypographyEdits,
  collectCjkTypographyProtectedRanges,
  inspectCjkTypographyPlan,
  type CjkTypographyPlan,
} from "../../src/typography/cjk-typography.ts";

function createState(
  doc: string,
  options: { readonly mdxMode?: boolean; readonly mdxAutoMode?: boolean } = {},
): EditorState {
  const diagnostics = new WysiwygDiagnostics();
  return EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      provideWysiwygDiagnostics(diagnostics),
      markdownRangeIndexField,
      options.mdxMode ? mdxModeFacet.of(true) : [],
      options.mdxAutoMode ? mdxAutoModeFacet.of(true) : [],
    ],
  });
}

/** 把整篇文档当选区，返回「应用后的全文」，便于断言最终文本。 */
function planWholeDocument(
  doc: string,
  options: { readonly mdxMode?: boolean; readonly mdxAutoMode?: boolean } = {},
) {
  const state = createState(doc, options);
  return buildCjkTypographyPlan({
    state,
    documentGeneration: 1,
    contentRevision: 1,
    target: { from: 0, to: doc.length },
  });
}

function expectPlanned(result: ReturnType<typeof buildCjkTypographyPlan>): CjkTypographyPlan {
  if (result.status !== "planned") {
    throw new Error(`expected a plan, got ${result.status}`);
  }
  return result.plan;
}

function applyEditsToDocument(source: string, plan: CjkTypographyPlan): string {
  let cursor = 0;
  let updated = "";
  for (const edit of plan.edits) {
    updated += source.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  return updated + source.slice(cursor);
}

describe("CJK typography: Han/Latin spacing", () => {
  it("inserts one space on both sides of Han/Latin boundaries", () => {
    const doc = "中文English混排";
    const plan = expectPlanned(planWholeDocument(doc));

    expect(plan.spacingCount).toBe(2);
    expect(plan.punctuationCount).toBe(0);
    expect(applyEditsToDocument(doc, plan)).toBe("中文 English 混排");
  });

  it("never duplicates an existing space or touches Han-only text", () => {
    const doc = "中文 English 混排，没有英文";
    const result = planWholeDocument(doc);
    expect(result).toEqual({ status: "no-changes" });
  });

  it("keeps digits and version numbers intact while spacing around them", () => {
    const doc = "版本v1.2.3发布";
    const plan = expectPlanned(planWholeDocument(doc));

    expect(plan.spacingCount).toBe(2);
    expect(applyEditsToDocument(doc, plan)).toBe("版本 v1.2.3 发布");
  });
});

describe("CJK typography: full-/half-width punctuation", () => {
  it("converts common half-width punctuation next to Han characters", () => {
    const doc = "注意,这里:要停一下!";
    const plan = expectPlanned(planWholeDocument(doc));

    expect(plan.punctuationCount).toBe(3);
    expect(applyEditsToDocument(doc, plan)).toBe("注意，这里：要停一下！");
  });

  it("converts parentheses that wrap Latin text inside Chinese prose", () => {
    const doc = "说明(see docs)结束";
    const plan = expectPlanned(planWholeDocument(doc));

    expect(applyEditsToDocument(doc, plan)).toBe("说明（see docs）结束");
  });

  it("keeps half-width punctuation in Latin-only runs", () => {
    const result = planWholeDocument("Note: keep a.md exact.");
    expect(result).toEqual({ status: "no-changes" });
  });

  it("keeps decimals, version numbers, file extensions and ellipses intact", () => {
    const doc = "圆周率3.14,文件a.md,等等...完";
    const plan = expectPlanned(planWholeDocument(doc));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toContain("3.14");
    expect(updated).toContain("a.md");
    expect(updated).toContain("...");
    expect(updated).toBe("圆周率 3.14，文件 a.md，等等...完");
  });

  it("does not break Markdown image/link syntax through punctuation conversion", () => {
    const doc = "看![图](a.png)和[链接](b.md)内容abc";
    const plan = expectPlanned(planWholeDocument(doc));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toBe("看![图](a.png)和[链接](b.md)内容 abc");
  });
});

describe("CJK typography: protected source spans", () => {
  it("skips fenced code blocks and inline code", () => {
    const doc = "正文abc\n\n```js\nconst 中文 = 1;\n```\n\n行内`中文code`结束";
    const plan = expectPlanned(planWholeDocument(doc));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toContain("```js\nconst 中文 = 1;\n```");
    expect(updated).toContain("`中文code`");
    expect(updated).toContain("正文 abc");
  });

  it("skips link destinations, image paths and bare URLs", () => {
    const doc = "正文abc\n\n见[说明](https://例子.com/a中文)与https://e.com/b裸链接\n";
    const plan = expectPlanned(planWholeDocument(doc));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toContain("正文 abc");
    expect(updated).toContain("(https://例子.com/a中文)");
    expect(updated).toContain("https://e.com/b裸链接");
  });

  it("keeps bare URLs with non-ASCII hosts intact, exactly like ASCII hosts", () => {
    // 语法树只给 ASCII 主机名产生 `URL` 节点；非 ASCII 主机由源码扫描兜底。
    // 两种主机名必须得到同一个结论：一个空格都不插进链接里。
    const cjkHost = "见https://例子.com/x中文abc结束";
    const asciiHost = "见https://example.com/x中文abc结束";

    expect(planWholeDocument(cjkHost)).toEqual({ status: "no-changes" });
    expect(planWholeDocument(asciiHost)).toEqual({ status: "no-changes" });
    expect(collectBareUrlRanges(cjkHost)).toEqual([
      { from: cjkHost.indexOf("https"), to: cjkHost.length },
    ]);
  });

  it("protects www- and ftp-style bare URLs whose host is not ASCII", () => {
    for (const doc of ["见www.例子.com/a中文abc结束", "见ftp://例子.com/a中文abc结束"]) {
      expect(planWholeDocument(doc)).toEqual({ status: "no-changes" });
    }
  });

  it("does not extend URL protection past a link destination the syntax already covers", () => {
    // 语法层已认得这段目的地（连非 ASCII 主机也认得），边界比源码扫描更准：`)` 之后的正文仍是正文。
    const doc = "见[说明](https://例子.com/a中文)与后面abc";
    const plan = expectPlanned(planWholeDocument(doc));

    expect(applyEditsToDocument(doc, plan)).toBe("见[说明](https://例子.com/a中文)与后面 abc");
  });

  it("still typesets prose on the lines after a protected bare URL", () => {
    const doc = "见https://例子.com/x中文abc结束\n\n正文abc";
    const plan = expectPlanned(planWholeDocument(doc));

    expect(applyEditsToDocument(doc, plan)).toBe("见https://例子.com/x中文abc结束\n\n正文 abc");
  });

  it("skips YAML frontmatter", () => {
    const doc = "---\ntitle: 中文Title\n---\n\n正文abc";
    const plan = expectPlanned(planWholeDocument(doc));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toContain("title: 中文Title");
    expect(updated).toContain("正文 abc");
  });

  it("skips HTML blocks and tags", () => {
    const doc = '<div class="中文">中文text</div>\n\n正文abc';
    const plan = expectPlanned(planWholeDocument(doc));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toContain('<div class="中文">');
    expect(updated).toContain("正文 abc");
  });

  it("skips MDX props but still typesets MDX children", () => {
    const doc = '<Callout title="中文Title">中文body</Callout>';
    const plan = expectPlanned(planWholeDocument(doc, { mdxMode: true }));
    const updated = applyEditsToDocument(doc, plan);

    expect(updated).toContain('title="中文Title"');
    expect(updated).toContain("中文 body");
  });

  it("skips MDX flow and inline expressions instead of spacing inside them", () => {
    const doc = '正文abc\n\n{fmt("中文abc")}\n\n行内文字{fmt("中文def")}结尾';
    const plan = expectPlanned(planWholeDocument(doc, { mdxMode: true }));
    const updated = applyEditsToDocument(doc, plan);

    // 花括号里是 JavaScript：补空格会把表达式改成另一个字符串。
    expect(updated).toContain('{fmt("中文abc")}');
    expect(updated).toContain('{fmt("中文def")}');
    // 表达式外的正文照常排版。
    expect(updated).toContain("正文 abc");
    expect(updated).toContain("行内文字");
  });

  it("restores plain Markdown brace semantics when auto MDX only has code samples", () => {
    const expression = '{fmt("中文abc")}';
    const doc = ["```", "<Callout/>", "```", "", "行内 `<Inline/>`", "", expression].join("\n");
    const state = createState(doc, { mdxAutoMode: true });
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    const protectedRanges = collectCjkTypographyProtectedRanges(state);
    expect(
      protectedRanges.some(
        (range) => range.from <= doc.indexOf(expression) && range.to >= doc.length,
      ),
    ).toBe(false);
    const plan = expectPlanned(planWholeDocument(doc, { mdxAutoMode: true }));
    // 非 MDX 模式下花括号是正文，排版不再把它当作受保护表达式。
    expect(applyEditsToDocument(doc, plan)).not.toBe(doc);
  });

  it("keeps real auto MDX expressions protected while ignoring code-only samples", () => {
    const expression = '{fmt("中文abc")}';
    const doc = ["<Callout/>", "", "`<Inline/>`", "", "正文abc", "", expression].join("\n");
    const state = createState(doc, { mdxAutoMode: true });
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
    const protectedRanges = collectCjkTypographyProtectedRanges(state);
    const expressionFrom = doc.indexOf(expression);
    expect(
      protectedRanges.some((range) => range.from <= expressionFrom && range.to >= doc.length),
    ).toBe(true);
    const plan = expectPlanned(planWholeDocument(doc, { mdxAutoMode: true }));
    const updated = applyEditsToDocument(doc, plan);
    expect(updated).toContain(expression);
    expect(updated).toContain("正文 abc");
  });

  it("keeps braces in a plain Markdown document as prose", () => {
    const doc = '{fmt("中文abc")}';
    const state = createState(doc);

    // 非 MDX 文档里花括号没有语法含义，不应把它们当成受保护范围。
    expect(collectMdxExpressionRanges(doc)).toEqual([{ from: 0, to: doc.length }]);
    expect(
      collectCjkTypographyProtectedRanges(state).some(
        (range) => range.from === 0 && range.to === doc.length,
      ),
    ).toBe(false);
  });

  it("scans expressions with nested braces, string literals and no closing brace", () => {
    const source = '{fmt({ text: "a}b中文c" })} 中文abc {unclosed 中文abc';
    const ranges = collectMdxExpressionRanges(source);

    // 字符串字面量里的 `}` 不算边界，嵌套花括号要一层层配对；未闭合的 `{` 不产生范围。
    const expression = '{fmt({ text: "a}b中文c" })}';
    expect(ranges).toEqual([{ from: 0, to: expression.length }]);
    expect(source.slice(0, expression.length)).toBe(expression);
  });

  it("reports every protected span as a real source range", () => {
    const doc = "正文\n\n```js\ncode\n```\n\n[a](b.md)\n";
    const state = createState(doc);
    const ranges = collectCjkTypographyProtectedRanges(state);

    const covered = (from: number, to: number) =>
      ranges.some((range) => range.from <= from && range.to >= to);
    expect(covered(doc.indexOf("```js"), doc.indexOf("```", doc.indexOf("```js") + 3) + 3)).toBe(
      true,
    );
    expect(covered(doc.indexOf("b.md"), doc.indexOf("b.md") + 4)).toBe(true);
  });

  it("leaves protected spans out of the edit list even when selecting only code", () => {
    const doc = "```js\n中文code\n```";
    const state = createState(doc);
    const protectedRanges = collectCjkTypographyProtectedRanges(state);
    expect(collectCjkTypographyEdits(doc, { from: 0, to: doc.length }, protectedRanges)).toEqual(
      [],
    );
  });
});

describe("CJK typography: selected source ranges only", () => {
  it("never edits outside the selection and requires both sides inside it", () => {
    const doc = "前abc中文def后";
    const state = createState(doc);
    const selected = "中文def";
    const from = doc.indexOf(selected);
    const plan = expectPlanned(
      buildCjkTypographyPlan({
        state,
        documentGeneration: 1,
        contentRevision: 1,
        target: { from, to: from + selected.length },
      }),
    );

    // 选区左边界外的 `abc` 与 `中` 之间不补空格；选区内部的 `文`/`d` 边界要补。
    expect(plan.original).toBe(selected);
    expect(plan.updated).toBe("中文 def");
    for (const edit of plan.edits) {
      expect(edit.from).toBeGreaterThanOrEqual(from);
      expect(edit.to).toBeLessThanOrEqual(from + selected.length);
    }
  });

  it("returns no-selection for an empty selection", () => {
    const state = createState("中文abc");
    expect(
      buildCjkTypographyPlan({
        state,
        documentGeneration: 1,
        contentRevision: 1,
        target: { from: 2, to: 2 },
      }),
    ).toEqual({ status: "no-selection" });
  });
});

describe("CJK typography: incomplete syntax coverage", () => {
  const versions = { documentGeneration: 1, contentRevision: 1 };
  const DOC = "中文abc";

  it("refuses to plan when the range index is missing", () => {
    // 没有范围索引 = frontmatter / 代码块 / MDX 元素都无从得知，不能出计划。
    const state = EditorState.create({ doc: DOC });
    expect(
      buildCjkTypographyPlan({ state, ...versions, target: { from: 0, to: state.doc.length } }),
    ).toEqual({ status: "coverage-incomplete" });
  });

  it("refuses to plan when the syntax tree has not covered the document yet", () => {
    // 有索引字段但没有解析器：树长 0 < 文档长 ⇒ 覆盖不完整，不拿半棵树猜受保护范围。
    const state = EditorState.create({ doc: DOC, extensions: [markdownRangeIndexField] });
    expect(
      buildCjkTypographyPlan({ state, ...versions, target: { from: 0, to: state.doc.length } }),
    ).toEqual({ status: "coverage-incomplete" });
  });
});

describe("CJK typography: stale previews", () => {
  const versions = { documentGeneration: 1, contentRevision: 1 };

  function planAt(doc: string, selection: { from: number; to: number }): CjkTypographyPlan {
    const state = createState(doc);
    return expectPlanned(buildCjkTypographyPlan({ state, ...versions, target: selection }));
  }

  it("accepts the plan while document and selection are unchanged", () => {
    const doc = "中文abc";
    const plan = planAt(doc, { from: 0, to: doc.length });
    const state = createState(doc);

    const inspection = inspectCjkTypographyPlan(
      state,
      { ...versions, selection: { from: 0, to: doc.length } },
      plan,
    );
    expect(inspection.check).toBe("fresh");
    expect(inspection.changes).toHaveLength(1);
  });

  it("rejects a plan whose document revision moved on", () => {
    const doc = "中文abc";
    const plan = planAt(doc, { from: 0, to: doc.length });
    const state = createState(doc);

    expect(
      inspectCjkTypographyPlan(
        state,
        { documentGeneration: 2, contentRevision: 2, selection: { from: 0, to: doc.length } },
        plan,
      ),
    ).toEqual({ check: "document-changed" });
  });

  it("rejects a plan when the selected text was replaced", () => {
    const doc = "中文abc";
    const plan = planAt(doc, { from: 0, to: doc.length });
    const edited = createState("中文abd");

    expect(
      inspectCjkTypographyPlan(
        edited,
        { ...versions, selection: { from: 0, to: doc.length } },
        plan,
      ).check,
    ).toBe("document-changed");
  });

  it("rejects a plan whose selection moved", () => {
    const doc = "中文abc";
    const plan = planAt(doc, { from: 0, to: doc.length });
    const state = createState(doc);

    expect(
      inspectCjkTypographyPlan(state, { ...versions, selection: { from: 0, to: 2 } }, plan).check,
    ).toBe("selection-changed");
  });
});
