import { describe, expect, it, vi } from "vitest";
import {
  createReferenceScanner,
  REFERENCE_SCAN_MAX_BYTES,
  type ReferenceScannerPorts,
} from "../../../src/app/references/reference-scanner";

const NOW = 1_800_000_000_000;
/** 超出 2 s 窗口的「老」mtime：令牌相等时可以安全命中缓存。 */
const OLD = NOW - 10_000;

interface FixtureFile {
  readonly path: string;
  readonly markdown: string;
  mtimeMs?: number;
  size?: number;
  version?: string;
  /** 端口不返回 `version`（模拟没有内容版本的老宿主）。 */
  readonly omitVersion?: boolean;
  /** 读取该文件时失败（文件被删除、权限不足）。 */
  readonly readError?: string;
}

interface HarnessOptions {
  readonly existing?: readonly string[];
  /** 读取会一直挂起，直到调用 `openReads()`，用于验证取消与晚到结果。 */
  readonly manualReads?: boolean;
}

function createHarness(files: FixtureFile[], options: HarnessOptions = {}) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const counters = { reads: [] as string[], listCalls: 0, maxInFlight: 0, inFlight: 0 };
  let gate: Promise<void> | null = null;
  let openGate: (() => void) | null = null;
  if (options.manualReads) {
    gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
  }

  const ports: ReferenceScannerPorts = {
    async listMarkdownPaths(rootPath) {
      counters.listCalls += 1;
      return files
        .filter((file) => file.path.startsWith(`${rootPath}/`))
        .map((file) => ({ path: file.path, mtimeMs: file.mtimeMs, size: file.size }));
    },
    async readMarkdownFile(path) {
      counters.reads.push(path);
      counters.inFlight += 1;
      counters.maxInFlight = Math.max(counters.maxInFlight, counters.inFlight);
      try {
        if (gate) await gate;
        else await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const file = byPath.get(path);
        if (!file) throw new Error(`ENOENT: ${path}`);
        if (file.readError) throw new Error(file.readError);
        return file.omitVersion
          ? { markdown: file.markdown }
          : {
              markdown: file.markdown,
              version: file.version ?? `version:${file.path}:${file.markdown.length}`,
            };
      } finally {
        counters.inFlight -= 1;
      }
    },
    async checkPathExists(path) {
      return options.existing?.includes(path) ?? false;
    },
  };

  return {
    ports,
    counters,
    openReads() {
      const resolve = openGate;
      gate = null;
      openGate = null;
      resolve?.();
    },
  };
}

function markdownFiles(count: number, root = "/ws"): FixtureFile[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `${root}/doc-${String(index).padStart(2, "0")}.md`,
    markdown: `[next](./doc-${String((index + 1) % count).padStart(2, "0")}.md)\n`,
    mtimeMs: OLD,
    size: 40,
  }));
}

describe("reference scanner", () => {
  it("caps concurrent reads at six and still parallelises", async () => {
    const harness = createHarness(markdownFiles(20));
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    const result = await scanner.scan("/ws");

    expect(result.cancelled).toBe(false);
    expect(result.documents).toHaveLength(20);
    expect(harness.counters.maxInFlight).toBe(6);
  });

  it("reuses cached references when the change tokens are unchanged", async () => {
    const harness = createHarness(markdownFiles(3));
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    const first = await scanner.scan("/ws");
    const second = await scanner.scan("/ws");

    expect(harness.counters.reads).toHaveLength(3);
    expect(second.documents).toHaveLength(3);
    expect(second.documents.map((document) => document.references)).toEqual(
      first.documents.map((document) => document.references),
    );
  });

  it("re-reads only the file whose token changed", async () => {
    const files = markdownFiles(3);
    const harness = createHarness(files);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });
    await scanner.scan("/ws");

    files[1]!.mtimeMs = OLD + 1;
    files[1]!.size = 41;
    await scanner.scan("/ws");

    expect(harness.counters.reads).toEqual([
      "/ws/doc-00.md",
      "/ws/doc-01.md",
      "/ws/doc-02.md",
      "/ws/doc-01.md",
    ]);
  });

  it("treats an unchanged token inside the two second window as changed", async () => {
    const harness = createHarness([{ ...markdownFiles(1)[0]!, mtimeMs: NOW - 1_000 }]);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    await scanner.scan("/ws");
    await scanner.scan("/ws");

    expect(harness.counters.reads).toHaveLength(2);
  });

  it("skips files above 2 MiB and reports them", async () => {
    const tooBigByToken: FixtureFile = {
      path: "/ws/huge.md",
      markdown: "# huge\n",
      mtimeMs: OLD,
      size: REFERENCE_SCAN_MAX_BYTES + 1,
    };
    const tooBigWithoutToken: FixtureFile = {
      path: "/ws/huge-untokened.md",
      markdown: "x".repeat(REFERENCE_SCAN_MAX_BYTES + 1),
    };
    const harness = createHarness([tooBigByToken, tooBigWithoutToken, markdownFiles(1)[0]!]);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    const result = await scanner.scan("/ws");

    expect(result.documents.map((document) => document.path)).toEqual(["/ws/doc-00.md"]);
    expect(result.skipped).toEqual([
      { path: "/ws/huge-untokened.md", reason: "too-large" },
      { path: "/ws/huge.md", reason: "too-large" },
    ]);
    // 令牌已超限的文件根本不用读。
    expect(harness.counters.reads).not.toContain("/ws/huge.md");
  });

  it("re-reads token-less files but reuses extraction while the version is stable", async () => {
    const extractReferences = vi.fn(() => []);
    const harness = createHarness([
      { path: "/ws/a.md", markdown: "[b](./b.md)\n", version: "v1" },
      { path: "/ws/b.md", markdown: "# b\n", version: "v1" },
    ]);
    const scanner = createReferenceScanner({
      ports: harness.ports,
      now: () => NOW,
      extractReferences,
    });

    await scanner.scan("/ws");
    expect(extractReferences).toHaveBeenCalledTimes(2);
    await scanner.scan("/ws");

    // 没有令牌只能重读，但版本没变就不必重新抽取。
    expect(harness.counters.reads).toHaveLength(4);
    expect(extractReferences).toHaveBeenCalledTimes(2);
  });

  it("re-reads and re-extracts every round when the host provides no version", async () => {
    const extractReferences = vi.fn(() => []);
    const harness = createHarness([{ path: "/ws/a.md", markdown: "# a\n", omitVersion: true }]);
    const scanner = createReferenceScanner({
      ports: harness.ports,
      now: () => NOW,
      extractReferences,
    });

    await scanner.scan("/ws");
    await scanner.scan("/ws");

    expect(harness.counters.reads).toHaveLength(2);
    expect(extractReferences).toHaveBeenCalledTimes(2);
    expect(scanner.peekCache().get("/ws/a.md")?.version).toBeNull();
  });

  it("reports read failures without dropping the rest of the scan", async () => {
    const harness = createHarness([
      { path: "/ws/a.md", markdown: "# a\n", mtimeMs: OLD, size: 4 },
      {
        path: "/ws/deleted.md",
        markdown: "",
        mtimeMs: OLD,
        size: 4,
        readError: "ENOENT: /ws/deleted.md",
      },
    ]);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    const result = await scanner.scan("/ws");

    expect(result.documents.map((document) => document.path)).toEqual(["/ws/a.md"]);
    expect(result.failed).toEqual([{ path: "/ws/deleted.md", message: "ENOENT: /ws/deleted.md" }]);
  });

  it("cancels the previous root scan and drops its late results", async () => {
    const harness = createHarness(
      [
        { path: "/ws-a/a.md", markdown: "[x](./x.md)\n", version: "v1" },
        { path: "/ws-b/b.md", markdown: "[y](./y.md)\n", version: "v1" },
      ],
      { manualReads: true },
    );
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    const firstScan = scanner.scan("/ws-a");
    await vi.waitFor(() => expect(harness.counters.reads).toContain("/ws-a/a.md"));
    const secondScan = scanner.scan("/ws-b");
    await vi.waitFor(() => expect(harness.counters.reads).toContain("/ws-b/b.md"));
    harness.openReads();

    const cancelled = await firstScan;
    const current = await secondScan;

    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.documents).toEqual([]);
    expect(current.cancelled).toBe(false);
    expect(current.documents.map((document) => document.path)).toEqual(["/ws-b/b.md"]);
    // 旧根目录的读取即使晚到也不写缓存。
    expect([...scanner.peekCache().keys()]).toEqual(["/ws-b/b.md"]);
  });

  it("keeps cache entries free of document bodies and stores reference lines", async () => {
    const body = "# Paragraph outside the reference\n[b](./b.md)\n";
    const harness = createHarness([
      { path: "/ws/a.md", markdown: body, mtimeMs: OLD, size: body.length, version: "v1" },
    ]);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    await scanner.scan("/ws");

    const entry = scanner.peekCache().get("/ws/a.md");
    expect(Object.keys(entry!).toSorted()).toEqual([
      "lines",
      "mtimeMs",
      "occurrences",
      "references",
      "retrySourceDigest",
      "size",
      "version",
    ]);
    expect(entry!.lines).toEqual([2]);
    expect(entry!.occurrences).toHaveLength(entry!.references.length);
    expect(JSON.stringify(entry)).not.toContain("Paragraph outside the reference");
  });

  it("collects existence only for in-workspace targets outside the document set", async () => {
    const harness = createHarness(
      [
        {
          path: "/ws/a.md",
          markdown: "[b](./b.md) ![i](./assets/i.png) [gone](./gone.md)\n",
          mtimeMs: OLD,
          size: 48,
        },
        { path: "/ws/b.md", markdown: "# b\n", mtimeMs: OLD, size: 4 },
      ],
      { existing: ["/ws/assets/i.png"] },
    );
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    const result = await scanner.scan("/ws");

    expect([...result.existingPaths]).toEqual(["/ws/assets/i.png"]);
  });

  it("re-reads a file after its cache entry is invalidated", async () => {
    const harness = createHarness(markdownFiles(2));
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });
    await scanner.scan("/ws");

    scanner.invalidate("/ws/doc-01.md");
    await scanner.scan("/ws");

    expect(harness.counters.reads).toEqual(["/ws/doc-00.md", "/ws/doc-01.md", "/ws/doc-01.md"]);
  });

  it("passes the workspace root to the host read port", async () => {
    const harness = createHarness([
      { path: "/ws/a.md", markdown: "[b](./b.md)\n", mtimeMs: OLD, size: 12, version: "v1" },
    ]);
    const roots: (string | undefined)[] = [];
    const ports: ReferenceScannerPorts = {
      ...harness.ports,
      readMarkdownFile: async (path, rootPath) => {
        roots.push(rootPath);
        return harness.ports.readMarkdownFile(path);
      },
    };
    await createReferenceScanner({ ports, now: () => NOW }).scan("/ws");
    expect(roots).toEqual(["/ws"]);
  });

  it("isolates the cache per workspace root", async () => {
    const harness = createHarness([
      { path: "/ws/a.md", markdown: "[b](./b.md)\n", mtimeMs: OLD, size: 12, version: "v1" },
      { path: "/ws/inner/a.md", markdown: "[c](./c.md)\n", mtimeMs: OLD, size: 12, version: "v1" },
    ]);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    await scanner.scan("/ws");
    const outerReads = harness.counters.reads.length;
    // 切到嵌套根再切回来：同一路径不能复用上一个根的抽取结果。
    await scanner.scan("/ws/inner");
    const afterNested = harness.counters.reads.length;
    await scanner.scan("/ws");
    const afterReturn = harness.counters.reads.length;

    expect(afterNested).toBeGreaterThan(outerReads);
    expect(afterReturn).toBeGreaterThan(afterNested);
  });

  it("counts CR-only line breaks so references are not all on line 1", async () => {
    const markdown = "# 标题\r正文 [a](./a.md)\r再一行 [b](./b.md)";
    const harness = createHarness([
      { path: "/ws/cr.md", markdown, mtimeMs: OLD, size: markdown.length, version: "v1" },
    ]);
    const scanner = createReferenceScanner({ ports: harness.ports, now: () => NOW });

    await scanner.scan("/ws");

    expect(scanner.peekCache().get("/ws/cr.md")?.lines).toEqual([2, 3]);
  });
});
