import { preloadOptionalModules } from "../../src/module-loader.ts";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField, mdxModeFacet } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import {
  HardBreakWidget,
  createLineBreakProjectionExtensions,
  lineBreakProjectionField,
} from "../../src/wysiwyg/projections/line-break-projection.ts";

interface DecorationInfo {
  readonly from: number;
  readonly to: number;
  readonly role: string;
  readonly widget: unknown;
}

function createState(
  doc: string,
  options: { readonly mdxMode?: boolean; readonly source?: boolean } = {},
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      editorModeField,
      createModeExtensions(options.source ? "source" : "wysiwyg"),
      markdownRangeIndexField,
      mdxModeFacet.of(options.mdxMode ?? false),
      createLineBreakProjectionExtensions(),
    ],
  });
}

function specs(set: DecorationSet, length: number): readonly DecorationInfo[] {
  const out: DecorationInfo[] = [];
  set.between(0, length, (from, to, value) => {
    out.push({
      from,
      to,
      role: String(value.spec.wysiwygRole ?? ""),
      widget: value.spec.widget,
    });
  });
  return out;
}

function inspect(
  doc: string,
  options: { readonly mdxMode?: boolean; readonly source?: boolean } = {},
) {
  const state = createState(doc, options);
  const projection = state.field(lineBreakProjectionField);
  return {
    state,
    decorations: specs(projection.decorations, state.doc.length),
    atomic: specs(projection.atomicRanges, state.doc.length),
  };
}

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("hard break display projection", () => {
  it("hides backslash and multi-space markers while keeping the physical newline", () => {
    const slash = inspect("甲\\\n乙");
    expect(slash.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden", widget: undefined },
    ]);
    expect(slash.atomic).toMatchObject([{ from: 1, to: 3 }]);

    const twoSpaces = inspect("甲  \n乙");
    expect(twoSpaces.decorations).toMatchObject([
      { from: 1, to: 3, role: "hard-break-marker-hidden", widget: undefined },
    ]);
    expect(twoSpaces.atomic).toMatchObject([{ from: 1, to: 4 }]);

    const fourSpaces = inspect("甲    \n乙");
    expect(fourSpaces.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-marker-hidden", widget: undefined },
    ]);
    expect(fourSpaces.atomic).toMatchObject([{ from: 1, to: 6 }]);
  });

  it("replaces inline <br> variants with a controlled widget", () => {
    for (const doc of ["甲<br>乙", "甲<BR />乙", "甲<br/>乙", '甲<br title="a>b">乙']) {
      const tagFrom = 1;
      const tagTo = doc.length - 1;
      const result = inspect(doc);
      expect(result.decorations).toHaveLength(1);
      const [deco] = result.decorations;
      expect(deco).toMatchObject({ from: tagFrom, to: tagTo, role: "hard-break-widget" });
      expect(deco?.widget).toBeInstanceOf(HardBreakWidget);
      expect(deco?.widget).toHaveProperty("lineBreaks", 1);
      expect(result.atomic).toMatchObject([{ from: tagFrom, to: tagTo }]);
    }
  });

  it("does not add an extra blank line when <br> meets a soft newline", () => {
    // 行尾 <br>：物理换行负责断行，只隐藏标签。
    const trailing = inspect("甲<br>\n乙");
    expect(trailing.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-tag-hidden", widget: undefined },
    ]);
    expect(trailing.atomic).toMatchObject([{ from: 1, to: 6 }]);

    // 行首 <br>：上一行换行负责断行，只隐藏标签。
    const leading = inspect("甲\n<br>乙");
    expect(leading.decorations).toMatchObject([
      { from: 2, to: 6, role: "hard-break-tag-hidden", widget: undefined },
    ]);
    expect(leading.atomic).toMatchObject([{ from: 1, to: 6 }]);

    // 独占一行：吞掉前一个物理换行，整体只留一次断行。
    const ownLine = inspect("甲\n<br>\n乙");
    expect(ownLine.decorations).toMatchObject([
      { from: 1, to: 6, role: "hard-break-tag-hidden", widget: undefined },
    ]);
    expect(ownLine.atomic).toMatchObject([{ from: 1, to: 7 }]);
  });

  it("hides a trailing <br> at document end without inventing content", () => {
    const trailingEnd = inspect("甲<br>");
    expect(trailingEnd.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-tag-hidden", widget: undefined },
    ]);
    expect(trailingEnd.atomic).toMatchObject([{ from: 1, to: 5 }]);
  });

  it("handles consecutive inline <br> tags", () => {
    const consecutive = inspect("甲<br><br>乙");
    expect(consecutive.decorations).toHaveLength(2);
    expect(consecutive.decorations[0]).toMatchObject({
      from: 1,
      to: 5,
      role: "hard-break-widget",
    });
    expect(consecutive.decorations[1]).toMatchObject({
      from: 5,
      to: 9,
      role: "hard-break-widget",
    });
  });

  it("leaves code, escapes, literal backslashes, soft breaks and non-br tags alone", () => {
    for (const doc of [
      "甲<brx>乙",
      "甲</br>乙",
      "甲\\<br>乙",
      "`甲<br>乙`",
      "```\n甲<br>乙\n```",
      "甲\\",
      "甲\\\n",
      "甲\\\\\n乙",
      "甲\n乙",
      "甲\\ \n乙",
      "甲  \n\n乙",
      "| A | B |\n|---|---|\n| 甲<br>乙 | C |",
    ]) {
      const result = inspect(doc);
      expect(result.decorations).toEqual([]);
      expect(result.atomic).toEqual([]);
    }
  });

  it("produces no decorations in source mode", () => {
    const result = inspect("甲<br>乙", { source: true });
    expect(result.decorations).toEqual([]);
    expect(result.atomic).toEqual([]);
  });

  it("prioritises legal br tags over MDX components in mdx mode", () => {
    const result = inspect("甲<BR />乙", { mdxMode: true });
    expect(result.state.field(markdownRangeIndexField).byKind("mdx-jsx")).toEqual([]);
    expect(result.decorations).toMatchObject([{ from: 1, to: 7, role: "hard-break-widget" }]);
  });
});
