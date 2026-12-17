import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/router.ts";
import type { Env } from "../src/types.ts";

const MANIFEST_KEY = "inkpoint/ai/runtime/manifest.json";
const SIGNATURE_KEY = "inkpoint/ai/runtime/manifest.json.sig";
const RUNTIME_VERSION = "llama-b9789-r1";
const ARCHIVE_NAME = `${RUNTIME_VERSION}-linux-x86_64.tar.gz`;
const ARCHIVE_PATH = `/inkpoint/ai/runtime/${RUNTIME_VERSION}/${ARCHIVE_NAME}`;
const ARCHIVE_KEY = `inkpoint/ai/runtime/${RUNTIME_VERSION}/${ARCHIVE_NAME}`;

function textObject(text: string, etag = '"etag-text"') {
  const bytes = new TextEncoder().encode(text);
  return {
    body: bytes,
    size: bytes.byteLength,
    httpEtag: etag,
    arrayBuffer: async () => bytes.slice().buffer,
    writeHttpMetadata: (_headers: Headers) => {},
  } as unknown as R2ObjectBody;
}

const rangePayload = "0123456789";

function makeRangeBucket() {
  const requestedKeys: string[] = [];
  const bucket = {
    get: async (
      key: string,
      options?: { range?: { offset?: number; length?: number; suffix?: number } },
    ) => {
      requestedKeys.push(key);
      if (key !== ARCHIVE_KEY) return null;
      let body = rangePayload;
      const range = options?.range;
      if (range) {
        if (typeof range.suffix === "number") {
          body = rangePayload.slice(Math.max(0, rangePayload.length - range.suffix));
        } else if (typeof range.offset === "number") {
          body = rangePayload.slice(
            range.offset,
            range.offset + (range.length ?? rangePayload.length),
          );
        }
      }
      return {
        body,
        size: body.length,
        httpEtag: '"etag-runtime-archive"',
        writeHttpMetadata: (_headers: Headers) => {},
      } as unknown as R2ObjectBody;
    },
    head: async (key: string) =>
      key === ARCHIVE_KEY
        ? ({ size: rangePayload.length, httpEtag: '"etag-runtime-archive"' } as unknown as R2Object)
        : null,
  };
  return { bucket: bucket as unknown as R2Bucket, requestedKeys };
}

describe("Local AI runtime distribution routes", () => {
  beforeEach(() => {
    // 运行时路由绝不回源 GitHub 或代理任意上游；任何未显式允许的 fetch 都视为回归。
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const target =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      throw new Error(`测试禁止真实网络访问：${target}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("serves manifest.json and manifest.json.sig from fixed R2 keys with short cache headers", async () => {
    const manifest = '{"schemaVersion":1,"runtimeVersion":"llama-b9789-r1"}\n';
    const signature = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=\n";
    const requestedKeys: string[] = [];
    const env: Env = {
      DEFAULT_APP: "inkpoint",
      RELEASE_BUCKET: {
        get: async (key: string) => {
          requestedKeys.push(key);
          if (key === MANIFEST_KEY) return textObject(manifest, '"etag-manifest"');
          if (key === SIGNATURE_KEY) return textObject(signature, '"etag-signature"');
          return null;
        },
      } as unknown as R2Bucket,
    };

    const manifestRes = await handleRequest(
      new Request("https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json"),
      env,
    );
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("Content-Type")).toContain("application/json");
    expect(manifestRes.headers.get("Cache-Control")).toBe(
      "public, max-age=60, s-maxage=600, stale-while-revalidate=86400",
    );
    expect(manifestRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(manifestRes.headers.get("Content-Length")).toBe(String(manifest.length));
    expect(await manifestRes.text()).toBe(manifest);

    const sigRes = await handleRequest(
      new Request("https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json.sig"),
      env,
    );
    expect(sigRes.status).toBe(200);
    expect(sigRes.headers.get("Content-Type")).toContain("text/plain");
    expect(sigRes.headers.get("Cache-Control")).toBe(
      "public, max-age=60, s-maxage=600, stale-while-revalidate=86400",
    );
    expect(await sigRes.text()).toBe(signature);
    expect(requestedKeys).toEqual([MANIFEST_KEY, SIGNATURE_KEY]);
  });

  it("returns 404 JSON when manifest or signature is absent from R2", async () => {
    const env: Env = {
      DEFAULT_APP: "inkpoint",
      RELEASE_BUCKET: { get: async () => null } as unknown as R2Bucket,
    };
    for (const path of ["manifest.json", "manifest.json.sig"]) {
      const res = await handleRequest(
        new Request(`https://download.jiaqi.im/inkpoint/ai/runtime/${path}`),
        env,
      );
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("Local AI runtime");
    }
  });

  it("serves immutable runtime archives with ETag, Content-Length and no desktop analytics", async () => {
    const waitUntilCalls: Promise<unknown>[] = [];
    const analyticsBind = vi.fn();
    const { bucket, requestedKeys } = makeRangeBucket();
    const env: Env = {
      DEFAULT_APP: "inkpoint",
      RELEASE_BUCKET: bucket,
      DOWNLOAD_ANALYTICS: {
        prepare: () => {
          analyticsBind();
          return { bind: () => ({ run: async () => undefined }) };
        },
      } as unknown as D1Database,
    };
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => waitUntilCalls.push(promise),
    } as unknown as ExecutionContext;

    const res = await handleRequest(
      new Request(`https://download.jiaqi.im${ARCHIVE_PATH}`, {
        headers: { "CF-Connecting-IP": "203.0.113.1" },
      }),
      env,
      ctx,
    );
    await Promise.all(waitUntilCalls);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/gzip");
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=2592000, s-maxage=31536000, immutable",
    );
    expect(res.headers.get("ETag")).toBe('"etag-runtime-archive"');
    expect(res.headers.get("Content-Length")).toBe(String(rangePayload.length));
    expect(res.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await res.text()).toBe(rangePayload);
    expect(requestedKeys).toEqual([ARCHIVE_KEY]);
    expect(analyticsBind).not.toHaveBeenCalled();
    expect(waitUntilCalls).toHaveLength(0);
  });

  it("supports Range 206 and unsatisfiable 416 responses for runtime archives", async () => {
    const { bucket } = makeRangeBucket();
    const env: Env = { DEFAULT_APP: "inkpoint", RELEASE_BUCKET: bucket };

    const partial = await handleRequest(
      new Request(`https://download.jiaqi.im${ARCHIVE_PATH}`, {
        headers: { Range: "bytes=5-9" },
      }),
      env,
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Content-Range")).toBe(`bytes 5-9/${rangePayload.length}`);
    expect(partial.headers.get("Content-Length")).toBe("5");
    expect(partial.headers.get("Accept-Ranges")).toBe("bytes");
    expect(partial.headers.get("ETag")).toBe('"etag-runtime-archive"');
    expect(await partial.text()).toBe("56789");

    const unsatisfiable = await handleRequest(
      new Request(`https://download.jiaqi.im${ARCHIVE_PATH}`, {
        headers: { Range: `bytes=${rangePayload.length}-` },
      }),
      env,
    );
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get("Content-Range")).toBe(`bytes */${rangePayload.length}`);
  });

  it("returns 404 JSON without GitHub fallback when an archive is missing in R2", async () => {
    const env: Env = {
      DEFAULT_APP: "inkpoint",
      RELEASE_BUCKET: {
        get: async () => null,
        head: async () => null,
      } as unknown as R2Bucket,
    };

    const res = await handleRequest(new Request(`https://download.jiaqi.im${ARCHIVE_PATH}`), env);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; key: string };
    expect(body.error).toContain("Local AI runtime archive not found");
    expect(body.key).toBe(ARCHIVE_KEY);
  });

  it("rejects invalid runtime paths and never falls through to legacy download routes", async () => {
    const get = vi.fn(async () => null);
    const env: Env = {
      DEFAULT_APP: "inkpoint",
      GITHUB_REPO: "wmasfoe/md-editor",
      RELEASE_BUCKET: { get } as unknown as R2Bucket,
    };

    const invalidPaths = [
      "/inkpoint/ai/runtime",
      "/inkpoint/ai/runtime/",
      `/inkpoint/ai/runtime/${RUNTIME_VERSION}`,
      `/inkpoint/ai/runtime/${RUNTIME_VERSION}/${RUNTIME_VERSION}-macos-x86_64.tar.gz`,
      `/inkpoint/ai/runtime/${RUNTIME_VERSION}/llama-b9789-r2-macos-aarch64.tar.gz`,
      `/inkpoint/ai/runtime/LLAMA-${RUNTIME_VERSION}/${ARCHIVE_NAME}`,
      `/inkpoint/ai/runtime/${RUNTIME_VERSION}/${ARCHIVE_NAME}/extra`,
      "/inkpoint/ai/runtime/0.10.2/Inkpoint_0.10.2_aarch64.dmg",
      "/inkpoint/ai/runtime/0.10.2/Inkpoint.app.tar.gz",
    ];

    for (const path of invalidPaths) {
      const res = await handleRequest(new Request(`https://download.jiaqi.im${path}`), env);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("Local AI runtime");
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects non-GET methods on runtime routes", async () => {
    const res = await handleRequest(
      new Request("https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json", {
        method: "POST",
      }),
      { DEFAULT_APP: "inkpoint" },
    );
    expect(res.status).toBe(405);
  });
});
