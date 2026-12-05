import { describe, expect, it } from "vitest";
import {
  decideExternalDiskChange,
  diffMarkdownChanges,
  mergeMarkdownVersions,
  type DiskDocumentState,
} from "../src/index.ts";

const BASE = "# Post\n\nfirst paragraph\n\nshared line\n\nlast paragraph\n";

function disk(markdown: string, version = `sha256:${markdown}`): DiskDocumentState {
  return { markdown, version };
}

describe("three-way merge", () => {
  it("merges independent edits that touch different paragraphs", () => {
    const merged = mergeMarkdownVersions({
      base: BASE,
      ours: "# Post (draft)\n\nfirst paragraph\n\nshared line\n\nlast paragraph\n",
      theirs: "# Post\n\nfirst paragraph\n\nshared line\n\nlast paragraph (disk)\n",
    });

    expect(merged).toEqual({
      status: "merged",
      markdown: "# Post (draft)\n\nfirst paragraph\n\nshared line\n\nlast paragraph (disk)\n",
    });
  });

  it("treats identical edits on both sides as equivalent instead of conflicting", () => {
    const merged = mergeMarkdownVersions({
      base: BASE,
      ours: "# Post\n\nfirst paragraph\n\nshared line\n\nsame fix\n",
      theirs: "# Post\n\nfirst paragraph\n\nshared line\n\nsame fix\n",
    });

    expect(merged).toEqual({
      status: "merged",
      markdown: "# Post\n\nfirst paragraph\n\nshared line\n\nsame fix\n",
    });
  });

  it("reports overlapping edits on the same line as a conflict", () => {
    const merged = mergeMarkdownVersions({
      base: BASE,
      ours: "# Post\n\nfirst paragraph\n\nshared line from draft\n\nlast paragraph\n",
      theirs: "# Post\n\nfirst paragraph\n\nshared line from disk\n\nlast paragraph\n",
    });

    expect(merged).toEqual({ status: "conflict", reason: "overlapping-edits" });
  });

  it("keeps mutually exclusive insertion points mergeable", () => {
    const merged = mergeMarkdownVersions({
      base: "a\nb\nc\n",
      ours: "a\ndraft-insert\nb\nc\n",
      theirs: "a\nb\nc\ndisk-insert\n",
    });

    expect(merged).toEqual({ status: "merged", markdown: "a\ndraft-insert\nb\nc\ndisk-insert\n" });
  });

  it("refuses to guess when the change is too large to diff safely", () => {
    const base = Array.from({ length: 2000 }, (_, index) => `line-${index}`).join("\n");
    const ours = Array.from({ length: 2000 }, (_, index) =>
      index % 2 === 0 ? `draft-${index}` : `line-${index}`,
    ).join("\n");
    const theirs = Array.from({ length: 2000 }, (_, index) =>
      index % 3 === 0 ? `disk-${index}` : `line-${index}`,
    ).join("\n");

    expect(mergeMarkdownVersions({ base, ours, theirs })).toEqual({
      status: "conflict",
      reason: "merge-unavailable",
    });
  });
});

describe("external disk change decision", () => {
  it("does nothing when the version token still matches the baseline", () => {
    expect(
      decideExternalDiskChange({
        baseline: disk("same\n", "sha256:same"),
        disk: disk("same\n", "sha256:same"),
        draftMarkdown: "draft\n",
      }),
    ).toEqual({ kind: "unchanged" });
  });

  it("refreshes a clean buffer from the disk version", () => {
    const current = disk("disk edit\n", "sha256:disk");
    expect(
      decideExternalDiskChange({
        baseline: disk("baseline\n", "sha256:baseline"),
        disk: current,
        draftMarkdown: "baseline\n",
      }),
    ).toEqual({ kind: "refresh", disk: current });
  });

  it("merges independent draft and disk edits", () => {
    const current = disk("top\nmiddle (disk)\nbottom\n", "sha256:disk");
    expect(
      decideExternalDiskChange({
        baseline: disk("top\nmiddle\nbottom\n", "sha256:baseline"),
        disk: current,
        draftMarkdown: "top (draft)\nmiddle\nbottom\n",
      }),
    ).toEqual({
      kind: "merged",
      disk: current,
      markdown: "top (draft)\nmiddle (disk)\nbottom\n",
    });
  });

  it("advances the baseline without touching an equivalent draft", () => {
    const current = disk("same edit\n", "sha256:disk");
    expect(
      decideExternalDiskChange({
        baseline: disk("baseline\n", "sha256:baseline"),
        disk: current,
        draftMarkdown: "same edit\n",
      }),
    ).toEqual({ kind: "merged", disk: current, markdown: "same edit\n" });
  });

  it("reports a conflict for truly overlapping edits", () => {
    const current = disk("value = 2\n", "sha256:disk");
    expect(
      decideExternalDiskChange({
        baseline: disk("value = 1\n", "sha256:baseline"),
        disk: current,
        draftMarkdown: "value = 3\n",
      }),
    ).toEqual({ kind: "conflict", disk: current, reason: "overlapping-edits" });
  });

  it("reports a conflict when the file is gone and never fabricates content", () => {
    expect(
      decideExternalDiskChange({
        baseline: disk("baseline\n", "sha256:baseline"),
        disk: null,
        draftMarkdown: "draft\n",
      }),
    ).toEqual({ kind: "conflict", disk: null, reason: "disk-missing" });
  });

  it("keeps the draft when only the version token changed", () => {
    const current = disk("baseline\r\n".replace(/\r\n/gu, "\n"), "sha256:rewritten-endings");
    const decision = decideExternalDiskChange({
      baseline: disk("baseline\n", "sha256:baseline"),
      disk: current,
      draftMarkdown: "baseline (draft)\n",
    });

    expect(decision).toEqual({
      kind: "merged",
      disk: current,
      markdown: "baseline (draft)\n",
    });
  });

  it("normalizes CRLF disk reads before comparing", () => {
    const current = disk("line one\r\nline two\r\n", "sha256:crlf");
    expect(
      decideExternalDiskChange({
        baseline: disk("line one\nline two\n", "sha256:baseline"),
        disk: current,
        draftMarkdown: "line one\nline two\n",
      }),
    ).toEqual({
      kind: "refresh",
      disk: { markdown: "line one\nline two\n", version: "sha256:crlf" },
    });
  });
});

describe("localized text changes", () => {
  it("reports nothing when the text is already equal after line-ending normalization", () => {
    expect(diffMarkdownChanges("a\nb\n", "a\nb\n")).toEqual([]);
    expect(diffMarkdownChanges("a\r\nb\r\n", "a\nb\n")).toEqual([]);
  });

  it("reports one hunk per changed line, in base coordinates", () => {
    const base = "# Post\n\nalpha\n\nbeta\n";
    const next = "# Post (disk)\n\nalpha\n\nbeta (disk)\n";

    expect(diffMarkdownChanges(base, next)).toEqual([
      { from: 0, to: 7, insert: "# Post (disk)\n" },
      { from: 15, to: 20, insert: "beta (disk)\n" },
    ]);
    // 把改动拼回 base 必须逐字符得到 next —— 字符偏移一旦错位，编辑器就会改错地方。
    expect(applyChanges(base, diffMarkdownChanges(base, next))).toBe(next);
  });

  it("separates insertions, deletions and appends instead of replacing everything", () => {
    const base = "one\ntwo\nthree\n";
    const next = "zero\none\nthree\nfour\n";

    const changes = diffMarkdownChanges(base, next);

    expect(changes.length).toBeGreaterThan(1);
    expect(applyChanges(base, changes)).toBe(next);
    // 未改动的 "one\n" 不应落进任何改动块（否则撤销栈会被无谓地映射一遍）。
    expect(changes.some((change) => change.insert.includes("one\n"))).toBe(false);
    expect(changes.some((change) => base.slice(change.from, change.to).includes("one\n"))).toBe(
      false,
    );
  });

  it("keeps a document without a trailing newline exact", () => {
    const base = "alpha\nbeta";
    const next = "alpha\ngamma";

    const changes = diffMarkdownChanges(base, next);

    expect(applyChanges(base, changes)).toBe(next);
    expect(changes).toEqual([{ from: 6, to: 10, insert: "gamma" }]);
  });

  it("falls back to one whole-document change when base is empty", () => {
    expect(diffMarkdownChanges("", "# New\n")).toEqual([{ from: 0, to: 0, insert: "# New\n" }]);
  });
});

/** 按改动块拼接文本：与编辑器里一次事务的语义一致（块之间互不重叠、按 from 升序）。 */
function applyChanges(base: string, changes: ReturnType<typeof diffMarkdownChanges>): string {
  let cursor = 0;
  let result = "";
  for (const change of changes) {
    result += base.slice(cursor, change.from) + change.insert;
    cursor = change.to;
  }
  return result + base.slice(cursor);
}
