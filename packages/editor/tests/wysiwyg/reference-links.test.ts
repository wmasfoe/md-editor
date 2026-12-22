import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type SelectionRange,
  type TransactionSpec,
} from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { of as referenceOf } from "../../src/markdown/reference-definition-sync.ts";
import { normalizeReferenceDestination } from "../../src/markdown/reference-definitions.ts";
import {
  buildMarkdownRangeIndex,
  markdownRangeIndexField,
  type MarkdownRangeIndex,
} from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { linkDestinationFromRecord } from "../../src/wysiwyg/view/link-interaction.ts";

interface DecorationView {
  readonly role: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly tagName: string | null;
  readonly href: string | null;
  readonly recordId: string;
}

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(doc.length),
) {
  const diagnostics = new WysiwygDiagnostics();
  const state = EditorState.create({
    doc,
    selection,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      provideWysiwygDiagnostics(diagnostics),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["links", "images", "thematic-breaks", "inline-styles"]),
      wysiwygProjectionField,
    ],
  });
  return { state, diagnostics };
}

function decorationView(state: EditorState): DecorationView[] {
  const decorations: DecorationView[] = [];
  const set = state.field(wysiwygProjectionField).layoutDecorations;
  set.between(0, state.doc.length, (from, to, value) => {
    decorations.push({
      role: String(value.spec.wysiwygRole ?? ""),
      from,
      to,
      text: state.doc.sliceString(from, to),
      tagName: (value.spec.tagName as string | undefined) ?? null,
      href: (value.spec.attributes?.href as string | undefined) ?? null,
      recordId: String(value.spec.wysiwygRecordId ?? ""),
    });
  });
  return decorations;
}

function linkLabels(state: EditorState) {
  return decorationView(state)
    .filter((item) => item.role === "link-label")
    .map((item) => ({ text: item.text, href: item.href, tagName: item.tagName }));
}

function referenceSnapshot(index: MarkdownRangeIndex) {
  const reference = referenceOf(index);
  return {
    definitions: [...reference.definitions.entries()].map(([label, entry]) => [
      label,
      entry.destination,
      entry.sourceRange.from,
      entry.sourceRange.to,
    ]),
    shortcutCandidates: reference.shortcutCandidates.map((candidate) => [
      candidate.label,
      candidate.sourceRange.from,
      candidate.sourceRange.to,
    ]),
    signature: reference.signature,
    links: index
      .byKind("reference-link")
      .map((record) => [record.fullRange.from, record.fullRange.to]),
  };
}

function oracleSnapshot(state: EditorState) {
  const index = buildMarkdownRangeIndex(state.doc.toString(), syntaxTree(state));
  return referenceSnapshot(index);
}

function apply(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state;
}

describe("引用式链接：完整 / 折叠 / 简写共用文档级定义索引", () => {
  it("展示标签文字并挂上定义目的地，标记在非激活态折叠", () => {
    const doc = '[查看][r]、[r][]、[r]\n\n[r]: /doc "说明"\n\n结束';
    const { state } = createState(doc);
    const index = state.field(markdownRangeIndexField);
    expect(index.byKind("reference-link")).toHaveLength(3);
    expect(linkLabels(state)).toEqual([
      { text: "查看", href: "/doc", tagName: "a" },
      { text: "r", href: "/doc", tagName: "a" },
      { text: "r", href: "/doc", tagName: "a" },
    ]);
    for (const record of index.byKind("reference-link")) {
      const own = decorationView(state).filter((item) => item.recordId === record.id);
      expect(own.filter((item) => item.role === "link-prefix-hidden")).toHaveLength(1);
      expect(own.filter((item) => item.role === "link-suffix-hidden")).toHaveLength(1);
      expect(own.filter((item) => item.role === "link-label")).toHaveLength(1);
    }
  });

  it("大小写与空白归一命中定义，首个定义优先，尖括号目的地正确剥离", () => {
    const doc = [
      "[查看][A   b]、[a b][]、[A B]、[甲][示例]",
      "",
      "[a b]: /first",
      "",
      "[A   b]: /second",
      "",
      '[示例]: <https://example.org/guide> "说明"',
      "",
      "结束",
    ].join("\n");
    const { state } = createState(doc);
    expect(linkLabels(state)).toEqual([
      { text: "查看", href: "/first", tagName: "a" },
      { text: "a b", href: "/first", tagName: "a" },
      { text: "A B", href: "/first", tagName: "a" },
      { text: "甲", href: "https://example.org/guide", tagName: "a" },
    ]);
  });

  it("定义目标单次反转义/实体解码后用于展示 href 与实际打开目标", () => {
    const doc = [
      "[查看][r]、[甲][示例]、[p]",
      "",
      '[r]: /doc?x=1&amp;y=2 "标题 &amp; 说明"',
      "",
      "[示例]: <notes/hello world.md>",
      "",
      "[p]: doc\\(1\\).md",
      "",
    ].join("\n");
    const { state } = createState(doc);
    expect(linkLabels(state)).toEqual([
      { text: "查看", href: "/doc?x=1&y=2", tagName: "a" },
      { text: "甲", href: "notes/hello world.md", tagName: "a" },
      { text: "p", href: "doc(1).md", tagName: "a" },
    ]);
    const records = state.field(markdownRangeIndexField).byKind("reference-link");
    expect(records.map((record) => linkDestinationFromRecord(record, state.doc, state))).toEqual([
      "/doc?x=1&y=2",
      "notes/hello world.md",
      "doc(1).md",
    ]);
    expect(state.doc.toString()).toBe(doc);
    // 仅单次解码：`&amp;amp;` 解码为 `&amp;`，不再二次解码成 `&`。
    const twice = createState("[q]\n\n[q]: /a&amp;amp;b\n");
    expect(linkLabels(twice.state)).toEqual([{ text: "q", href: "/a&amp;b", tagName: "a" }]);
  });

  it("解码后的协议与控制字符仍过安全白名单：被拦截地址不激活且不改指他处", () => {
    const controlSamples: readonly (readonly [string, string, string])[] = [
      ["c01", "&#1;", "\u0001"],
      ["c0a", "&#x0a;", "\n"],
      ["c1f", "&#x1F;", "\u001F"],
      ["c7f", "&#x7F;", "\u007F"],
      ["c80", "&#x80;", "\u0080"],
      ["c83", "&#x83;", "\u0083"],
      ["c85", "&#x85;", "\u0085"],
      ["c91", "&#x91;", "\u0091"],
      ["c9f", "&#x9F;", "\u009F"],
    ];
    const unsafe = createState(
      [
        "[bad]、[ctl]",
        ...controlSamples.map(([label]) => `、[${label}]`),
        "",
        "[bad]: &#106;avascript:alert(1)",
        "",
        "[ctl]: /a&#10;b",
        ...controlSamples.map(([label, entity]) => `\n[${label}]: /a${entity}b`),
        "",
      ].join("\n"),
    );
    const labels = linkLabels(unsafe.state);
    expect(labels.slice(0, 2)).toEqual([
      { text: "bad", href: null, tagName: null },
      { text: "ctl", href: null, tagName: null },
    ]);
    for (const [label, entity, character] of controlSamples) {
      // 解码器保留控制字符（与 compiler 一致），不能偷偷换成 U+FFFD 指向别的地址。
      expect(normalizeReferenceDestination(`/a${entity}b`)).toBe(`/a${character}b`);
      // 安全白名单必须拦截：无 href、无 <a>。
      expect(labels.find((entry) => entry.text === label)).toEqual({
        text: label,
        href: null,
        tagName: null,
      });
    }
    const records = unsafe.state.field(markdownRangeIndexField).byKind("reference-link");
    expect(
      records.map((record) => linkDestinationFromRecord(record, unsafe.state.doc, unsafe.state)),
    ).toEqual([
      "javascript:alert(1)",
      "/a\nb",
      ...controlSamples.map(([, , character]) => `/a${character}b`),
    ]);
    for (const item of decorationView(unsafe.state).filter(
      (entry) => entry.role === "link-label",
    )) {
      expect(item.tagName).toBeNull();
      expect(item.href).toBeNull();
    }
  });

  it("合法非控制 Unicode 码点（含 NBSP / 行分隔 / 非字符）保留码点而非替换字符", () => {
    const doc =
      "[nbsp]、[ls]、[nonchar]\n\n[nbsp]: https://example.org/f&#xA0;b\n\n[ls]: https://example.org/f&#x2028;b\n\n[nonchar]: https://example.org/f&#xFDD0;b\n";
    const { state } = createState(doc);
    expect(linkLabels(state)).toEqual([
      { text: "nbsp", href: "https://example.org/f\u00A0b", tagName: "a" },
      { text: "ls", href: "https://example.org/f\u2028b", tagName: "a" },
      { text: "nonchar", href: "https://example.org/f\uFDD0b", tagName: "a" },
    ]);
    const records = state.field(markdownRangeIndexField).byKind("reference-link");
    expect(records.map((record) => linkDestinationFromRecord(record, state.doc, state))).toEqual(
      linkLabels(state).map((item) => item.href),
    );
  });

  it("激活态保留就地编辑：光标移入链接后显示源码、移出后恢复标签", () => {
    const doc = '[查看][r]、[r][]、[r]\n\n[r]: /doc "说明"\n';
    const { state } = createState(doc);
    const index = state.field(markdownRangeIndexField);
    const first = index.byKind("reference-link")[0];
    expect(decorationView(state).some((item) => item.recordId === first.id)).toBe(true);

    const active = state.update({
      selection: EditorSelection.cursor(first.contentRange!.from + 1),
    }).state;
    expect(decorationView(active).some((item) => item.recordId === first.id)).toBe(false);
    expect(linkLabels(active)).toEqual([
      { text: "r", href: "/doc", tagName: "a" },
      { text: "r", href: "/doc", tagName: "a" },
    ]);
    expect(active.doc.toString()).toBe(doc);

    const restored = active.update({
      selection: EditorSelection.cursor(doc.length),
    }).state;
    expect(linkLabels(restored)).toEqual([
      { text: "查看", href: "/doc", tagName: "a" },
      { text: "r", href: "/doc", tagName: "a" },
      { text: "r", href: "/doc", tagName: "a" },
    ]);
    expect(restored.doc.toString()).toBe(doc);
  });

  it("未定义简写 / 缺少定义 / 转义 / 代码 / 脚注 / 任务 / 图片都不会变成可点伪链接", () => {
    const plainCases = [
      "[未定义]、[1]",
      "`[r]` 与 \\[r]\n\n[r]: /doc",
      "[^r]\n\n[^r]: 注释\n\n[r]: /doc",
      "- [ ] 任务\n- [x] 完成\n\n[r]: /doc",
      "![r]\n\n[r]: /doc",
      "[仅文字]\n\n~~~\n[仅文字]: /test\n~~~",
    ];
    for (const doc of plainCases) {
      const { state } = createState(doc);
      const index = state.field(markdownRangeIndexField);
      expect(index.byKind("reference-link")).toHaveLength(0);
      expect(linkLabels(state)).toEqual([]);
    }

    const missingDoc = "[查看][未注册]\n\n[其他]: /doc";
    const { state } = createState(missingDoc);
    const records = state.field(markdownRangeIndexField).byKind("reference-link");
    expect(records).toHaveLength(1);
    expect(linkDestinationFromRecord(records[0], state.doc, state)).toBeNull();
    expect(linkLabels(state)).toEqual([]);
    expect(decorationView(state).filter((item) => item.recordId === records[0].id)).toEqual([]);
  });
});

describe("引用定义增删改时远处链接增量重算", () => {
  it("文末新增 / 修改 / 删除定义立即更新远处完整、折叠、简写链接，且不全量重建索引", () => {
    const filler = Array.from({ length: 30 }, (_, i) => `正文段落 ${i}。`).join("\n\n");
    const head = "[查看][r]、[r][]、[r]\n\n";
    const { state: initial, diagnostics } = createState(`${head}${filler}\n\n结束\n`);
    expect(linkLabels(initial)).toEqual([]);
    // 完整/折叠引用在缺少定义时仍有记录但无任何链接装饰；简写 `[r]` 尚无记录。
    expect(initial.field(markdownRangeIndexField).byKind("reference-link")).toHaveLength(2);

    const definition = '[r]: /old "说明"';
    let state = apply(initial, {
      changes: { from: initial.doc.length, insert: `\n${definition}` },
    });
    expect(linkLabels(state)).toEqual([
      { text: "查看", href: "/old", tagName: "a" },
      { text: "r", href: "/old", tagName: "a" },
      { text: "r", href: "/old", tagName: "a" },
    ]);
    expect(referenceSnapshot(state.field(markdownRangeIndexField))).toEqual(oracleSnapshot(state));
    expect(diagnostics.snapshot().fullIndexBuildCount).toBe(1);
    expect(diagnostics.snapshot().dirtyBlockRebuildCount).toBeGreaterThan(0);
    expect(diagnostics.snapshot().lastDirtyBlockRanges.length).toBeLessThanOrEqual(3);

    const oldStart = state.doc.toString().indexOf("/old");
    state = apply(state, { changes: { from: oldStart, to: oldStart + 4, insert: "/new" } });
    expect(linkLabels(state)).toEqual([
      { text: "查看", href: "/new", tagName: "a" },
      { text: "r", href: "/new", tagName: "a" },
      { text: "r", href: "/new", tagName: "a" },
    ]);
    expect(referenceSnapshot(state.field(markdownRangeIndexField))).toEqual(oracleSnapshot(state));
    expect(diagnostics.snapshot().fullIndexBuildCount).toBe(1);

    const defStart = state.doc.toString().indexOf("[r]: /new");
    state = apply(state, {
      changes: { from: defStart, to: state.doc.length, insert: "" },
    });
    expect(linkLabels(state)).toEqual([]);
    expect(state.field(markdownRangeIndexField).byKind("reference-link")).toHaveLength(2);
    expect(referenceSnapshot(state.field(markdownRangeIndexField))).toEqual(oracleSnapshot(state));
    expect(diagnostics.snapshot().fullIndexBuildCount).toBe(1);
  });

  it("首个定义被删后回落到下一个同名定义并刷新目的地", () => {
    const doc = "[r]\n\n[r]: /first\n[r]: /second\n";
    const { state: initial } = createState(doc);
    expect(linkLabels(initial)).toEqual([{ text: "r", href: "/first", tagName: "a" }]);

    const firstDefStart = initial.doc.toString().indexOf("[r]: /first");
    const next = apply(initial, {
      changes: { from: firstDefStart, to: firstDefStart + "[r]: /first\n".length, insert: "" },
    });
    expect(linkLabels(next)).toEqual([{ text: "r", href: "/second", tagName: "a" }]);
    expect(referenceSnapshot(next.field(markdownRangeIndexField))).toEqual(oracleSnapshot(next));
  });
});
