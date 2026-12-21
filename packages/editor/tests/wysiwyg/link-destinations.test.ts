import { markdown } from "@codemirror/lang-markdown";
import { keymap } from "@codemirror/view";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import {
  linkInteractionExtension,
  openLinkTargetFacet,
  openLinkAtCursor,
} from "../../src/wysiwyg/view/link-interaction.ts";

interface DecorationView {
  readonly role: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly tagName: string | null;
  readonly href: string | null;
}

const DOCUMENT = [
  "www.example.com/a",
  "",
  "foo@example.com",
  "",
  "<z@example.com>",
  "",
  "https://example.com/a?x=1&amp;y=2",
  "",
  "<https://example.com/a?x=1&amp;y=2>",
  "",
  "mailto:foo@example.com",
  "",
  "xmpp:foo@example.com/res",
  "",
  "[显式](https://example.com/a?x=1&amp;y=2)",
  "",
  "[一次](https://example.com/a?x=1&amp;amp;y=2)",
  "",
  "[未知](https://example.com/a?x=1&unknown;&y=2)",
  "",
  "[转义](doc\\(1\\).md)",
  "",
  "[本地](./docs/a.md?x=1&amp;y=2#part)",
  "",
  "[锚点](#section)",
  "",
  "[空锚点](#)",
  "",
  "[编码](/a%20b%2Fc?q=%26amp%3B)",
  "",
  "[危险](&#106;avascript:alert(1))",
  "",
  "[控制](/a&#10;b)",
  "",
  "[引用][ref]",
  "",
  "[ref]: https://example.com/ref?x=1&amp;y=2",
].join("\n");

function createState(doc: string) {
  const diagnostics = new WysiwygDiagnostics();
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      provideWysiwygDiagnostics(diagnostics),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["links"]),
      wysiwygProjectionField,
      openLinkTargetFacet.of(() => {}),
      linkInteractionExtension,
    ],
  });
  return { state, diagnostics };
}

function linkLabels(state: EditorState): DecorationView[] {
  const labels: DecorationView[] = [];
  state
    .field(wysiwygProjectionField)
    .layoutDecorations.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.wysiwygRole !== "link-label") {
        return;
      }
      labels.push({
        role: String(value.spec.wysiwygRole),
        from,
        to,
        text: state.doc.sliceString(from, to),
        tagName: (value.spec.tagName as string | undefined) ?? null,
        href: (value.spec.attributes?.href as string | undefined) ?? null,
      });
    });
  return labels;
}

describe("链接投影与打开：同一按语法解析的目标", () => {
  it("DOM href 来自语法解析结果，危险/未知协议/控制字符 fail-closed", () => {
    const { state } = createState(DOCUMENT);
    expect(linkLabels(state).map(({ text, tagName, href }) => ({ text, tagName, href }))).toEqual([
      { text: "www.example.com/a", tagName: "a", href: "http://www.example.com/a" },
      { text: "foo@example.com", tagName: "a", href: "mailto:foo@example.com" },
      { text: "z@example.com", tagName: "a", href: "mailto:z@example.com" },
      {
        text: "https://example.com/a?x=1&amp;y=2",
        tagName: "a",
        href: "https://example.com/a?x=1&amp;y=2",
      },
      {
        text: "https://example.com/a?x=1&amp;y=2",
        tagName: "a",
        href: "https://example.com/a?x=1&amp;y=2",
      },
      { text: "mailto:foo@example.com", tagName: "a", href: "mailto:foo@example.com" },
      { text: "xmpp:foo@example.com/res", tagName: null, href: null },
      { text: "显式", tagName: "a", href: "https://example.com/a?x=1&y=2" },
      { text: "一次", tagName: "a", href: "https://example.com/a?x=1&amp;y=2" },
      {
        text: "未知",
        tagName: "a",
        href: "https://example.com/a?x=1&unknown;&y=2",
      },
      { text: "转义", tagName: "a", href: "doc(1).md" },
      { text: "本地", tagName: "a", href: "./docs/a.md?x=1&y=2#part" },
      { text: "锚点", tagName: "a", href: "#section" },
      { text: "空锚点", tagName: "a", href: "#" },
      { text: "编码", tagName: "a", href: "/a%20b%2Fc?q=%26amp%3B" },
      { text: "危险", tagName: null, href: null },
      { text: "控制", tagName: null, href: null },
      { text: "引用", tagName: "a", href: "https://example.com/ref?x=1&y=2" },
    ]);
    expect(state.doc.toString()).toBe(DOCUMENT);
    expect(
      state
        .facet(keymap)
        .flat()
        .some((binding) => binding.key === "Mod-Enter" || binding.mac === "Mod-Enter"),
    ).toBe(true);
  });

  it("打开命令对每个链接记录发送与投影 href 相同的目标，未通过安全校验时不打开", () => {
    const { state } = createState(DOCUMENT);
    expect(state.doc.toString()).toBe(DOCUMENT);
    const opened: string[] = [];
    // 用同一文档构建收集回调的状态，验证打开目标与展示 href 一致。
    const collecting = EditorState.create({
      doc: DOCUMENT,
      selection: EditorSelection.cursor(DOCUMENT.length),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
        provideWysiwygDiagnostics(new WysiwygDiagnostics()),
        editorModeField,
        markdownRangeIndexField,
        configureWysiwygProjectionFeatures(["links"]),
        wysiwygProjectionField,
        openLinkTargetFacet.of((url) => opened.push(url)),
        linkInteractionExtension,
      ],
    });

    const safeTargets = [
      ["www.example.com/a", "http://www.example.com/a"],
      ["foo@example.com", "mailto:foo@example.com"],
      ["z@example.com", "mailto:z@example.com"],
      ["https://example.com/a?x=1&amp;y=2", "https://example.com/a?x=1&amp;y=2"],
      ["mailto:foo@example.com", "mailto:foo@example.com"],
      ["显式", "https://example.com/a?x=1&y=2"],
      ["一次", "https://example.com/a?x=1&amp;y=2"],
      ["未知", "https://example.com/a?x=1&unknown;&y=2"],
      ["转义", "doc(1).md"],
      ["本地", "./docs/a.md?x=1&y=2#part"],
      ["锚点", "#section"],
      ["空锚点", "#"],
      ["编码", "/a%20b%2Fc?q=%26amp%3B"],
      ["引用", "https://example.com/ref?x=1&y=2"],
    ] as const;
    const unsafeTexts = ["xmpp:foo@example.com/res", "危险", "控制"] as const;
    const records = collecting
      .field(markdownRangeIndexField)
      .records.filter(
        (record) =>
          record.kind === "link" || record.kind === "autolink" || record.kind === "reference-link",
      );
    const contentOf = (record: (typeof records)[number]): string =>
      record.contentRange
        ? collecting.doc.sliceString(record.contentRange.from, record.contentRange.to)
        : "";
    const safeRecords = records.filter((record) =>
      safeTargets.some(([text]) => text === contentOf(record)),
    );
    const unsafeRecords = records.filter((record) =>
      unsafeTexts.some((text) => text === contentOf(record)),
    );
    expect(safeRecords).toHaveLength(15);
    expect(unsafeRecords).toHaveLength(3);
    expect(records).toHaveLength(18);

    for (const record of safeRecords) {
      const content = contentOf(record);
      const expectedHref = safeTargets.find(([text]) => text === content)?.[1];
      expect(expectedHref, `expected target for ${content}`).toBeDefined();
      const position = record.contentRange?.from ?? record.fullRange.from;
      const next = collecting.update({ selection: EditorSelection.cursor(position) }).state;
      const handled = openLinkAtCursor({
        state: next,
        dispatch() {
          throw new Error("open must not dispatch");
        },
      } as unknown as EditorView);
      expect(handled, `safe link ${content} must open`).toBe(true);
      expect(opened.at(-1), `opened target for ${content}`).toBe(expectedHref);
    }
    for (const record of unsafeRecords) {
      const content = contentOf(record);
      const position = record.contentRange?.from ?? record.fullRange.from;
      const next = collecting.update({ selection: EditorSelection.cursor(position) }).state;
      const handled = openLinkAtCursor({
        state: next,
        dispatch() {
          throw new Error("open must not dispatch");
        },
      } as unknown as EditorView);
      expect(handled, `unsafe link ${content} must not open`).toBe(false);
    }
    expect(opened).toEqual([
      "http://www.example.com/a",
      "mailto:foo@example.com",
      "mailto:z@example.com",
      "https://example.com/a?x=1&amp;y=2",
      "https://example.com/a?x=1&amp;y=2",
      "mailto:foo@example.com",
      "https://example.com/a?x=1&y=2",
      "https://example.com/a?x=1&amp;y=2",
      "https://example.com/a?x=1&unknown;&y=2",
      "doc(1).md",
      "./docs/a.md?x=1&y=2#part",
      "#section",
      "#",
      "/a%20b%2Fc?q=%26amp%3B",
      "https://example.com/ref?x=1&y=2",
    ]);
    expect(collecting.doc.toString()).toBe(DOCUMENT);
  });
});
