import { describe, expect, it, vi } from "vitest";
import { validateMarkdownRelativeLinks } from "../src/link/index.ts";

/** 跨两条校验入口比较结论：位置偏移可能不同，诊断结论必须一致。 */
function diagnosticShape(diagnostics: readonly { kind: string; resolvedPath: string }[]) {
  return diagnostics.map(({ kind, resolvedPath }) => [kind, resolvedPath]);
}

describe("LinkValidator (本地相对链接与图片检查探针)", () => {
  it("resolves resources relative to a document in the POSIX root", async () => {
    const paths: string[] = [];
    const diagnostics = await validateMarkdownRelativeLinks("![Image](assets/A.png)", {
      documentPath: "/document.md",
      fileExists: async (path) => {
        paths.push(path);
        return true;
      },
    });
    expect(paths).toEqual(["/assets/A.png"]);
    expect(diagnostics).toEqual([]);
  });

  it("跳过外部链接和同文档纯锚点", async () => {
    const markdown = `
[Google](https://google.com)
[Docs](http://docs.dev)
[Email](mailto:test@example.com)
[Local Section](#my-heading)
`;
    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      fileExists: async () => false,
    });

    expect(diagnostics).toHaveLength(0);
  });

  it("能识别不存在的本地相对图片与文件，并正确计算 offset", async () => {
    const markdown = `Here is an image: ![Avatar](./assets/avatar.png) and a [Guide](../docs/guide.md).`;

    const existing = new Set(["/workspace/assets/avatar.png"]);

    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      fileExists: async (path) => existing.has(path),
    });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].kind).toBe("missing");
    expect(diagnostics[0].rawTarget).toBe("../docs/guide.md");
    expect(diagnostics[0].resolvedPath).toBe("/docs/guide.md");
    expect(markdown.slice(diagnostics[0].from, diagnostics[0].to)).toBe("../docs/guide.md");
  });

  it("处理 URL 编码与中文字符路径", async () => {
    const markdown = `[设计文档](./设计%20文档.md)`;
    const existing = new Set(["/workspace/设计 文档.md"]);

    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      fileExists: async (path) => existing.has(path),
    });

    expect(diagnostics).toHaveLength(0);
  });

  it("Fail-open: 文件探针遇到 I/O 权限异常时标记 access-error 而非 missing", async () => {
    const markdown = `[Secret](./secret.md)`;

    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      fileExists: async () => {
        throw new Error("EACCES: permission denied");
      },
    });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].kind).toBe("access-error");
  });

  it("支持跨文档锚点有效性检查", async () => {
    const markdown = `[Guide](./guide.md#api-reference) and [Bad](./guide.md#not-found)`;

    const files = new Map([
      ["/workspace/guide.md", "# Guide\n\n## API Reference\n\nDetails here."],
    ]);

    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      fileExists: async (path) => files.has(path),
      readFile: async (path) => files.get(path) ?? null,
    });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].kind).toBe("anchor-missing");
    expect(diagnostics[0].anchor).toBe("not-found");
  });

  it("批量探针按目标文件去重并只读一次锚点内容", async () => {
    const calls: string[][] = [];
    const markdown =
      "[one](./guide.md#api-reference) [two](./guide.md#missing) [plain](./guide.md)";
    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/文档.md",
      probeTargets: async (targets) => {
        calls.push(targets.map(({ path, includeHeadings }) => `${path}:${includeHeadings}`));
        return { "/workspace/guide.md": { exists: true, headingLines: "## API Reference" } };
      },
    });
    expect(calls).toEqual([["/workspace/guide.md:true"]]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].anchor).toBe("missing");
  });

  it("批量探针将原生读取权限错误保留为 access-error", async () => {
    const diagnostics = await validateMarkdownRelativeLinks("[Guide](./guide.md#intro)", {
      documentPath: "/workspace/doc.md",
      probeTargets: async () => ({
        "/workspace/guide.md": { exists: true, headingLines: null, accessError: true },
      }),
    });
    expect(diagnostics.map(({ kind }) => kind)).toEqual(["access-error"]);
  });

  it("批量探针保留 Windows 路径分隔符与编码字符", async () => {
    let probed: readonly string[] = [];
    const markdown = "[文档](./设计%20文档.md#api)";
    const diagnostics = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "C:\\workspace\\note.md",
      probeTargets: async (targets) => {
        probed = targets.map(({ path, includeHeadings }) => `${path}:${includeHeadings}`);
        return { "C:/workspace/设计 文档.md": { exists: true, headingLines: "# API" } };
      },
    });
    expect(probed).toEqual(["C:/workspace/设计 文档.md:true"]);
    expect(diagnostics).toEqual([]);
  });

  it("带查询串的链接按去掉 query 的路径探测（回归 ?lang=zh 差异）", async () => {
    const probed: string[] = [];
    const diagnostics = await validateMarkdownRelativeLinks(
      "[安装](./docs/install.md?lang=zh#setup)",
      {
        documentPath: "/workspace/README.md",
        probeTargets: async (targets) => {
          probed.push(...targets.map(({ path }) => path));
          return { "/workspace/docs/install.md": { exists: true, headingLines: "# Setup" } };
        },
      },
    );
    expect(probed).toEqual(["/workspace/docs/install.md"]);
    expect(diagnostics).toEqual([]);
  });

  it("注入引用记录时与内联扫描给出一致结论", async () => {
    const markdown = "[a](./a.md) 与 ![b](./b.png)";
    const references = [
      { targetRange: { from: 4, to: 10 }, rawTarget: "./a.md" },
      { targetRange: { from: 25, to: 32 }, rawTarget: "./b.png" },
    ];
    const injected = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      references,
      fileExists: async (path) => path.endsWith("a.md"),
    });
    const inline = await validateMarkdownRelativeLinks(markdown, {
      documentPath: "/workspace/doc.md",
      fileExists: async (path) => path.endsWith("a.md"),
    });
    expect(diagnosticShape(injected)).toEqual(diagnosticShape(inline));
    expect(diagnosticShape(injected)).toEqual([["missing", "/workspace/b.png"]]);
  });

  it("提供 workspaceRoot 时 / 开头的地址按工作区根解析", async () => {
    const probed: string[] = [];
    await validateMarkdownRelativeLinks("[docs](/docs/a.md)", {
      documentPath: "/workspace/notes/doc.md",
      workspaceRoot: "/workspace",
      probeTargets: async (targets) => {
        probed.push(...targets.map(({ path }) => path));
        return { "/workspace/docs/a.md": { exists: true, headingLines: null } };
      },
    });
    expect(probed).toContain("/workspace/docs/a.md");
  });

  it("绝对地址先探工作区候选，再回退文件系统路径", async () => {
    const probed: string[] = [];
    const diagnostics = await validateMarkdownRelativeLinks("[b](/work/docs/B.md)", {
      documentPath: "/work/A.md",
      workspaceRoot: "/work",
      probeTargets: async (targets) => {
        probed.push(...targets.map(({ path }) => path));
        return { "/work/docs/B.md": { exists: true, headingLines: null } };
      },
    });
    expect(probed).toContain("/work/work/docs/B.md");
    expect(probed).toContain("/work/docs/B.md");
    expect(diagnostics).toEqual([]);
  });

  it("两条候选都不存在时才报缺失", async () => {
    const diagnostics = await validateMarkdownRelativeLinks("[b](/work/docs/B.md)", {
      documentPath: "/work/A.md",
      workspaceRoot: "/work",
      probeTargets: async () => ({}),
    });
    expect(diagnostics.map(({ kind }) => kind)).toEqual(["missing"]);
  });

  it.each([
    {
      preferred: { exists: true, accessError: true },
      fallback: { exists: true },
      denied: "/work/work/docs/B.md",
    },
    {
      preferred: { exists: false, accessError: true },
      fallback: { exists: true },
      denied: "/work/work/docs/B.md",
    },
    {
      preferred: { exists: false },
      fallback: { exists: false, accessError: true },
      denied: "/work/docs/B.md",
    },
  ])(
    "reports access errors at $denied in candidate order",
    async ({ preferred, fallback, denied }) => {
      const probeTargets = vi.fn(async () => ({
        "/work/work/docs/B.md": { ...preferred, headingLines: null },
        "/work/docs/B.md": { ...fallback, headingLines: "# Intro" },
      }));
      const diagnostics = await validateMarkdownRelativeLinks("[b](/work/docs/B.md#intro)", {
        documentPath: "/work/A.md",
        workspaceRoot: "/work",
        probeTargets,
      });
      expect(probeTargets).toHaveBeenCalledTimes(1);
      expect(probeTargets).toHaveBeenCalledWith([
        { path: "/work/work/docs/B.md", includeHeadings: true },
        { path: "/work/docs/B.md", includeHeadings: true },
      ]);
      expect(diagnosticShape(diagnostics)).toEqual([["access-error", denied]]);
    },
  );

  it("skips links whose candidate paths are all outside the workspace", async () => {
    const probeTargets = vi.fn(async () => ({}));
    const diagnostics = await validateMarkdownRelativeLinks("[b](../B.md#intro)", {
      documentPath: "/work/A.md",
      workspaceRoot: "/work",
      probeTargets,
    });
    expect(probeTargets).not.toHaveBeenCalled();
    expect(diagnostics).toEqual([]);
  });
});
