import { describe, expect, it } from "vitest";
import { extractMarkdownReferences } from "@md-editor/editor";
import {
  collectReferenceTargetCandidatesSync,
  parseReferenceTarget,
  resolveReferenceTarget,
  resolveReferenceTargetSync,
} from "@md-editor/file-system";
import {
  buildReferenceIndex,
  type ReferenceIndexDocument,
} from "../../../src/app/references/reference-index";
import { extractReferenceSource } from "../../../src/app/references/reference-extraction";
import {
  buildLinkUpdatePlan,
  inverseMovedPath,
  mapMovedPath,
  mergeLinkUpdatePlans,
  type LinkUpdatePlan,
  type PathMoveMapping,
} from "../../../src/app/references/link-update-plan";
import { linkUpdateEditKey } from "../../../src/app/references/link-update-edit-key";

const ROOT = "/ws";

/** 用真实抽取器建文档：引用、行号与 occurrence 必须与索引/扫描器同源。 */
function document(
  path: string,
  markdown: string,
  source: ReferenceIndexDocument["source"] = "disk",
): ReferenceIndexDocument {
  const extraction = extractReferenceSource(markdown);
  return {
    path,
    markdown,
    references: extraction.references,
    referenceLines: extraction.lines,
    referenceOccurrences: extraction.occurrences,
    source,
  };
}

/** 引用在索引里的身份：源文档 + 地址范围。 */
function rangeKey(sourcePath: string, from: number, to: number): string {
  return `${sourcePath}|${from}|${to}`;
}

function movedFile(from: string, to: string): PathMoveMapping {
  return { kind: "file", from, to };
}

function movedFolder(from: string, to: string): PathMoveMapping {
  return { kind: "folder", from, to };
}

function plan(
  mapping: PathMoveMapping,
  documents: readonly ReferenceIndexDocument[],
  existingMappedPaths: readonly string[],
  workspaceRoot: string | null = ROOT,
): LinkUpdatePlan {
  return buildLinkUpdatePlan({
    mapping,
    workspaceRoot,
    documents,
    existingMappedPaths: new Set(existingMappedPaths),
  });
}

describe("mapMovedPath / inverseMovedPath", () => {
  it("按文件夹前缀替换整棵子树，其它路径原样返回", () => {
    const mapping = movedFolder(`${ROOT}/docs/sub`, `${ROOT}/archive/sub`);
    expect(mapMovedPath(`${ROOT}/docs/sub/c.md`, mapping)).toBe(`${ROOT}/archive/sub/c.md`);
    expect(mapMovedPath(`${ROOT}/docs/sub`, mapping)).toBe(`${ROOT}/archive/sub`);
    expect(mapMovedPath(`${ROOT}/docs/subway/c.md`, mapping)).toBe(`${ROOT}/docs/subway/c.md`);
    expect(inverseMovedPath(`${ROOT}/archive/sub/c.md`, mapping)).toBe(`${ROOT}/docs/sub/c.md`);
  });

  it("文件映射只命中自身，大小写只变的改名也能映射", () => {
    expect(
      mapMovedPath(`${ROOT}/docs/a.md`, movedFile(`${ROOT}/docs/a.md`, `${ROOT}/docs/b.md`)),
    ).toBe(`${ROOT}/docs/b.md`);
    expect(
      mapMovedPath(`${ROOT}/docs/a.md.bak`, movedFile(`${ROOT}/docs/a.md`, `${ROOT}/b.md`)),
    ).toBe(`${ROOT}/docs/a.md.bak`);
    expect(
      mapMovedPath(`${ROOT}/docs/A.md`, movedFile(`${ROOT}/docs/A.md`, `${ROOT}/docs/a.md`)),
    ).toBe(`${ROOT}/docs/a.md`);
  });
});

describe("buildLinkUpdatePlan 基本改写", () => {
  it("P1 入链跨目录移动后按新位置重写", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n"), document(`${ROOT}/notes/b.md`, "# B\n")],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.edits).toHaveLength(1);
    expect(result.edits[0]).toMatchObject({
      sourcePath: `${ROOT}/docs/a.md`,
      rawTarget: "b.md",
      newRawTarget: "../notes/b.md",
      oldAbsolute: `${ROOT}/docs/b.md`,
      newAbsolute: `${ROOT}/notes/b.md`,
      line: 1,
    });
    expect(result.documentCount).toBe(1);
  });

  it("P2 文件夹移动后子目录引用重写", () => {
    const result = plan(
      movedFolder(`${ROOT}/docs/sub`, `${ROOT}/archive/sub`),
      [
        document(`${ROOT}/docs/a.md`, "[c](sub/c.md)\n"),
        document(`${ROOT}/docs/sub/c.md`, "# C\n"),
      ],
      [`${ROOT}/archive/sub/c.md`],
    );

    expect(result.edits.map((edit) => [edit.rawTarget, edit.newRawTarget])).toEqual([
      ["sub/c.md", "../archive/sub/c.md"],
    ]);
  });

  it("P3 文件夹整体移动，内部相对关系不变 → 0 条", () => {
    const result = plan(
      movedFolder(`${ROOT}/docs`, `${ROOT}/archive/docs`),
      [
        document(`${ROOT}/archive/docs/a.md`, "[b](b.md)\n"),
        document(`${ROOT}/archive/docs/b.md`, "# B\n"),
      ],
      [`${ROOT}/archive/docs/b.md`],
    );

    expect(result.edits).toEqual([]);
    expect(result.documentCount).toBe(0);
  });

  it("P4 源文档自己被移动时出链必须按新基准重算", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/a.md`, `${ROOT}/notes/a.md`),
      [document(`${ROOT}/notes/a.md`, "[b](b.md)\n"), document(`${ROOT}/docs/b.md`, "# B\n")],
      [`${ROOT}/docs/b.md`],
    );

    expect(result.edits.map((edit) => [edit.rawTarget, edit.newRawTarget])).toEqual([
      ["b.md", "../docs/b.md"],
    ]);
  });

  it("P6 同一对文档的多条不同写法各自独立改写", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[1](b.md) [2](./b.md)\n")],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.edits.map((edit) => edit.newRawTarget)).toEqual([
      "../notes/b.md",
      "../notes/b.md",
    ]);
    expect(new Set(result.edits.map((edit) => edit.targetRange.from)).size).toBe(2);
  });
});

describe("buildLinkUpdatePlan 新名字需要转义（改名后地址必须还解析得回去）", () => {
  /** 复算一条编辑的地址在**移动后**的解析结果（与点击打开/索引走同一条候选链）。 */
  function resolvesTo(
    newRawTarget: string,
    documentPath: string,
    expectedFragment: string | null = null,
  ): string | null {
    const parts = parseReferenceTarget(newRawTarget);
    expect(parts.fragment).toBe(expectedFragment);
    const resolution = resolveReferenceTargetSync({
      rawTarget: newRawTarget,
      documentPath,
      workspaceRoot: ROOT,
      fileExists: () => true,
    });
    return resolution.absolutePath;
  }

  it("E1 改名到含空格的文件后写出 %20，而不是裸空格", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/docs/user guide.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n")],
      [`${ROOT}/docs/user guide.md`],
    );

    expect(result.edits.map((edit) => edit.newRawTarget)).toEqual(["user%20guide.md"]);
    expect(resolvesTo(result.edits[0]!.newRawTarget, `${ROOT}/docs/a.md`)).toBe(
      `${ROOT}/docs/user guide.md`,
    );
  });

  it("E2 文件夹改名到含空格的名字后每个段都编码", () => {
    const result = plan(
      movedFolder(`${ROOT}/notes`, `${ROOT}/my notes`),
      [document(`${ROOT}/docs/a.md`, "[b](../notes/b.md)\n")],
      [`${ROOT}/my notes/b.md`],
    );

    expect(result.edits.map((edit) => edit.newRawTarget)).toEqual(["../my%20notes/b.md"]);
    expect(resolvesTo(result.edits[0]!.newRawTarget, `${ROOT}/docs/a.md`)).toBe(
      `${ROOT}/my notes/b.md`,
    );
  });

  it("E3 改名到含 # / ? 的名字后不会被切成 fragment/query，query 与 fragment 仍原样拼回", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/docs/a#b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md?raw=1#sec)\n")],
      [`${ROOT}/docs/a#b.md`],
    );

    const edit = result.edits[0]!;
    expect(edit.newRawTarget).toBe("a%23b.md?raw=1#sec");
    // 路径部分编码后，fragment 仍是原来的 `sec`，不是文件名里的 `b.md`。
    expect(parseReferenceTarget(edit.newRawTarget)).toMatchObject({
      pathText: "a#b.md",
      fragment: "sec",
    });
    expect(resolvesTo(edit.newRawTarget, `${ROOT}/docs/a.md`, "sec")).toBe(`${ROOT}/docs/a#b.md`);
  });

  it("E4 改名到含 ? 的名字后不被切成 query", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/docs/a?b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n")],
      [`${ROOT}/docs/a?b.md`],
    );

    expect(result.edits[0]!.newRawTarget).toBe("a%3Fb.md");
    expect(parseReferenceTarget(result.edits[0]!.newRawTarget).pathText).toBe("a?b.md");
    expect(resolvesTo(result.edits[0]!.newRawTarget, `${ROOT}/docs/a.md`)).toBe(
      `${ROOT}/docs/a?b.md`,
    );
  });
});

describe("buildLinkUpdatePlan 去重与引用式定义", () => {
  const markdown = "点我[a][ref] 再来[b][ref]\n\n[ref]: b.md\n";

  it("P5 / P15 引用式定义与多个 use 按 range 折叠成一条", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.edits).toHaveLength(1);
    const edit = result.edits[0]!;
    expect(markdown.slice(edit.targetRange.from, edit.targetRange.to)).toBe("b.md");
    expect(edit.newRawTarget).toBe("../notes/b.md");
  });

  it("P24 折叠后的身份取**定义**那一条，行号仍保留首个 use", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [`${ROOT}/notes/b.md`],
    );

    const extraction = extractReferenceSource(markdown);
    const definitionIndex = extraction.references.findIndex(
      (reference) => reference.kind === "reference-definition",
    );
    const edit = result.edits[0]!;
    // 真正被改写的是定义：apply 按 occurrence 重新定位，身份必须是定义那一条。
    expect(edit.kind).toBe("reference-definition");
    expect(edit.occurrence).toEqual(extraction.occurrences[definitionIndex]);
    // UI 展示位置不变：行号仍然是正文里首个 use 的那一行。
    expect(edit.line).toBe(1);
  });

  it("P25 首个 use 之前新增引用式使用时身份不变（已取消的勾选不会被还原）", () => {
    const mapping = movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`);
    const before = "点我[a][ref]\n\n[ref]: b.md\n";
    const after = "新增[intro][ref] 点我[a][ref]\n\n[ref]: b.md\n";
    const first = plan(mapping, [document(`${ROOT}/docs/a.md`, before)], [`${ROOT}/notes/b.md`]);
    const second = plan(mapping, [document(`${ROOT}/docs/a.md`, after)], [`${ROOT}/notes/b.md`]);

    // 定义没动 → 身份不变；偏移漂移不影响它。
    expect(second.edits[0]!.targetRange.from).toBeGreaterThan(first.edits[0]!.targetRange.from);
    expect(linkUpdateEditKey(second.edits[0]!)).toBe(linkUpdateEditKey(first.edits[0]!));
  });
});

describe("buildLinkUpdatePlan 不猜的边界", () => {
  it("P7 原本缺失（映射后仍不存在）不产生编辑", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[x](missing.md)\n")],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.edits).toEqual([]);
  });

  it("P8 外部地址与纯锚点被忽略", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[w](https://x.dev) [h](#sec) [m](mailto:a@b.c)\n")],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.edits).toEqual([]);
  });

  it("P9 没有工作区根时根绝对地址按文件系统绝对路径解析", () => {
    const result = plan(
      movedFile("/docs/b.md", "/notes/b.md"),
      [document("/docs/a.md", "[b](/docs/b.md)\n")],
      ["/notes/b.md"],
      null,
    );

    expect(result.edits.map((edit) => [edit.rawTarget, edit.newRawTarget])).toEqual([
      ["/docs/b.md", "../notes/b.md"],
    ]);
  });

  it("P12 未命名草稿没有路径，不进入 documents 也不计入文档数", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n"), document(`${ROOT}/docs/c.md`, "没有链接\n")],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.documentCount).toBe(1);
  });
});

describe("buildLinkUpdatePlan 附件与目录链接", () => {
  it("P10 目录链接随文件夹移动改写", () => {
    const result = plan(
      movedFolder(`${ROOT}/docs`, `${ROOT}/archive/docs`),
      [document(`${ROOT}/README.md`, "[docs](docs/)\n")],
      [`${ROOT}/archive/docs`],
    );

    expect(result.edits.map((edit) => [edit.kind, edit.newRawTarget])).toEqual([
      ["link", "archive/docs"],
    ]);
  });

  it("P11 图片附件随文件夹移动改写", () => {
    const result = plan(
      movedFolder(`${ROOT}/docs/img`, `${ROOT}/assets/img`),
      [document(`${ROOT}/docs/a.md`, "![i](img/a.png)\n")],
      [`${ROOT}/assets/img/a.png`],
    );

    expect(result.edits.map((edit) => [edit.kind, edit.newRawTarget])).toEqual([
      ["image", "../assets/img/a.png"],
    ]);
  });

  it("P11b PDF 附件不依赖文件树白名单，只看批量存在性", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/manual.pdf`, `${ROOT}/notes/manual.pdf`),
      [document(`${ROOT}/docs/a.md`, "[m](manual.pdf)\n")],
      [`${ROOT}/notes/manual.pdf`],
    );

    expect(result.edits.map((edit) => edit.newRawTarget)).toEqual(["../notes/manual.pdf"]);
  });

  it("P22 existingMappedPaths 同时含 PDF/目录/不存在路径时只保留真实存在的映射目标", () => {
    const result = plan(
      movedFolder(`${ROOT}/docs`, `${ROOT}/archive/docs`),
      [document(`${ROOT}/docs/a.md`, "[m](manual.pdf) [d](assets/) [g](gone.md)\n")],
      [
        `${ROOT}/archive/docs/manual.pdf`,
        `${ROOT}/archive/docs/assets`,
        `${ROOT}/archive/docs/x.md`,
      ],
    );

    expect(result.edits.map((edit) => edit.rawTarget)).toEqual(["manual.pdf", "assets/"]);
  });
});

describe("buildLinkUpdatePlan 大小写与候选链", () => {
  it("P13 大小写只变的改名按新名字重写相对引用", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/A.md`, `${ROOT}/docs/a.md`),
      [document(`${ROOT}/docs/notes.md`, "[a](A.md)\n")],
      [`${ROOT}/docs/a.md`],
    );

    expect(result.edits.map((edit) => [edit.rawTarget, edit.newRawTarget])).toEqual([
      ["A.md", "a.md"],
    ]);
  });

  it("P13b 链接字面大小写与真实文件不一致时不误判", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/a.md`, `${ROOT}/notes/a.md`),
      [document(`${ROOT}/docs/notes.md`, "[a](A.md)\n")],
      [`${ROOT}/notes/a.md`],
    );

    expect(result.edits).toEqual([]);
  });

  it("P14 / P14b 候选链优先工作区根，且不会落到第二个候选", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](/docs/b.md)\n")],
      // 候选 1 的映射目标存在；候选 2（`/docs/b.md`）也真实存在。
      [`${ROOT}/notes/b.md`, "/docs/b.md"],
    );

    expect(result.edits).toHaveLength(1);
    expect(result.edits[0]).toMatchObject({
      oldAbsolute: `${ROOT}/docs/b.md`,
      newAbsolute: `${ROOT}/notes/b.md`,
      newRawTarget: "/notes/b.md",
    });
  });

  it("P14c 计划与引用索引对同一夹具的解析结果逐条一致", () => {
    const markdown = [
      "[b](b.md) [c](sub/c.md) [abs](/docs/b.md)",
      "[gone](gone.md) [out](../../out.md) [web](https://x.dev) [here](#sec)",
      "![i](img/a.png) [empty]()",
      "",
    ].join("\n");
    const documents = [
      document(`${ROOT}/docs/a.md`, markdown),
      document(`${ROOT}/docs/b.md`, "# B\n"),
      document(`${ROOT}/docs/sub/c.md`, "# C\n"),
    ];
    const existing = new Set([
      `${ROOT}/docs/a.md`,
      `${ROOT}/docs/b.md`,
      `${ROOT}/docs/sub/c.md`,
      `${ROOT}/docs/img/a.png`,
    ]);
    const index = buildReferenceIndex(documents, {
      workspaceRoot: ROOT,
      pathExists: (path) => existing.has(path),
    });

    const indexed = new Map<string, string>();
    for (const edges of index.forward.values()) {
      for (const edge of edges) {
        for (const location of edge.locations) {
          indexed.set(
            rangeKey(location.sourcePath, location.targetRange.from, location.targetRange.to),
            edge.to,
          );
        }
      }
    }
    for (const attachment of index.attachments) {
      indexed.set(
        rangeKey(attachment.sourcePath, attachment.targetRange.from, attachment.targetRange.to),
        attachment.path,
      );
    }
    for (const unresolved of index.unresolved) {
      indexed.set(
        rangeKey(unresolved.sourcePath, unresolved.sourceRange.from, unresolved.sourceRange.to),
        unresolved.path,
      );
    }

    // 用一个与本夹具无关的映射：preMoveExists 等价于原样存在性，可直接与索引对拍。
    const unrelated = movedFile(`${ROOT}/elsewhere.md`, `${ROOT}/elsewhere-moved.md`);
    expect(plan(unrelated, documents, [...existing]).edits).toEqual([]);

    let compared = 0;
    for (const entry of documents) {
      for (const reference of entry.references) {
        const resolution = resolveReferenceTargetSync({
          rawTarget: reference.rawTarget,
          documentPath: entry.path,
          workspaceRoot: ROOT,
          fileExists: (path) => existing.has(path),
        });
        if (!resolution.absolutePath) continue;
        const expected =
          indexed.get(rangeKey(entry.path, reference.targetRange.from, reference.targetRange.to)) ??
          indexed.get(rangeKey(entry.path, reference.sourceRange.from, reference.sourceRange.to));
        if (!expected) continue;
        compared += 1;
        expect(resolution.absolutePath).toBe(expected);
      }
    }
    expect(compared).toBeGreaterThan(0);
  });
});

describe("collectReferenceTargetCandidatesSync", () => {
  it("P23 候选顺序与同步/异步解析器的最终路径逐条一致", async () => {
    const documentPath = `${ROOT}/notes/a.md`;
    // 覆盖绝对（双候选）、相对、尖括号、query/fragment、外部与纯锚点。
    const rawTargets = [
      "/docs/b.md",
      `/${ROOT.slice(1)}/docs/b.md`,
      "../docs/b.md",
      "b.md",
      "<docs/b.md>",
      "b.md?raw=1#sec",
      "https://example.com/x.md",
      "#sec",
    ];
    const existingSets = [
      new Set([`${ROOT}/docs/b.md`]),
      new Set(["/docs/b.md"]),
      new Set<string>(),
    ];

    for (const rawTarget of rawTargets) {
      const candidates = collectReferenceTargetCandidatesSync({
        rawTarget,
        documentPath,
        workspaceRoot: ROOT,
      });
      for (const existing of existingSets) {
        const fileExists = (path: string): boolean => existing.has(path);
        const sync = resolveReferenceTargetSync({
          rawTarget,
          documentPath,
          workspaceRoot: ROOT,
          fileExists,
        });
        const async = await resolveReferenceTarget({
          rawTarget,
          documentPath,
          workspaceRoot: ROOT,
          fileExists: async (path) => existing.has(path),
        });
        expect(sync).toEqual(async);

        // 最终路径必须是候选链里的首个命中；全不命中时回退到最后一个候选。
        const hitIndex = candidates.findIndex((candidate) => fileExists(candidate.absolutePath));
        const expected = hitIndex >= 0 ? candidates[hitIndex] : candidates.at(-1);
        expect(sync.absolutePath).toBe(expected?.absolutePath ?? null);
      }
    }
  });
});

describe("buildLinkUpdatePlan 输出契约", () => {
  it("P16 排序稳定（sourcePath、range.from）", () => {
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [
        document(`${ROOT}/docs/z.md`, "[b](b.md)\n"),
        document(`${ROOT}/docs/a.md`, "x [b](./b.md) y [b](b.md)\n"),
      ],
      [`${ROOT}/notes/b.md`],
    );

    expect(result.edits.map((edit) => [edit.sourcePath, edit.targetRange.from])).toEqual([
      [`${ROOT}/docs/a.md`, 6],
      [`${ROOT}/docs/a.md`, 20],
      [`${ROOT}/docs/z.md`, 4],
    ]);
  });

  it("P17 CRLF 文档的行号与偏移都基于原始字节", () => {
    const markdown = "第一行\r\n[b](b.md)\r\n";
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [`${ROOT}/notes/b.md`],
    );

    const edit = result.edits[0]!;
    expect(edit.line).toBe(2);
    expect(markdown.slice(edit.targetRange.from, edit.targetRange.to)).toBe("b.md");
  });

  it("P19 计划的新地址就是 apply 会写进去的字节", () => {
    const markdown = "见 [b](b.md?raw=1#sec) 与 ![i](img/a.png)\n";

    // 源文档与目标一起移动：相对关系不变，一个字节都不改。
    const unchanged = plan(
      movedFolder(`${ROOT}/docs`, `${ROOT}/archive/docs`),
      [document(`${ROOT}/archive/docs/a.md`, markdown)],
      [`${ROOT}/archive/docs/b.md`, `${ROOT}/archive/docs/img/a.png`],
    );
    expect(unchanged.edits).toEqual([]);

    // 只移动附件目录：链接保持原字节，图片按新位置改写（apply 后字节与计划完全一致）。
    const partial = plan(
      movedFolder(`${ROOT}/docs/img`, `${ROOT}/assets/img`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [`${ROOT}/assets/img/a.png`],
    );
    expect(partial.edits).toHaveLength(1);
    const imageEdit = partial.edits[0]!;
    expect(markdown.slice(imageEdit.targetRange.from, imageEdit.targetRange.to)).toBe("img/a.png");
    const applied =
      markdown.slice(0, imageEdit.targetRange.from) +
      imageEdit.newRawTarget +
      markdown.slice(imageEdit.targetRange.to);
    expect(applied).toBe("见 [b](b.md?raw=1#sec) 与 ![i](../assets/img/a.png)\n");

    // query 与 fragment 原样拼接，不重新编码。
    const movedTarget = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [`${ROOT}/notes/b.md`],
    );
    expect(movedTarget.edits[0]!.newRawTarget).toBe("../notes/b.md?raw=1#sec");
  });

  it("P18 350 篇 / 500 引用的计划计算保持线性（CI 并行负载下 < 150ms）", () => {
    const documents: ReferenceIndexDocument[] = [];
    for (let index = 0; index < 350; index += 1) {
      const lines = [`# Doc ${index}`, "[b](../docs/b.md)", "[i](../assets/img.png)"];
      documents.push(document(`${ROOT}/docs/doc-${index}.md`, `${lines.join("\n")}\n`));
    }
    const mapping = movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`);
    const existing = [`${ROOT}/notes/b.md`, `${ROOT}/assets/img.png`];
    // 先 warm-up：首轮包含 JIT 与模块惰性初始化，不适合作为算法成本断言。
    plan(mapping, documents, existing);
    // 取 3 次最小值：CI 上偶发的调度抖动不应把「算法成本」判成超预算。
    let best = Number.POSITIVE_INFINITY;
    let result = plan(mapping, documents, existing);
    for (let run = 0; run < 3; run += 1) {
      const started = performance.now();
      result = plan(mapping, documents, existing);
      best = Math.min(best, performance.now() - started);
    }

    expect(result.edits).toHaveLength(350);
    // 本地基线约 17ms；pre-push / CI 会并行跑整个 monorepo，调度噪声可达 3-4 倍。
    // 150ms 仍能拦住 O(n²) 级别的回归，又不会把并行负载当成算法退化。
    expect(best).toBeLessThan(150);
  });
});

describe("mergeLinkUpdatePlans", () => {
  it("P20 两次移动的两个计划都保留，文档数取并集", () => {
    const first = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n")],
      [`${ROOT}/notes/b.md`],
    );
    const second = plan(
      movedFile(`${ROOT}/docs/c.md`, `${ROOT}/notes/c.md`),
      [document(`${ROOT}/docs/d.md`, "[c](c.md)\n")],
      [`${ROOT}/notes/c.md`],
    );
    const merged = mergeLinkUpdatePlans([first, second]);

    expect(first.edits).toHaveLength(1);
    expect(second.edits).toHaveLength(1);
    expect(merged.edits).toHaveLength(2);
    expect(merged.documentCount).toBe(2);
  });

  it("P21 同一 range 被两个计划命中时 last-plan-wins", () => {
    const first = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n")],
      [`${ROOT}/notes/b.md`],
    );
    // 连续两次移动：第二次计划对同一段地址给出更新的目标。
    const second = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/archive/b.md`),
      [document(`${ROOT}/docs/a.md`, "[b](b.md)\n")],
      [`${ROOT}/archive/b.md`],
    );
    const merged = mergeLinkUpdatePlans([first, second]);

    expect(first.edits[0]!.newRawTarget).toBe("../notes/b.md");
    expect(second.edits[0]!.newRawTarget).toBe("../archive/b.md");
    expect(merged.edits).toHaveLength(1);
    expect(merged.edits[0]!.newRawTarget).toBe(second.edits[0]!.newRawTarget);
  });

  it("P26 targetRange 漂移后仍按 occurrence 合并成一条（last-plan-wins）", () => {
    const before = "点我[a][ref]\n\n[ref]: b.md\n";
    // 两次计划之间用户在前面插了一段、并新增了一处 use：定义的身份（kind + 地址 + 源码切片）
    // 不变，但首个 use 的身份与整段偏移都变了。
    const after = "前面插一段文字\n\n新增[intro][ref] 点我[a][ref]\n\n[ref]: b.md\n";
    const first = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, before)],
      [`${ROOT}/notes/b.md`],
    );
    const second = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/archive/b.md`),
      [document(`${ROOT}/docs/a.md`, after)],
      [`${ROOT}/archive/b.md`],
    );

    expect(second.edits[0]!.targetRange.from).toBeGreaterThan(first.edits[0]!.targetRange.from);
    const merged = mergeLinkUpdatePlans([first, second]);

    // 按 range 合并会把它当成两条引用（清单渲染两行、apply first-wins 写进旧目标）。
    expect(merged.edits).toHaveLength(1);
    expect(merged.edits[0]!.newRawTarget).toBe("../archive/b.md");
  });
});

describe("buildLinkUpdatePlan 引用种类覆盖", () => {
  it("链接、图片、定义与 use 都按 range 改写", () => {
    const markdown = "[l](b.md) ![i](b.md)\n\n[ref]: b.md\n\n用 [ref][]\n";
    const references = extractMarkdownReferences(markdown);
    const result = plan(
      movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [`${ROOT}/notes/b.md`],
    );

    expect(references).toHaveLength(4);
    expect(result.edits.map((edit) => edit.kind)).toEqual([
      "link",
      "image",
      "reference-definition",
    ]);
    expect(result.edits.every((edit) => edit.newRawTarget === "../notes/b.md")).toBe(true);
  });
});

describe("buildLinkUpdatePlan 局部复用回归", () => {
  it("异目录同名相对链接只改写被移动目标并保留片段", () => {
    const alphaMarkdown = "[t](target.md?x=1#f)\n";
    const betaMarkdown = "[t](target.md?x=1#f)\n";
    const result = plan(
      movedFile(`${ROOT}/alpha/target.md`, `${ROOT}/archive/target.md`),
      [document(`${ROOT}/alpha/a.md`, alphaMarkdown), document(`${ROOT}/beta/a.md`, betaMarkdown)],
      [`${ROOT}/archive/target.md`, `${ROOT}/beta/target.md`],
    );

    expect(result.edits).toHaveLength(1);
    const edit = result.edits[0]!;
    expect(edit.sourcePath).toBe(`${ROOT}/alpha/a.md`);
    expect(edit.oldAbsolute).toBe(`${ROOT}/alpha/target.md`);
    expect(edit.newAbsolute).toBe(`${ROOT}/archive/target.md`);
    expect(edit.newRawTarget).toBe("../archive/target.md?x=1#f");
    expect(alphaMarkdown.slice(edit.targetRange.from, edit.targetRange.to)).toBe("target.md?x=1#f");
    const rewrittenAlpha =
      alphaMarkdown.slice(0, edit.targetRange.from) +
      edit.newRawTarget +
      alphaMarkdown.slice(edit.targetRange.to);
    expect(rewrittenAlpha).toBe("[t](../archive/target.md?x=1#f)\n");
    expect(result.documentCount).toBe(1);
  });

  it("移动路径含空格时保留 query/fragment 并按段转义", () => {
    const markdown =
      "[space](sub/b%20space.md?x=1#frag)\n[colon](sub/foo:bar.md)\n[hash](sub/a%23b.md#sec)\n";
    const result = plan(
      movedFolder(`${ROOT}/docs/sub`, `${ROOT}/archive/new dir`),
      [document(`${ROOT}/docs/a.md`, markdown)],
      [
        `${ROOT}/archive/new dir/b space.md`,
        `${ROOT}/archive/new dir/foo:bar.md`,
        `${ROOT}/archive/new dir/a#b.md`,
      ],
    );

    expect(result.edits.map((edit) => edit.newRawTarget)).toEqual([
      "../archive/new%20dir/b%20space.md?x=1#frag",
      "../archive/new%20dir/foo%3Abar.md",
      "../archive/new%20dir/a%23b.md#sec",
    ]);
    const rewritten = result.edits
      .toSorted((left, right) => right.targetRange.from - left.targetRange.from)
      .reduce(
        (text, edit) =>
          text.slice(0, edit.targetRange.from) +
          edit.newRawTarget +
          text.slice(edit.targetRange.to),
        markdown,
      );
    expect(rewritten).toBe(
      "[space](../archive/new%20dir/b%20space.md?x=1#frag)\n" +
        "[colon](../archive/new%20dir/foo%3Abar.md)\n" +
        "[hash](../archive/new%20dir/a%23b.md#sec)\n",
    );
  });

  it("连续调用按当次存在集计算结果且不跨调用复用", () => {
    const documents = [
      document(`${ROOT}/docs/a.md`, "[b](b.md) [q](./b.md?x=1#f) [c](c.md)\n"),
      document(`${ROOT}/docs/d.md`, "[b](b.md)\n"),
    ];
    const mapping = movedFile(`${ROOT}/docs/b.md`, `${ROOT}/notes/b.md`);
    const existing = [`${ROOT}/notes/b.md`, `${ROOT}/docs/c.md`];

    const first = plan(mapping, documents, existing);
    const missing = plan(mapping, documents, [`${ROOT}/docs/c.md`]);
    const again = plan(mapping, documents, existing);

    expect(first.edits.map((edit) => edit.newRawTarget)).toEqual([
      "../notes/b.md",
      "../notes/b.md?x=1#f",
      "../notes/b.md",
    ]);
    expect(missing.edits).toEqual([]);
    expect(again).toEqual(first);
  });
});
