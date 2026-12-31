/**
 * @file server.mjs
 * @description 生产 dist 的本地静态服务器（仅测量用）。
 *
 * 为什么不用 `vite preview`：
 * - 测量需要可控的缓存头（index.html no-cache、Hashed assets immutable）与
 *   gzip 传输，才能真实区分 cold / warm，并让请求字节接近生产 CDN；
 * - 需要在同一进程里启动/停止并在失败中止时可靠清理，不残留后台进程。
 *
 * 只监听 127.0.0.1，端口 0 由系统分配；不写文件、不改产物。
 */

import http from "node:http";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
  ".xml",
]);

function normalizeUrlPath(urlPath) {
  try {
    return decodeURIComponent(urlPath);
  } catch {
    return urlPath;
  }
}

function fileResponseCacheKey(absolutePath, compress) {
  return `${absolutePath}:${compress ? "gzip" : "identity"}`;
}

function createHandler({ root, basePath }) {
  const absoluteRoot = resolve(root);
  const normalizedBase = basePath.startsWith("/") ? basePath : `/${basePath}`;
  const baseWithoutTrailing = normalizedBase.replace(/\/+$/u, "");
  const cache = new Map();

  const loadFile = (absolutePath, compress) => {
    const key = fileResponseCacheKey(absolutePath, compress);
    const cached = cache.get(key);
    if (cached) return cached;
    const raw = readFileSync(absolutePath);
    const extension = extname(absolutePath).toLowerCase();
    const useGzip = compress && COMPRESSIBLE_EXTENSIONS.has(extension);
    const body = useGzip ? gzipSync(raw) : raw;
    const etag = `"${createHash("sha1").update(body).digest("hex")}${useGzip ? "-gzip" : ""}"`;
    const entry = {
      body,
      etag,
      encoding: useGzip ? "gzip" : null,
      contentType: MIME_TYPES[extension] ?? "application/octet-stream",
    };
    cache.set(key, entry);
    return entry;
  };

  return (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Method Not Allowed");
      return;
    }
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = normalizeUrlPath(requestUrl.pathname);
    const isInsideBase =
      normalizedBase === "/" ||
      pathname === baseWithoutTrailing ||
      pathname.startsWith(`${baseWithoutTrailing}/`);
    if (!isInsideBase) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not Found");
      return;
    }
    let relativePath =
      normalizedBase === "/"
        ? pathname.replace(/^\/+/u, "")
        : pathname.slice(normalizedBase.length);
    if (relativePath === "" || relativePath.endsWith("/")) {
      relativePath = `${relativePath}index.html`;
    }
    let absolutePath = resolve(join(absoluteRoot, relativePath));
    const rootWithSeparator = absoluteRoot.endsWith(sep) ? absoluteRoot : `${absoluteRoot}${sep}`;
    if (absolutePath !== absoluteRoot && !absolutePath.startsWith(rootWithSeparator)) {
      response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Forbidden");
      return;
    }
    if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
      // SPA fallback：只有无扩展名的路径才回退到 index.html。
      if (!extname(relativePath)) {
        relativePath = "index.html";
        absolutePath = resolve(join(absoluteRoot, relativePath));
      } else {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not Found");
        return;
      }
    }

    const acceptEncoding = String(request.headers["accept-encoding"] ?? "");
    const wantsGzip = acceptEncoding.includes("gzip");
    const file = loadFile(absolutePath, wantsGzip);
    const headers = {
      "Content-Type": file.contentType,
      ETag: file.etag,
      Vary: "Accept-Encoding",
      "Cache-Control":
        relativePath === "index.html" || relativePath.endsWith(".html")
          ? "no-cache"
          : relativePath.startsWith("assets/")
            ? "public, max-age=31536000, immutable"
            : "public, max-age=3600",
    };
    if (file.encoding) headers["Content-Encoding"] = file.encoding;
    const ifNoneMatch = request.headers["if-none-match"];
    if (ifNoneMatch && ifNoneMatch.split(",").some((tag) => tag.trim() === file.etag)) {
      response.writeHead(304, headers);
      response.end();
      return;
    }
    headers["Content-Length"] = String(file.body.byteLength);
    response.writeHead(200, headers);
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    response.end(file.body);
  };
}

/**
 * 启动静态服务器并返回关闭函数。
 * @param {{root: string, basePath?: string, host?: string, port?: number}} options
 */
export async function startStaticServer({ root, basePath = "/", host = "127.0.0.1", port = 0 }) {
  const normalizedBase = basePath.endsWith("/") ? basePath : `${basePath}/`;
  const server = http.createServer(createHandler({ root, basePath: normalizedBase }));
  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolvePromise());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("静态服务器未能分配 TCP 端口");
  }
  const origin = `http://${host}:${address.port}`;
  const url = `${origin}${normalizedBase}`;
  return {
    origin,
    url,
    port: address.port,
    basePath: normalizedBase,
    close: () =>
      new Promise((resolvePromise, reject) => {
        server.close((error) => (error ? reject(error) : resolvePromise()));
        // 清掉 keep-alive 连接，保证失败中止也能立刻释放端口。
        server.closeAllConnections?.();
      }),
  };
}
