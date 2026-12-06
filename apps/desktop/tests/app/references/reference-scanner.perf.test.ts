import { describe, expect, it } from "vitest";
import {
  createReferenceScanner,
  type ReferenceScannerPorts,
} from "../../../src/app/references/reference-scanner";

const NOW = 1_800_000_000_000;
const OLD = NOW - 10_000;
const DOC_COUNT = 300;
const LINES_PER_DOC = 500;

/**
 * 生成 300 篇、每篇约 500 行的合成工作区。
 *
 * 每篇文档引用下一篇（最后一篇回指第一篇），所以图谱不是退化形态，
 * 但同时保证「内容未变」时令牌可命中原有缓存。
 */
function buildWorkspace() {
  const files = new Map<
    string,
    { markdown: string; mtimeMs: number; size: number; version: string }
  >();
  for (let index = 0; index < DOC_COUNT; index += 1) {
    const path = `/workspace/docs/doc-${index}.md`;
    const next = `/workspace/docs/doc-${(index + 1) % DOC_COUNT}.md`;
    const body = Array.from({ length: LINES_PER_DOC }, (_, line) => `第 ${line} 行正文内容`).join(
      "\n",
    );
    const markdown = `# 文档 ${index}\n\n[下一篇](${next})\n\n${body}\n`;
    files.set(path, {
      markdown,
      mtimeMs: OLD,
      size: markdown.length,
      version: `v-${index}`,
    });
  }
  return files;
}

function createPorts(files: ReturnType<typeof buildWorkspace>) {
  const counters = { reads: 0, listed: 0 };
  const ports: ReferenceScannerPorts = {
    listMarkdownPaths: async () => {
      counters.listed += 1;
      return [...files].map(([path, file]) => ({
        path,
        mtimeMs: file.mtimeMs,
        size: file.size,
      }));
    },
    readMarkdownFile: async (path) => {
      const file = files.get(path);
      if (!file) throw new Error(`missing ${path}`);
      counters.reads += 1;
      return { markdown: file.markdown, version: file.version };
    },
    checkPathExists: async (path) => files.has(path),
  };
  return { ports, counters, files };
}

describe("reference scanner performance baseline", () => {
  it(`首次扫描 ${DOC_COUNT} 篇后差量重扫只重读变化文件`, async () => {
    const files = buildWorkspace();
    const { ports, counters } = createPorts(files);
    const scanner = createReferenceScanner({ ports, now: () => NOW });

    const firstStart = performance.now();
    const first = await scanner.scan("/workspace");
    const firstMs = performance.now() - firstStart;

    expect(first.cancelled).toBe(false);
    expect(first.documents).toHaveLength(DOC_COUNT);
    expect(counters.reads).toBe(DOC_COUNT);

    // 只改动一篇：令牌变化 → 只有它需要重新读取。
    const changedPath = "/workspace/docs/doc-7.md";
    const changed = files.get(changedPath)!;
    changed.markdown = `${changed.markdown}\n[新增](../extra.md)\n`;
    changed.mtimeMs = NOW;
    changed.size = changed.markdown.length;
    changed.version = "v-7-changed";

    const secondStart = performance.now();
    const second = await scanner.scan("/workspace");
    const secondMs = performance.now() - secondStart;

    expect(second.cancelled).toBe(false);
    expect(counters.reads).toBe(DOC_COUNT + 1);
    expect(secondMs).toBeLessThan(3000);
    expect(firstMs).toBeLessThan(30_000);

    // 缓存只留令牌与抽取结果，不持有正文。
    for (const entry of scanner.peekCache().values()) {
      expect(entry).not.toHaveProperty("markdown");
      expect(entry.references.length).toBeGreaterThan(0);
    }

    // 实测值随测试输出保留，便于后续比较。
    console.log(
      `[reference-scanner] first=${firstMs.toFixed(0)}ms second=${secondMs.toFixed(0)}ms reads=${counters.reads}`,
    );
  }, 60_000);
});
