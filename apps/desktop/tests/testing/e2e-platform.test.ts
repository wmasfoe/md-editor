/**
 * @file e2e-platform.test.ts
 * @description
 * e2e 夹具的批量存在性端口：内存树只有文件条目，目录靠后代推断；
 * 输出必须与输入等长，工作区外的路径一律 false（CLAUDE 约束：不得成为越界存在性探针）。
 */
import { describe, expect, it } from "vitest";
import {
  applyE2eWorkspaceTextEdits,
  checkE2eWorkspacePathsExist,
  readE2eMarkdown,
  setE2eWorkspaceFiles,
} from "../../src/testing/e2e-platform";

describe("e2e workspace path existence fixture", () => {
  it("按内存树回答文件与目录存在性，输出与输入等长", async () => {
    setE2eWorkspaceFiles({
      "/fixtures/notes/a.md": "[b](b.md)\n",
      "/fixtures/notes/b.md": "# B\n",
      "/fixtures/assets/manual.pdf": "%PDF-1.7\n",
    });

    const paths = [
      "/fixtures/notes/b.md",
      "/fixtures/assets/manual.pdf",
      "/fixtures/assets",
      "/fixtures/notes/missing.md",
      "/elsewhere/a.md",
      "/fixtures/notes/b.md",
    ];

    await expect(checkE2eWorkspacePathsExist("/fixtures", paths)).resolves.toEqual([
      true,
      true,
      true,
      false,
      false,
      true,
    ]);
  });
});

describe("e2e workspace bulk edit fixture", () => {
  it("按版本令牌写入；不一致时整批回滚并上报", async () => {
    setE2eWorkspaceFiles({
      "/fixtures/notes/a.md": "[b](b.md)\n",
      "/fixtures/notes/b.md": "# B\n",
    });

    // 先写一次拿到新令牌，再用它作为下一次的基线。
    const first = await applyE2eWorkspaceTextEdits("/fixtures", [
      { path: "/fixtures/notes/a.md", expectedVersion: null, markdown: "[b](c.md)\n" },
    ]);
    expect(first.failure).toBeNull();
    expect(readE2eMarkdown("/fixtures/notes/a.md")).toBe("[b](c.md)\n");

    const conflicting = await applyE2eWorkspaceTextEdits("/fixtures", [
      { path: "/fixtures/notes/b.md", expectedVersion: null, markdown: "# B2\n" },
      { path: "/fixtures/notes/a.md", expectedVersion: "stale", markdown: "[b](d.md)\n" },
    ]);

    expect(conflicting.failure).toMatchObject({ path: "/fixtures/notes/a.md", phase: "conflict" });
    expect(conflicting.rollback).toEqual({ restored: ["/fixtures/notes/b.md"], failed: [] });
    // 回滚后磁盘内容回到写入前，冲突文件从未被覆盖。
    expect(readE2eMarkdown("/fixtures/notes/b.md")).toBe("# B\n");
    expect(readE2eMarkdown("/fixtures/notes/a.md")).toBe("[b](c.md)\n");
  });

  it("入口拒绝重复路径与工作区外路径", async () => {
    setE2eWorkspaceFiles({ "/fixtures/notes/a.md": "# A\n" });

    await expect(
      applyE2eWorkspaceTextEdits("/fixtures", [
        { path: "/fixtures/notes/a.md", markdown: "first\n" },
        { path: "/fixtures/notes/a.md", markdown: "second\n" },
      ]),
    ).rejects.toThrow(/Duplicate/u);
    await expect(
      applyE2eWorkspaceTextEdits("/fixtures", [{ path: "/elsewhere/a.md", markdown: "x\n" }]),
    ).rejects.toThrow(/outside/u);
    expect(readE2eMarkdown("/fixtures/notes/a.md")).toBe("# A\n");
  });
});
