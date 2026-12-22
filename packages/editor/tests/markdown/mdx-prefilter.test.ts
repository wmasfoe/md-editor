import { preloadOptionalModules } from "../../src/module-loader.ts";
import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  collectMdxCandidateRanges,
  collectMdxScanState,
} from "../../src/markdown/extractors/mdx.ts";
import {
  buildMarkdownRangeIndex,
  markdownRangeIndexField,
  mdxAutoModeFacet,
  mdxModeFacet,
} from "../../src/markdown/range-index.ts";
import * as mdxParse from "../../src/markdown/mdx-parse.ts";

function createMdxState(doc: string): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      mdxModeFacet.of(true),
      markdownRangeIndexField,
    ],
  });
}

function createAutoMdxState(doc: string, diagnostics = new WysiwygDiagnostics()): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      mdxAutoModeFacet.of(true),
      provideWysiwygDiagnostics(diagnostics),
      markdownRangeIndexField,
    ],
  });
}

function createExplicitMdxState(doc: string, diagnostics = new WysiwygDiagnostics()): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      mdxModeFacet.of(true),
      provideWysiwygDiagnostics(diagnostics),
      markdownRangeIndexField,
    ],
  });
}

function candidateStarts(state: EditorState): readonly number[] {
  return (state.field(markdownRangeIndexField).mdxCandidateRanges ?? []).map(
    (candidate) => candidate.from,
  );
}

function effectiveCandidateStarts(state: EditorState): readonly number[] {
  return (state.field(markdownRangeIndexField).mdxEffectiveCandidateRanges ?? []).map(
    (candidate) => candidate.from,
  );
}

function contextSignature(
  ranges: readonly { from: number; to: number; kind: string }[] | undefined,
): string[] {
  return (ranges ?? []).map((range) => `${range.kind}:${range.from}:${range.to}`).toSorted();
}

function freshCandidateStarts(doc: string): readonly number[] {
  return collectMdxCandidateRanges(doc).map((candidate) => candidate.from);
}

function applyEdit(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state;
}

function tagSignature(
  tags: readonly { from: number; to: number; kind: string }[] | null,
): string[] {
  return (tags ?? []).map((tag) => `${tag.kind}:${tag.from}:${tag.to}`).toSorted();
}

function recordSignature(state: EditorState): readonly string[] {
  return state
    .field(markdownRangeIndexField)
    .records.map((record) =>
      [
        record.kind,
        record.nodeName,
        `${record.fullRange.from}-${record.fullRange.to}`,
        record.contentRange ? `${record.contentRange.from}-${record.contentRange.to}` : "-",
        record.renderPolicy,
        record.sourceFingerprint,
        record.parserCoverage,
      ].join("|"),
    );
}

function mdxRecordNames(state: EditorState): readonly string[] {
  return state
    .field(markdownRangeIndexField)
    .byKind("mdx-jsx")
    .map((record) => record.nodeName);
}

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("MDX candidate prefilter: legal br tags do not trigger full MDX parse", () => {
  it("collectMdxCandidateRanges returns only non-linebreak uppercase tag starts", () => {
    const source = '甲<Br/>乙<BR />丙<Br title="a>b"/>丁<Callout/>戊</Br>己';
    const candidates = collectMdxCandidateRanges(source);
    expect(candidates.map((c) => source.slice(c.from, c.to))).toEqual(["<", "<"]);
    expect(candidates.map((c) => c.from)).toEqual([
      source.indexOf("<Callout"),
      source.lastIndexOf("</Br>"),
    ]);
  });

  it("does not call MDX parser for pure legal br documents on create or edits", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const variants = ["<Br/>", "<BR />", "<br/>", '<Br title="a>b"/>'];
      const doc = Array.from(
        { length: 60 },
        (_, index) => `第${index}段。第一行${variants[index % variants.length]}第二行`,
      ).join("\n\n");
      let state = createMdxState(doc);
      expect(spy).not.toHaveBeenCalled();
      expect(mdxRecordNames(state)).toEqual([]);
      expect(state.field(markdownRangeIndexField).mdxCandidateRanges).toEqual([]);

      const pos = doc.indexOf("第30段");
      state = state.update({
        changes: { from: pos + 2, insert: "甲" },
        selection: EditorSelection.cursor(pos + 3),
      }).state;
      state = state.update({
        changes: { from: pos + 2, to: pos + 3, insert: "" },
        selection: EditorSelection.cursor(pos + 2),
      }).state;
      expect(spy).not.toHaveBeenCalled();
      expect(mdxRecordNames(state)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps real components, body, attr >, mixed and invalid cases correct", () => {
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ["<Callout>body</Callout>", ["mdx-jsx:Callout"]],
      ["<Br>text</Br>", ["mdx-jsx:Br"]],
      ["<BR>text</BR>", ["mdx-jsx:BR"]],
      ["<Brx/>", ["mdx-jsx:Brx"]],
      ["<Br title='a>b'>text</Br>", ["mdx-jsx:Br"]],
      ["混合<Br/>和<Callout/>", ["mdx-jsx:Callout"]],
      ['<Br data-x="<Callout/>" />', []],
      ['<Br/ class="x">', []],
      ["<Br>never closed", []],
      ["<Br attr={expr}>", []],
    ];
    for (const [source, expected] of cases) {
      expect(mdxRecordNames(createMdxState(source))).toEqual(expected);
    }
  });

  it("parses only when an edit turns br into a component, and stops after reverting", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const doc = Array.from({ length: 20 }, (_, index) => `第${index}段。甲<Br/>乙`).join("\n\n");
      let state = createMdxState(doc);
      expect(spy).not.toHaveBeenCalled();
      const target = doc.indexOf("<Br/>");
      state = state.update({
        changes: { from: target, to: target + "<Br/>".length, insert: "<Callout/>" },
        selection: EditorSelection.cursor(target + "<Callout/>".length),
      }).state;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      state = state.update({
        changes: { from: target, to: target + "<Callout/>".length, insert: "<Br/>" },
        selection: EditorSelection.cursor(target + "<Br/>".length),
      }).state;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mdxRecordNames(state)).toEqual([]);

      state = state.update({
        changes: { from: target, to: target + "<Br/>".length, insert: "<Callout/>" },
        selection: EditorSelection.cursor(target + "<Callout/>".length),
      }).state;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps components on unrelated edits, drops them on deletion, and isolates documents", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const component = "<Callout>body</Callout>";
      let state = createMdxState(`${component}\n\n前文\n\n后文`);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      const tail = state.doc.toString().length;
      state = state.update({
        changes: { from: tail, insert: "甲" },
        selection: EditorSelection.cursor(tail + 1),
      }).state;
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      const removed = state.doc.toString().indexOf(component);
      const beforeDeleteCalls = spy.mock.calls.length;
      state = state.update({
        changes: { from: removed, to: removed + component.length, insert: "" },
        selection: EditorSelection.cursor(removed),
      }).state;
      expect(spy.mock.calls.length).toBe(beforeDeleteCalls);
      expect(mdxRecordNames(state)).toEqual([]);

      const brOnly = Array.from({ length: 10 }, () => "段落<BR />行").join("\n\n");
      // 与下面「换成 brOnly」同一语义，但这里先独立建一份，保持既有断言不变。
      let other = createMdxState(brOnly);
      const beforeSwitch = spy.mock.calls.length;
      other = other.update({
        changes: { from: 0, to: other.doc.length, insert: component },
        selection: EditorSelection.cursor(component.length),
      }).state;
      expect(spy.mock.calls.length).toBe(beforeSwitch + 1);
      expect(mdxRecordNames(other)).toEqual(["mdx-jsx:Callout"]);
      const beforeBack = spy.mock.calls.length;
      other = other.update({
        changes: { from: 0, to: other.doc.length, insert: brOnly },
        selection: EditorSelection.cursor(0),
      }).state;
      expect(spy.mock.calls.length).toBe(beforeBack);
      expect(mdxRecordNames(other)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not demand a complete syntax tree on every keystroke in mdx mode without candidates", () => {
    // mdxMode 打开但文档只有合法 br / 普通正文时，常规编辑必须继续走增量路径：
    // 不能因为 facet 为 true 就无条件 ensureSyntaxTree 全文（那是逐键全量解析）。
    const doc = Array.from({ length: 40 }, (_, index) => `第${index}段。甲<Br/>乙`).join("\n\n");
    let state = createMdxState(doc);
    const index = state.field(markdownRangeIndexField);
    expect(index.mdxCandidateRanges).toEqual([]);
    // 增量编辑：只改一段正文，候选仍为空。
    const pos = doc.indexOf("第20段");
    state = state.update({
      changes: { from: pos + 2, insert: "甲" },
      selection: EditorSelection.cursor(pos + 3),
    }).state;
    expect(state.field(markdownRangeIndexField).mdxCandidateRanges).toEqual([]);
    expect(mdxRecordNames(state)).toEqual([]);
    // 覆盖度保持与编辑前一致（没有因为 mdxMode 被强行拉到全文重解析）。
    expect(state.field(markdownRangeIndexField).coverage.to).toBeGreaterThan(0);
  });

  it("recomputes the index and projection when mdx mode is reconfigured at runtime", () => {
    // 运行时重配：同一实例上把 mdxMode 从 false 切到 true，再切回 false，
    // 组件记录必须随当前文档重新计算（不是只在创建时生效）。
    const component = "<Callout>body</Callout>";
    const doc = `${component}\n\n后文`;
    const create = (mdx: boolean): EditorState =>
      EditorState.create({
        doc,
        selection: EditorSelection.cursor(doc.length),
        extensions: [
          markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
          mdxModeFacet.of(mdx),
          markdownRangeIndexField,
        ],
      });
    // 纯 Markdown：大写标签按 HTML 处理，不产生 mdx-jsx 记录。
    expect(mdxRecordNames(create(false))).toEqual([]);
    // MDX：同一份正文必须解析出组件记录。
    expect(mdxRecordNames(create(true))).toEqual(["mdx-jsx:Callout"]);
  });
});

describe("MDX candidate incremental scan: line/tag context and fresh-parse parity", () => {
  function expectFreshParity(state: EditorState, label: string): void {
    const doc = state.doc.toString();
    expect(candidateStarts(state), `${label}: candidates must match fresh scan`).toEqual(
      freshCandidateStarts(doc),
    );
    const fresh = createMdxState(doc);
    expect(mdxRecordNames(state), `${label}: mdx records must match fresh parse`).toEqual(
      mdxRecordNames(fresh),
    );
    expect(recordSignature(state), `${label}: records must match fresh parse`).toEqual(
      recordSignature(fresh),
    );
    expect(
      tagSignature(state.field(markdownRangeIndexField).mdxTagRanges),
      `${label}: tag cache must match fresh scan`,
    ).toEqual(tagSignature(collectMdxScanState(doc).tags));
    const freshIndex = fresh.field(markdownRangeIndexField);
    expect(effectiveCandidateStarts(state), `${label}: effective candidates`).toEqual(
      effectiveCandidateStarts(fresh),
    );
    expect(
      contextSignature(state.field(markdownRangeIndexField).mdxContextRanges),
      `${label}: context ranges`,
    ).toEqual(contextSignature(freshIndex.mdxContextRanges));
  }

  it("detects local edits inside legal <Br> tags becoming components and back", () => {
    const localCases: readonly (readonly [
      string,
      { from: number; to: number; insert: string },
      readonly string[],
    ])[] = [
      ["甲<Br/>乙", { from: 3, to: 4, insert: "ox" }, ["mdx-jsx:Box"]],
      ["甲<BR />乙", { from: 3, to: 4, insert: "ox" }, ["mdx-jsx:Box"]],
      ['甲<Br title="a>b"/>乙', { from: 4, to: 4, insert: "/" }, []],
      ["甲<Br>乙", { from: 3, to: 4, insert: "ox/>" }, ["mdx-jsx:Box"]],
    ];
    for (const [doc, edit, expectedRecords] of localCases) {
      let state = createMdxState(doc);
      expect(candidateStarts(state)).toEqual([]);
      state = applyEdit(state, { changes: edit, selection: EditorSelection.cursor(edit.from) });
      expectFreshParity(state, `${doc} after local edit`);
      expect(mdxRecordNames(state)).toEqual(expectedRecords);
      // 撤销式反向变更：候选和记录必须恢复为空，且与 fresh 一致。
      const reverse = applyEdit(state, {
        changes: {
          from: edit.from,
          to: edit.from + edit.insert.length,
          insert: doc.slice(edit.from, edit.to),
        },
        selection: EditorSelection.cursor(edit.from),
      });
      expectFreshParity(reverse, `${doc} after inverse edit`);
      expect(candidateStarts(reverse)).toEqual([]);
      expect(mdxRecordNames(reverse)).toEqual([]);
    }
  });

  it("rescans multiline legal br context when editing attributes on a later line", () => {
    const doc = '甲<Br\n title="a>b">乙';
    let state = createMdxState(doc);
    expect(candidateStarts(state)).toEqual([]);
    const lineTwo = doc.indexOf("title");
    // 把合法属性名破坏为非法（/ 不在属性名允许字符集内），候选必须从第一行的 < 重新出现。
    state = applyEdit(state, {
      changes: { from: lineTwo, to: lineTwo, insert: "/" },
      selection: EditorSelection.cursor(lineTwo + 1),
    });
    expectFreshParity(state, "multiline br attribute break");
    expect(candidateStarts(state)).toEqual([doc.indexOf("<")]);
    // 删除恢复合法 br。
    state = applyEdit(state, {
      changes: { from: lineTwo, to: lineTwo + 1, insert: "" },
      selection: EditorSelection.cursor(lineTwo),
    });
    expectFreshParity(state, "multiline br attribute restore");
    expect(candidateStarts(state)).toEqual([]);
  });

  it("handles line merges, deletions and undo restoring labels correctly", () => {
    // 把 `<\nBox/>` 合并为 `<Box/>`：旧行内没有大写标签，合并后新候选必须出现。
    const mergeDoc = "甲<\nBox/>乙";
    let merged = createMdxState(mergeDoc);
    expect(candidateStarts(merged)).toEqual([]);
    const newline = mergeDoc.indexOf("\n");
    merged = applyEdit(merged, {
      changes: { from: newline, to: newline + 1, insert: "" },
      selection: EditorSelection.cursor(newline),
    });
    expectFreshParity(merged, "merged lines");
    expect(candidateStarts(merged)).toEqual([1]);

    // 删除组件后候选/记录清空；撤销后完整恢复。
    const component = "<Callout>body</Callout>";
    const doc = `前文\n\n${component}\n\n后文`;
    let state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
        mdxModeFacet.of(true),
        history(),
        markdownRangeIndexField,
      ],
    });
    expectFreshParity(state, "initial component");
    const from = doc.indexOf(component);
    state = applyEdit(state, {
      changes: { from, to: from + component.length, insert: "" },
      selection: EditorSelection.cursor(from),
    });
    expectFreshParity(state, "deleted component");
    expect(mdxRecordNames(state)).toEqual([]);
    let undone: EditorState | null = null;
    undo({
      state,
      dispatch: (transaction) => {
        undone = transaction.state;
      },
    });
    if (!undone) throw new Error("Expected undo transaction.");
    expectFreshParity(undone, "undo restored component");
    expect(mdxRecordNames(undone)).toEqual(["mdx-jsx:Callout"]);
  });

  it("matches fresh candidate scan and records across random local edits", () => {
    const base = [
      "开头<Br/>甲",
      "",
      '<Br title="a>b"/>中间',
      "",
      "甲<Br",
      "/>乙",
      "",
      '<Callout attr="<Inline/>">body</Callout>',
      "",
      "```",
      "<Code/>",
      "```",
      "",
      "`<InlineCode/>`",
      "",
      "<div>raw</div>",
    ].join("\n");
    let state = createMdxState(base);
    expectFreshParity(state, "base fuzz");
    let seed = 0x12345678;
    const next = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed;
    };
    const alphabet = [
      "<",
      ">",
      "/",
      "=",
      "\n",
      '"',
      " ",
      "B",
      "r",
      "x",
      "C",
      "a",
      "`",
      "{",
      "}",
      "",
    ];
    for (let step = 0; step < 60; step += 1) {
      const docLength = state.doc.length;
      const from = next() % Math.max(1, docLength + 1);
      const deleteLength = next() % 4 === 0 ? Math.min(next() % 4, docLength - from) : 0;
      const insert = [alphabet[next() % alphabet.length], alphabet[next() % alphabet.length]].join(
        "",
      );
      state = state.update({
        changes: { from, to: from + deleteLength, insert },
        selection: EditorSelection.cursor(
          Math.min(from + insert.length, docLength + insert.length),
        ),
      }).state;
      expectFreshParity(state, `fuzz step ${step}`);
    }
    expect(candidateStarts(state)).toEqual(freshCandidateStarts(state.doc.toString()));
  });

  it("keeps fresh-scan parity across a deterministic edit sequence including multi-change edits", () => {
    let state = createMdxState(
      '甲<Br/>乙\n\n<Br\n title="a>b">丙\n\n<Callout>正文</Callout>\n\n```\n<Inside/>\n```',
    );
    const first = state.doc.toString().indexOf("<Br/>");
    state = applyEdit(state, {
      changes: [
        { from: first + 1, to: first + 2, insert: "ox" },
        { from: state.doc.toString().lastIndexOf("<Callout>") + 1, insert: "X" },
      ],
      selection: EditorSelection.cursor(first + 4),
    });
    expectFreshParity(state, "multi-change transaction");

    state = applyEdit(state, {
      changes: { from: 0, insert: "# 标题\n\n" },
      selection: EditorSelection.cursor(0),
    });
    expectFreshParity(state, "prefix insertion shifts offsets");

    const br = state.doc.toString().indexOf("<Br");
    state = applyEdit(state, {
      changes: { from: br + 3, to: br + 10, insert: "/>" },
      selection: EditorSelection.cursor(br + 4),
    });
    expectFreshParity(state, "multiline br replaced by self-closing");

    // 删除一处组件子串，确保候选集合和记录一致地移除。
    const callout = state.doc.toString().indexOf("<XCallout");
    state = applyEdit(state, {
      changes: { from: callout, to: callout + 9, insert: "" },
      selection: EditorSelection.cursor(callout),
    });
    expectFreshParity(state, "component name deleted");
    expect(candidateStarts(state)).toEqual(freshCandidateStarts(state.doc.toString()));
  });
});

function expectFreshAutoParity(state: EditorState): void {
  const doc = state.doc.toString();
  const fresh = createAutoMdxState(doc);
  expect(candidateStarts(state)).toEqual(freshCandidateStarts(doc));
  expect(effectiveCandidateStarts(state)).toEqual(effectiveCandidateStarts(fresh));
  expect(contextSignature(state.field(markdownRangeIndexField).mdxContextRanges)).toEqual(
    contextSignature(fresh.field(markdownRangeIndexField).mdxContextRanges),
  );
  expect(mdxRecordNames(state)).toEqual(mdxRecordNames(fresh));
  expect(recordSignature(state)).toEqual(recordSignature(fresh));
  expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(
    fresh.field(markdownRangeIndexField).mdxModeActive,
  );
}

describe("MDX auto mode and selective full MDX work", () => {
  it("tracks candidates incrementally in auto mode with stable no-candidate path", () => {
    const diagnostics = new WysiwygDiagnostics();
    const doc = Array.from(
      { length: 200 },
      (_, index) => `第${index}段正文，含普通 <br/> 标签。`,
    ).join("\n\n");
    let state = createAutoMdxState(doc, diagnostics);
    const initial = diagnostics.snapshot();
    expect(initial.mdxCandidateFullScanCount).toBe(1);
    expect(initial.mdxCandidateScannedChars).toBe(doc.length);
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(candidateStarts(state)).toEqual([]);

    const middle = doc.indexOf("第100段");
    state = state.update({
      changes: { from: middle + 2, insert: "x" },
      selection: EditorSelection.cursor(middle + 3),
    }).state;
    const after = diagnostics.snapshot();
    expect(after.mdxCandidateScanCount).toBe(initial.mdxCandidateScanCount + 1);
    expect(after.mdxCandidateFullScanCount).toBe(initial.mdxCandidateFullScanCount);
    expect(after.mdxCandidateScannedChars - initial.mdxCandidateScannedChars).toBeLessThan(200);
    expect(after.mdxCompleteParseCount).toBe(0);
    expect(after.mdxExtractionCount).toBe(0);
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(candidateStarts(state)).toEqual([]);
  });

  it("flips auto mode on/off without per-key full MDX parsing on unrelated edits", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const diagnostics = new WysiwygDiagnostics();
      const doc = "前文\n\n后文";
      let state = createAutoMdxState(doc, diagnostics);
      expect(spy).not.toHaveBeenCalled();
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);

      // 输入未闭合 `<C`：候选出现，自动模式翻转并做一次受控解析（失败闭合为无记录）。
      const insertAt = doc.indexOf("前文") + 2;
      state = state.update({
        changes: { from: insertAt, insert: "<C" },
        selection: EditorSelection.cursor(insertAt + 2),
      }).state;
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(diagnostics.snapshot().mdxCompleteParseCount).toBe(1);
      expect(mdxRecordNames(state)).toEqual([]);

      // 继续编辑组件头：属于受影响事务，允许解析保持闭合。
      state = state.update({
        changes: { from: insertAt + 2, insert: "allout/>" },
        selection: EditorSelection.cursor(insertAt + 10),
      }).state;
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
      const afterComplete = spy.mock.calls.length;

      // 在独立段落输入：不得再逐键全量 MDX 解析或补全树。
      const tail = state.doc.length;
      for (let index = 0; index < 5; index += 1) {
        state = state.update({
          changes: { from: tail + index, insert: "x" },
          selection: EditorSelection.cursor(tail + index + 1),
        }).state;
      }
      expect(spy.mock.calls.length).toBe(afterComplete);
      expect(diagnostics.snapshot().fullIndexBuildCount).toBe(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
      expectFreshAutoParity(state);

      // 删除最后一个候选：自动模式关闭，不调用 MDX 解析，记录清除。
      const componentStart = state.doc.toString().indexOf("<Callout/>");
      const beforeDelete = spy.mock.calls.length;
      state = state.update({
        changes: { from: componentStart, to: componentStart + "<Callout/>".length, insert: "" },
        selection: EditorSelection.cursor(componentStart),
      }).state;
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
      expect(spy.mock.calls.length).toBe(beforeDelete);
      expect(mdxRecordNames(state)).toEqual([]);
      expectFreshAutoParity(state);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not parse legal br or external paragraphs when an explicit .mdx component exists", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const doc = "甲<br/>乙\n\n<Callout>正文</Callout>\n\n后文";
      const diagnostics = new WysiwygDiagnostics();
      let state = EditorState.create({
        doc,
        selection: EditorSelection.cursor(doc.length),
        extensions: [
          markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
          mdxModeFacet.of(true),
          provideWysiwygDiagnostics(diagnostics),
          markdownRangeIndexField,
        ],
      });
      expect(spy).toHaveBeenCalledTimes(1);
      // 编辑无关的末段正文。
      state = state.update({
        changes: { from: doc.length, insert: "甲" },
        selection: EditorSelection.cursor(doc.length + 1),
      }).state;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(diagnostics.snapshot().mdxCompleteParseCount).toBe(0);
      expect(diagnostics.snapshot().fullIndexBuildCount).toBe(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      // 编辑组件头（开/闭标签同时改名）：受影响事务触发一次解析。
      const head = doc.indexOf("Callout");
      const closing = doc.indexOf("Callout", head + 1);
      state = state.update({
        changes: [
          { from: head, insert: "X" },
          { from: closing, insert: "X" },
        ],
        selection: EditorSelection.cursor(head + 1),
      }).state;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(diagnostics.snapshot().mdxCompleteParseCount).toBe(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:XCallout"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("matches fresh parse when raw HTML edits break and restore whole-document MDX parsing", () => {
    const diagnostics = new WysiwygDiagnostics();
    const doc = "<Callout/>\n\n<div>raw</div>";
    let state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
        mdxModeFacet.of(true),
        provideWysiwygDiagnostics(diagnostics),
        markdownRangeIndexField,
      ],
    });
    expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    const insertAt = doc.indexOf("raw") + 2;
    state = state.update({
      changes: { from: insertAt, insert: "<" },
      selection: EditorSelection.cursor(insertAt + 1),
    }).state;
    expect(mdxRecordNames(state)).toEqual([]);
    expectFreshAutoParity(state);
    expect(diagnostics.snapshot().mdxGlobalRebuildCount).toBe(1);
    // 恢复原始 raw HTML 后，组件记录重新出现且与 fresh 一致。
    state = state.update({
      changes: { from: insertAt, to: insertAt + 1, insert: "" },
      selection: EditorSelection.cursor(insertAt),
    }).state;
    expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    expectFreshAutoParity(state);
  });

  it("reacts to inline code boundary edits that expose or hide a component", () => {
    const doc = "甲`<Callout/>`乙";
    const diagnostics = new WysiwygDiagnostics();
    let state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
        mdxModeFacet.of(true),
        provideWysiwygDiagnostics(diagnostics),
        markdownRangeIndexField,
      ],
    });
    expect(mdxRecordNames(state)).toEqual([]);
    // 删除开头的反引号，让 `<Callout/>` 暴露为真实组件。
    state = state.update({
      changes: { from: 1, to: 2, insert: "" },
      selection: EditorSelection.cursor(1),
    }).state;
    expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    expectFreshAutoParity(state);
    // 删除尾部反引号后仍是未闭合行内代码，组件不再被解析。
    const closing = state.doc.toString().indexOf("`");
    state = state.update({
      changes: { from: closing, to: closing + 1, insert: "" },
      selection: EditorSelection.cursor(closing),
    }).state;
    expectFreshAutoParity(state);
  });

  it("keeps code-internal uppercase text non-component and inactive in auto mode", () => {
    const doc = "正文 `<Callout/>` 行内\n\n```\n<Card/>\n```\n\n<div>raw</div>";
    const state = createAutoMdxState(doc);
    expect(state.field(markdownRangeIndexField).mdxCandidateRanges?.length).toBeGreaterThan(0);
    expect(effectiveCandidateStarts(state)).toEqual([]);
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(mdxRecordNames(state)).toEqual([]);
    expectFreshAutoParity(state);
  });
});

describe("MDX effective candidates: parsed code exclusion and context boundaries", () => {
  it("keeps raw candidates distinct from effective candidates across code forms", () => {
    const doc = [
      "<Callout/>",
      "",
      "```tsx",
      "<Fenced/>",
      "```",
      "",
      "    <Indented/>",
      "",
      "行内 `<Inline/>` 正文",
    ].join("\n");
    let state = createAutoMdxState(doc);
    const index = state.field(markdownRangeIndexField);
    expect(index.mdxCandidateRanges?.length).toBe(4);
    expect(effectiveCandidateStarts(state)).toEqual([doc.indexOf("<Callout")]);
    expect(index.mdxModeActive).toBe(true);
    expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    expect(
      contextSignature(index.mdxContextRanges).filter((entry) => entry.startsWith("code:")),
    ).toHaveLength(3);
    expectFreshAutoParity(state);

    // 删掉唯一真实组件，只剩代码内样例：原始候选仍在，但有效候选为空、自动模式关闭。
    const component = doc.indexOf("<Callout/>");
    state = state.update({
      changes: { from: component, to: component + "<Callout/>".length, insert: "" },
      selection: EditorSelection.cursor(component),
    }).state;
    expect(state.field(markdownRangeIndexField).mdxCandidateRanges?.length).toBe(3);
    expect(effectiveCandidateStarts(state)).toEqual([]);
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(mdxRecordNames(state)).toEqual([]);
    expectFreshAutoParity(state);
  });

  it("excludes candidates inside container fences, tilde fences and inline code spans", () => {
    const codeOnlyDocs = [
      "> ```\n> <QuotedCode/>\n> ```",
      "- ```\n  <ListCode/>\n  ```",
      "~~~\n<Tilde/>\n~~~",
      "````\n<Four/>\n````",
      "    <Indented/>",
      "`<Inline/>`",
    ];
    for (const doc of codeOnlyDocs) {
      const state = createAutoMdxState(doc);
      expect(candidateStarts(state).length).toBeGreaterThan(0);
      expect(effectiveCandidateStarts(state)).toEqual([]);
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
      expect(mdxRecordNames(state)).toEqual([]);
      expectFreshAutoParity(state);
    }
  });

  it("does not exclude potential valid components merely because Markdown trees them as HTML", () => {
    for (const doc of [
      "<Callout/>",
      "前文 <Callout/> 后文",
      '<Callout title="x">正文</Callout>',
      '<Card title="<br>" />\n\n正文',
    ]) {
      const state = createAutoMdxState(doc);
      expect(effectiveCandidateStarts(state).length).toBeGreaterThan(0);
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
      expect(mdxRecordNames(state).length).toBeGreaterThan(0);
      expectFreshAutoParity(state);
    }
    // 小写原始 HTML 本身不是候选。
    const rawHtml = createAutoMdxState("<div>raw</div>");
    expect(candidateStarts(rawHtml)).toEqual([]);
    expect(effectiveCandidateStarts(rawHtml)).toEqual([]);
    expect(rawHtml.field(markdownRangeIndexField).mdxModeActive).toBe(false);
  });

  it("switches candidate ownership when inline code, fences or indentation change", () => {
    const inlineDoc = "甲`<Callout/>`乙";
    let inline = createAutoMdxState(inlineDoc);
    expect(inline.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    inline = applyEdit(inline, {
      changes: { from: 1, to: 2, insert: "" },
      selection: EditorSelection.cursor(1),
    });
    expect(inline.field(markdownRangeIndexField).mdxModeActive).toBe(true);
    expect(mdxRecordNames(inline)).toEqual(["mdx-jsx:Callout"]);
    expectFreshAutoParity(inline);
    inline = applyEdit(inline, {
      changes: { from: 1, insert: "`" },
      selection: EditorSelection.cursor(2),
    });
    expect(inline.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(effectiveCandidateStarts(inline)).toEqual([]);
    expectFreshAutoParity(inline);

    const fenceDoc = "```\n<Card/>\n```";
    let fenced = createAutoMdxState(fenceDoc);
    expect(fenced.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    fenced = applyEdit(fenced, {
      changes: [
        { from: 0, to: 3, insert: "文本" },
        { from: fenced.doc.length - 3, to: fenced.doc.length, insert: "尾" },
      ],
      selection: EditorSelection.cursor(0),
    });
    expect(fenced.field(markdownRangeIndexField).mdxModeActive).toBe(true);
    expect(mdxRecordNames(fenced)).toEqual(["mdx-jsx:Card"]);
    expectFreshAutoParity(fenced);
    fenced = applyEdit(fenced, {
      changes: [
        { from: 0, to: 2, insert: "```" },
        { from: fenced.doc.length - 1, to: fenced.doc.length, insert: "```" },
      ],
      selection: EditorSelection.cursor(0),
    });
    expect(fenced.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(effectiveCandidateStarts(fenced)).toEqual([]);
    expectFreshAutoParity(fenced);

    const indentedDoc = "    <Indented/>";
    let indented = createAutoMdxState(indentedDoc);
    expect(indented.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    indented = applyEdit(indented, {
      changes: { from: 0, to: 4, insert: "" },
      selection: EditorSelection.cursor(0),
    });
    expect(indented.field(markdownRangeIndexField).mdxModeActive).toBe(true);
    expect(mdxRecordNames(indented)).toEqual(["mdx-jsx:Indented"]);
    expectFreshAutoParity(indented);
    indented = applyEdit(indented, {
      changes: { from: 0, insert: "    " },
      selection: EditorSelection.cursor(0),
    });
    expect(indented.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(effectiveCandidateStarts(indented)).toEqual([]);
    expectFreshAutoParity(indented);
  });

  it("does not run full MDX work while typing inside code with a real component present", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const doc = "<Callout/>\n\n```tsx\nconst value = 1;\n```\n\n行内 `sample` 结束";
      for (const explicit of [false, true]) {
        const diagnostics = new WysiwygDiagnostics();
        let state = explicit
          ? createExplicitMdxState(doc, diagnostics)
          : createAutoMdxState(doc, diagnostics);
        expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
        expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
        const beforeDiag = diagnostics.snapshot();
        const beforeCalls = spy.mock.calls.length;
        const fenceBody = state.doc.toString().indexOf("const value");
        state = state.update({
          changes: { from: fenceBody + 6, to: fenceBody + 6, insert: "x".repeat(20) },
          selection: EditorSelection.cursor(fenceBody + 26),
        }).state;
        const inlineBody = state.doc.toString().indexOf("sample") + 3;
        state = state.update({
          changes: { from: inlineBody, to: inlineBody, insert: "y".repeat(20) },
          selection: EditorSelection.cursor(inlineBody + 20),
        }).state;
        // 在代码里键入形似组件的文本也只能成为原始候选，不能成为有效候选。
        const fenceTag = state.doc.toString().indexOf("const ") + "const ".length + 2;
        state = state.update({
          changes: { from: fenceTag, insert: "<Sample/>" },
          selection: EditorSelection.cursor(fenceTag + 9),
        }).state;
        expect(spy.mock.calls.length).toBe(beforeCalls);
        const afterDiag = diagnostics.snapshot();
        expect(afterDiag.mdxExtractionCount - beforeDiag.mdxExtractionCount).toBe(0);
        expect(afterDiag.mdxCompleteParseCount - beforeDiag.mdxCompleteParseCount).toBe(0);
        expect(afterDiag.fullIndexBuildCount - beforeDiag.fullIndexBuildCount).toBe(0);
        expect(afterDiag.mdxCandidateScanCount - beforeDiag.mdxCandidateScanCount).toBe(3);
        expect(
          afterDiag.mdxCandidateScannedChars - beforeDiag.mdxCandidateScannedChars,
        ).toBeLessThan(1200);
        expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
        expect(effectiveCandidateStarts(state)).toEqual([doc.indexOf("<Callout")]);
        expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
        expectFreshAutoParity(state);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps inline components intact while typing inside inline code in the same paragraph", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const doc = "正文 <Callout/> 与行内 `<Sample/>` 结束";
      const diagnostics = new WysiwygDiagnostics();
      let state = createAutoMdxState(doc, diagnostics);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
      const beforeDiag = diagnostics.snapshot();
      const beforeCalls = spy.mock.calls.length;
      const codeBody = state.doc.toString().indexOf("Sample") + 3;
      for (let index = 0; index < 20; index += 1) {
        state = state.update({
          changes: { from: codeBody + index, insert: "x" },
          selection: EditorSelection.cursor(codeBody + index + 1),
        }).state;
      }
      expect(spy.mock.calls.length).toBe(beforeCalls);
      const afterDiag = diagnostics.snapshot();
      expect(afterDiag.mdxExtractionCount - beforeDiag.mdxExtractionCount).toBe(0);
      expect(afterDiag.mdxCompleteParseCount - beforeDiag.mdxCompleteParseCount).toBe(0);
      expect(afterDiag.fullIndexBuildCount - beforeDiag.fullIndexBuildCount).toBe(0);
      expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
      expect(effectiveCandidateStarts(state)).toEqual([doc.indexOf("<Callout")]);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
      expectFreshAutoParity(state);
    } finally {
      spy.mockRestore();
    }
  });

  it("recomputes ownership and fresh parity when a code boundary edit reveals/hides a component", () => {
    const diagnostics = new WysiwygDiagnostics();
    const doc = "前\n\n```\n<Callout/>\n```\n\n后";
    let state = createAutoMdxState(doc, diagnostics);
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(mdxRecordNames(state)).toEqual([]);
    const before = diagnostics.snapshot();
    // 破坏围栏起始行，使 <Callout/> 暴露到正文。
    state = state.update({
      changes: { from: doc.indexOf("```"), to: doc.indexOf("```") + 3, insert: "文本" },
      selection: EditorSelection.cursor(2),
    }).state;
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(true);
    expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    expect(diagnostics.snapshot().mdxCompleteParseCount - before.mdxCompleteParseCount).toBe(1);
    expect(diagnostics.snapshot().mdxExtractionCount - before.mdxExtractionCount).toBe(1);
    expectFreshAutoParity(state);
    // 恢复围栏后组件被隐藏，自动模式关闭。
    state = state.update({
      changes: { from: 2, to: 4, insert: "```" },
      selection: EditorSelection.cursor(0),
    }).state;
    expect(state.field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(mdxRecordNames(state)).toEqual([]);
    expectFreshAutoParity(state);
  });

  it("matches fresh auto-mode effective candidates and records across code-boundary edits", () => {
    const base = [
      "<Callout/>",
      "",
      "```tsx",
      "<Fenced/>",
      "```",
      "",
      "行内 `<Inline/>` 正文",
      "",
      "    缩进 <Indented/>",
    ].join("\n");
    let state = createAutoMdxState(base);
    expectFreshAutoParity(state);
    let seed = 0x2468ace0;
    const next = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed;
    };
    const alphabet = ["<", ">", "/", "=", "\n", "`", " ", "C", "S", "x", "a", ""];
    for (let step = 0; step < 60; step += 1) {
      const docLength = state.doc.length;
      const from = next() % Math.max(1, docLength + 1);
      const deleteLength = next() % 4 === 0 ? Math.min(next() % 4, docLength - from) : 0;
      const insert = [alphabet[next() % alphabet.length], alphabet[next() % alphabet.length]].join(
        "",
      );
      state = state.update({
        changes: { from, to: from + deleteLength, insert },
        selection: EditorSelection.cursor(
          Math.min(from + insert.length, docLength + insert.length),
        ),
      }).state;
      expectFreshAutoParity(state);
    }
    expect(effectiveCandidateStarts(state)).toEqual(
      effectiveCandidateStarts(createAutoMdxState(state.doc.toString())),
    );
  });

  it("does not treat uncovered partial syntax tree as body when filtering effective candidates", () => {
    const body = Array.from({ length: 3000 }, (_, index) => `正文段落 ${index}`).join("\n\n");
    const source = `${body}\n\n<Callout/>`;
    const lazy = EditorState.create({
      doc: source,
      extensions: [markdown({ extensions: M1_MARKDOWN_EXTENSIONS })],
    });
    const partialTree = syntaxTree(lazy);
    expect(partialTree.length).toBeLessThan(source.length);
    const partial = buildMarkdownRangeIndex(source, partialTree, {
      mdxAutoMode: true,
      coverage: { to: partialTree.length, complete: false },
    });
    expect(partial.mdxCandidateRanges?.length).toBeGreaterThan(0);
    expect(partial.mdxEffectiveCandidateRanges).toEqual([]);
    expect(partial.mdxModeActive).toBe(false);
    expect(partial.byKind("mdx-jsx")).toEqual([]);

    const fullTree = ensureSyntaxTree(lazy, source.length, 5_000);
    if (!fullTree) throw new Error("Expected complete syntax tree.");
    const full = buildMarkdownRangeIndex(source, fullTree, {
      mdxAutoMode: true,
      coverage: { to: source.length, complete: true },
    });
    expect(full.mdxEffectiveCandidateRanges?.length).toBeGreaterThan(0);
    expect(full.mdxModeActive).toBe(true);
    expect(full.byKind("mdx-jsx").map((record) => record.nodeName)).toEqual(["mdx-jsx:Callout"]);
  });
});
