import { extractMarkdownReferences } from "@md-editor/editor";
import { describe, expect, it } from "vitest";
import {
  buildReferenceIndex,
  collectReferenceTargets,
  type ReferenceIndexDocument,
} from "../../../src/app/references/reference-index";

const ROOT = "/docs";

function document(
  path: string,
  markdown: string,
  source: ReferenceIndexDocument["source"] = "disk",
): ReferenceIndexDocument {
  return { path, markdown, references: extractMarkdownReferences(markdown), source };
}

describe("buildReferenceIndex", () => {
  it("indexes A→B, C→B, B→D in both directions", () => {
    const index = buildReferenceIndex(
      [
        document(`${ROOT}/A.md`, "[b](./B.md)\n"),
        document(`${ROOT}/B.md`, "[d](./D.md)\n"),
        document(`${ROOT}/C.md`, "see [b](./B.md)\n"),
        document(`${ROOT}/D.md`, "# D\n"),
      ],
      { workspaceRoot: ROOT },
    );

    expect(index.forward.get(`${ROOT}/B.md`)?.map((edge) => edge.to)).toEqual([`${ROOT}/D.md`]);
    expect(index.forward.get(`${ROOT}/A.md`)?.map((edge) => edge.to)).toEqual([`${ROOT}/B.md`]);
    expect(index.reverse.get(`${ROOT}/B.md`)?.map((edge) => edge.from)).toEqual([
      `${ROOT}/A.md`,
      `${ROOT}/C.md`,
    ]);
    expect(index.reverse.get(`${ROOT}/D.md`)?.map((edge) => edge.from)).toEqual([`${ROOT}/B.md`]);
    expect(index.unresolved).toEqual([]);
    expect(index.attachments).toEqual([]);
  });

  it("merges duplicate references into one edge while keeping every location", () => {
    const markdown = "[1](./B.md) [2](./B.md) [3](./B.md) [4](./B.md)\n";
    const index = buildReferenceIndex(
      [document(`${ROOT}/A.md`, markdown), document(`${ROOT}/B.md`, "# B\n")],
      { workspaceRoot: ROOT },
    );

    const edges = index.forward.get(`${ROOT}/A.md`) ?? [];
    expect(edges).toHaveLength(1);
    expect(edges[0]?.count).toBe(4);
    expect(edges[0]?.locations).toHaveLength(4);
    expect(new Set(edges[0]?.locations.map((location) => location.sourceRange.from)).size).toBe(4);
    expect(index.reverse.get(`${ROOT}/B.md`)?.[0]?.count).toBe(4);
  });

  it("records attachments with their in-source range and keeps them out of the graph", () => {
    const markdown = "![shot](./assets/shot.png)\n\n[spec](./assets/spec.pdf)\n";
    const index = buildReferenceIndex([document(`${ROOT}/E.md`, markdown)], {
      workspaceRoot: ROOT,
      pathExists: (path) => path === `${ROOT}/assets/shot.png`,
    });

    expect(index.forward.size).toBe(0);
    expect(index.reverse.size).toBe(0);
    expect(index.attachments).toHaveLength(2);
    const image = index.attachments[0];
    expect(image).toMatchObject({
      sourcePath: `${ROOT}/E.md`,
      path: `${ROOT}/assets/shot.png`,
      kind: "image",
      exists: true,
    });
    expect(markdown.slice(image!.sourceRange.from, image!.sourceRange.to)).toBe(
      "![shot](./assets/shot.png)",
    );
    const pdf = index.attachments[1];
    expect(pdf).toMatchObject({ path: `${ROOT}/assets/spec.pdf`, exists: false });
    expect(markdown.slice(pdf!.sourceRange.from, pdf!.sourceRange.to)).toBe(
      "[spec](./assets/spec.pdf)",
    );
  });

  it("keeps unresolved targets instead of dropping them silently", () => {
    const index = buildReferenceIndex(
      [document(`${ROOT}/A.md`, "[gone](./gone.md)\n\n[out](../../outside.md)\n")],
      { workspaceRoot: ROOT },
    );

    expect(index.unresolved.map((entry) => [entry.path, entry.reason])).toEqual([
      [`${ROOT}/gone.md`, "missing"],
      ["/outside.md", "outside-workspace"],
    ]);
    expect(index.forward.size).toBe(0);
  });

  it("does not report existing but unindexed markdown targets as unresolved", () => {
    const index = buildReferenceIndex([document(`${ROOT}/A.md`, "[b](./other/B.md)\n")], {
      workspaceRoot: ROOT,
      pathExists: (path) => path === `${ROOT}/other/B.md`,
    });

    expect(index.unresolved).toEqual([]);
    expect(index.forward.size).toBe(0);
  });

  it("overlays the open document snapshot over the disk copy", () => {
    const index = buildReferenceIndex(
      [
        document(`${ROOT}/A.md`, "[c](./C.md)\n"),
        document(`${ROOT}/A.md`, "[d](./D.md)\n", "buffer"),
        document(`${ROOT}/C.md`, "# C\n"),
        document(`${ROOT}/D.md`, "# D\n"),
      ],
      { workspaceRoot: ROOT },
    );

    expect(index.documents).toHaveLength(3);
    expect(index.documents.find((entry) => entry.path === `${ROOT}/A.md`)?.source).toBe("buffer");
    expect(index.forward.get(`${ROOT}/A.md`)?.map((edge) => edge.to)).toEqual([`${ROOT}/D.md`]);
    expect(index.forward.has(`${ROOT}/C.md`)).toBe(false);
  });

  it("ignores external links, self anchors and empty targets", () => {
    const index = buildReferenceIndex(
      [
        document(
          `${ROOT}/A.md`,
          "[web](https://example.com) [mail](mailto:a@b.c) [here](#section) [empty]()\n",
        ),
      ],
      { workspaceRoot: ROOT },
    );

    expect(index.forward.size).toBe(0);
    expect(index.attachments).toEqual([]);
    expect(index.unresolved).toEqual([]);
  });

  it("locates reference-style uses and their definition separately", () => {
    const markdown = "点我[a][ref]\n\n[ref]: ./B.md\n";
    const index = buildReferenceIndex(
      [document(`${ROOT}/A.md`, markdown), document(`${ROOT}/B.md`, "# B\n")],
      { workspaceRoot: ROOT },
    );

    const edge = index.forward.get(`${ROOT}/A.md`)?.[0];
    expect(edge?.count).toBe(2);
    expect(edge?.locations.map((location) => location.kind)).toEqual([
      "reference-use",
      "reference-definition",
    ]);
  });

  it("resolves leading-slash targets through the workspace root", () => {
    const index = buildReferenceIndex(
      [document(`${ROOT}/A.md`, "[b](/B.md)\n"), document(`${ROOT}/B.md`, "# B\n")],
      { workspaceRoot: ROOT },
    );

    expect(index.forward.get(`${ROOT}/A.md`)?.map((edge) => edge.to)).toEqual([`${ROOT}/B.md`]);
  });
});

describe("collectReferenceTargets", () => {
  it("lists only in-workspace, non-document targets once, in path order", () => {
    const targets = collectReferenceTargets(
      [
        document(
          `${ROOT}/A.md`,
          "[b](./B.md) ![i](./assets/i.png) [gone](./gone.md) [out](../../out.md)\n",
        ),
        document(`${ROOT}/B.md`, "![i](./assets/i.png)\n"),
      ],
      { workspaceRoot: ROOT },
    );

    expect(targets).toEqual([`${ROOT}/assets/i.png`, `${ROOT}/gone.md`]);
  });
});

describe("buildReferenceIndex absolute-path fallback", () => {
  it("falls back to the filesystem path when only that candidate exists", () => {
    const filesystemTarget = "/work/docs/B.md";
    const index = buildReferenceIndex(
      [
        document(`${ROOT}/A.md`, "[b](/work/docs/B.md)\n"),
        { path: filesystemTarget, references: [], source: "disk" },
      ],
      { workspaceRoot: ROOT, pathExists: (path) => path === filesystemTarget },
    );

    expect(index.forward.get(`${ROOT}/A.md`)?.map((edge) => edge.to)).toEqual([filesystemTarget]);
  });

  it("keeps the preferred workspace candidate path for a missing absolute target", () => {
    // 一期语义：未解析的绝对地址记录「工作区根优先」的候选，而不是文件系统候选。
    const index = buildReferenceIndex([document(`${ROOT}/A.md`, "[gone](/docs/missing.md)\n")], {
      workspaceRoot: ROOT,
    });

    expect(index.unresolved.map((entry) => [entry.path, entry.reason])).toEqual([
      [`${ROOT}/docs/missing.md`, "missing"],
    ]);
  });
});

describe("buildReferenceIndex absolute workspace paths", () => {
  it("connects when the absolute path is an indexed document", () => {
    const root = "/work";
    const target = "/work/docs/B.md";
    const index = buildReferenceIndex(
      [
        document(`${root}/A.md`, `[b](${target})\n`),
        { path: target, references: [], source: "disk" },
      ],
      { workspaceRoot: root },
    );

    expect(index.forward.get(`${root}/A.md`)?.map((edge) => edge.to)).toEqual([target]);
  });
});

describe("collectReferenceTargets workspace boundary", () => {
  it("only asks the host to probe candidates inside the workspace", () => {
    const root = "/work";
    const targets = collectReferenceTargets([document(`${root}/A.md`, "[out](/etc/passwd.md)\n")], {
      workspaceRoot: root,
    });
    // `/etc/passwd.md` 在工作区语义下先解析成 `/work/etc/passwd.md`（根内候选），
    // 根外的文件系统候选不进入探测队列。
    expect(targets).toEqual([`${root}/etc/passwd.md`]);
  });
});
