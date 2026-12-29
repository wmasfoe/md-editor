import { createHash } from "node:crypto";
import { mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import { createWorkspaceTextSearch } from "../../../src/app/search/workspace-search";
import { createWorkspaceSearchPorts } from "../../../src/app/search/workspace-search-scope";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  type WorkspaceSearchPorts,
} from "../../../src/app/search/workspace-search-types";

const MEDIUM_BYTES = 16 * 1024;
const LARGE_BYTES = 1536 * 1024;
const OVER_LIMIT_BYTES = 3 * 1024 * 1024;
const MARKER = "独特 Needle 😀";
const filler = Buffer.from("合成 Markdown 日志，包含 emoji 😀 和 CRLF。\r\n");

function makeBody(size: number, hasMatch: boolean): Buffer {
  // Fill with complete UTF-8 lines and pad the final bytes with ASCII.
  const body = Buffer.alloc(size, " ");
  const header = Buffer.from(hasMatch ? `# ${MARKER}\r\n` : "# Fixture\r\n");
  header.copy(body);
  const bodyEnd = size - ((size - header.length) % filler.length);
  body.fill(filler, header.length, bodyEnd);
  return body;
}

async function writeFixtures(root: string, count: number) {
  const children: MarkdownFileTreeNode[] = [];
  let storedBytes = 0;
  let readableBytes = 0;
  let expectedMatches = 0;
  let largeFiles = 0;
  let skippedFiles = 0;
  for (let index = 0; index < count; index += 1) {
    const skipped = index % 250 === 249;
    const large = index % 250 === 248;
    const size = skipped ? OVER_LIMIT_BYTES : large ? LARGE_BYTES : MEDIUM_BYTES;
    const hasMatch = index % 100 === 0;
    const name = `sample-${index}.${index % 2 === 0 ? "md" : "mdx"}`;
    const path = join(root, name);
    await writeFile(path, makeBody(size, hasMatch));
    children.push({ kind: "markdown", name, path, size });
    storedBytes += size;
    if (skipped) skippedFiles += 1;
    else readableBytes += size;
    if (large) largeFiles += 1;
    if (hasMatch) expectedMatches += 1;
  }
  const folder: MarkdownFolder = {
    rootPath: root,
    rootName: "synthetic",
    tree: { kind: "directory", name: "synthetic", path: root, children },
  };
  return { folder, storedBytes, readableBytes, largeFiles, skippedFiles, expectedMatches };
}

const fmt = (value: number) => Number(value.toFixed(2));
const toMiB = (value: number) => fmt(value / (1024 * 1024));
const p95 = (samples: number[]) =>
  samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];

it.skipIf(process.env.WORKSPACE_SEARCH_BENCH !== "1").each([1000, 10000])(
  "measures a synthetic %i-document workspace",
  async (count) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "ink-workspace-search-bench-")));
    try {
      const { folder, storedBytes, readableBytes, largeFiles, skippedFiles, expectedMatches } =
        await writeFixtures(root, count);
      let active = 0;
      let maxActive = 0;
      let readCalls = 0;
      let readBytes = 0;
      let finishDrain: (() => void) | undefined;
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      // This is a local-disk Node port for repeatable engine measurements. The real
      // Tauri handle checks and race decisions are tested in file_commands/search.rs.
      const read: WorkspaceSearchPorts["read"] = async (_, path) => {
        active += 1;
        readCalls += 1;
        maxActive = Math.max(maxActive, active);
        try {
          const filePath = await realpath(path);
          const file = await open(filePath);
          try {
            const { size } = await file.stat();
            if (size > WORKSPACE_SEARCH_MAX_BYTES) return { kind: "skipped", reason: "too-large" };
            const buffer = Buffer.allocUnsafe(size);
            const { bytesRead } = await file.read(buffer, 0, size, 0);
            const bytes = buffer.subarray(0, bytesRead);
            readBytes += bytesRead;
            return {
              kind: "read",
              document: {
                filePath,
                markdown: decoder.decode(bytes),
                version: createHash("sha256").update(bytes).digest("hex"),
              },
            };
          } finally {
            await file.close();
          }
        } finally {
          active -= 1;
          if (active === 0) {
            finishDrain?.();
            finishDrain = undefined;
          }
        }
      };
      const search = createWorkspaceTextSearch(
        createWorkspaceSearchPorts({
          getFolder: () => folder,
          getWorkspaceSession: () => 1,
          getDocument: () => ({
            filePath: join(root, "not-in-tree.md"),
            markdown: "",
            documentGeneration: 1,
            contentRevision: 1,
          }),
          subscribeToFolder: () => () => {},
          subscribeToDocument: () => () => {},
          expectedVersionFor: () => undefined,
          pathStyle: "posix",
          read,
        }),
      );
      const baselineRss = process.memoryUsage.rss();
      let peakRss = baselineRss;
      const sampleRss = () => {
        peakRss = Math.max(peakRss, process.memoryUsage.rss());
      };
      const sampler = setInterval(sampleRss, 4);
      try {
        const startedAt = performance.now();
        let firstMatchMs = -1;
        const cold = search.start({ query: MARKER }, (batch) => {
          if (firstMatchMs < 0 && batch.groups.length) firstMatchMs = performance.now() - startedAt;
          sampleRss();
        });
        const result = await cold.done;
        const coldMs = performance.now() - startedAt;
        expect(firstMatchMs).toBeGreaterThan(0);
        expect(result.status).toBe("complete");
        expect(result.progress).toMatchObject({
          totalMatches: expectedMatches,
          matchedFiles: expectedMatches,
        });
        expect(result.progress.issueCounts["too-large"]).toBe(skippedFiles);
        expect(readCalls).toBe(count);
        expect(readBytes).toBe(readableBytes);
        const scanPeakRss = peakRss;

        // Input ticks arrive every 16 ms while scans are active. Measure delivery
        // overshoot and the synchronous time spent starting the replacement query.
        const deliveryLag: number[] = [];
        const handlerTime: number[] = [];
        let staleBatches = 0;
        const onBatch = ({ generation }: { generation: number }) => {
          if (!search.isCurrent(generation)) staleBatches += 1;
        };
        let current = search.start({ query: "absent-0" }, onBatch);
        for (let tick = 1; tick <= 24; tick += 1) {
          const scheduledAt = performance.now() + 16;
          await delay(16);
          const receivedAt = performance.now();
          deliveryLag.push(Math.max(0, receivedAt - scheduledAt));
          const superseded = current;
          current = search.start({ query: `absent-${tick}` }, onBatch);
          handlerTime.push(performance.now() - receivedAt);
          expect((await superseded.done).status).toBe("cancelled");
        }
        const activeAtCancel = active;
        const beforeCancel = readCalls;
        const cancelAt = performance.now();
        search.cancel();
        expect((await current.done).status).toBe("cancelled");
        const cancelMs = performance.now() - cancelAt;
        if (active > 0) {
          await new Promise<void>((resolve) => {
            finishDrain = resolve;
          });
        }
        const drainMs = performance.now() - cancelAt;
        expect(readCalls).toBe(beforeCancel);
        expect(staleBatches).toBe(0);
        expect(maxActive).toBe(6);
        console.log(
          "[workspace-search]",
          JSON.stringify({
            count,
            storedBytes,
            readableBytes,
            largeFiles,
            skippedFiles,
            coldMs: fmt(coldMs),
            firstMatchMs: fmt(firstMatchMs),
            matchedFiles: expectedMatches,
            inputP95LagMs: fmt(p95(deliveryLag)),
            inputMaxLagMs: fmt(Math.max(...deliveryLag)),
            handlerP95Ms: fmt(p95(handlerTime)),
            scanPeakRssMiB: toMiB(scanPeakRss),
            rssBaselineMiB: toMiB(baselineRss),
            totalPeakRssMiB: toMiB(peakRss),
            activeAtCancel,
            maxActive,
            cancelMs: fmt(cancelMs),
            drainMs: fmt(drainMs),
            staleBatches,
          }),
        );
      } finally {
        clearInterval(sampler);
        search.dispose();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  120_000,
);
