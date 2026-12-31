import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startStaticServer } from "./server.mjs";

async function withTempDist(callback) {
  const root = mkdtempSync(join(tmpdir(), "md-editor-perf-server-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), "<html><body>index</body></html>");
  writeFileSync(join(root, "assets/app.js"), "console.log('hello');");
  try {
    return await callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("静态服务器按 base 提供 gzip、缓存头与 ETag 304，并可干净关闭", async () => {
  await withTempDist(async (root) => {
    const server = await startStaticServer({ root, basePath: "/playground/" });
    try {
      assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/playground\/$/u);
      const indexResponse = await fetch(server.url);
      assert.equal(indexResponse.status, 200);
      assert.equal(indexResponse.headers.get("cache-control"), "no-cache");

      const gzipResponse = await fetch(`${server.url}assets/app.js`, {
        headers: { "Accept-Encoding": "gzip" },
      });
      assert.equal(gzipResponse.status, 200);
      assert.equal(gzipResponse.headers.get("content-encoding"), "gzip");
      assert.equal(
        gzipResponse.headers.get("cache-control"),
        "public, max-age=31536000, immutable",
      );
      assert.match(await gzipResponse.text(), /hello/u);
      const etag = gzipResponse.headers.get("etag");
      assert.ok(etag);

      const notModified = await fetch(`${server.url}assets/app.js`, {
        headers: { "Accept-Encoding": "gzip", "If-None-Match": etag },
      });
      assert.equal(notModified.status, 304);

      const missing = await fetch(`${server.url}assets/missing.js`);
      assert.equal(missing.status, 404);
    } finally {
      await server.close();
    }
    await assert.rejects(fetch(server.url));
  });
});
