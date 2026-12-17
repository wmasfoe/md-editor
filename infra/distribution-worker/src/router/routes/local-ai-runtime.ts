/**
 * @file local-ai-runtime.ts
 * @description 本地推理运行时（llama.cpp）按需下载分发路由。
 *
 * 公开契约（与桌面端运行时下载器（配套 PR #379）、scripts/release/local-ai-runtime-contract.mjs 保持一致）：
 * - `GET /inkpoint/ai/runtime/manifest.json`：运行时清单，短缓存，发版后主动 purge；
 * - `GET /inkpoint/ai/runtime/manifest.json.sig`：清单的 Tauri minisign 签名，短缓存；
 * - `GET /inkpoint/ai/runtime/<runtimeVersion>/<runtimeVersion>-<platformKey>.tar.gz`：
 *   不可变归档，支持 Range 断点续传。
 *
 * R2 key 与公开路径一一对应：
 * `inkpoint/ai/runtime/manifest.json`、`inkpoint/ai/runtime/manifest.json.sig`、
 * `inkpoint/ai/runtime/<runtimeVersion>/<archive>`。
 *
 * 该路由族完全自包含：严格校验路径后只读固定 R2 key，绝不回源 GitHub、绝不代理任意 URL；
 * 前缀下任何非法/未知子路径都直接返回 404，避免落入历史 `/:app/:version/:filename`
 * 或四段下载路由。运行时归档不计入桌面安装包下载统计。
 */

import { serveR2BucketObject } from "../../distribution/object-responses.ts";
import type { RouterContext } from "../context.ts";

export const LOCAL_AI_RUNTIME_PREFIX = "/inkpoint/ai/runtime";
export const LOCAL_AI_RUNTIME_R2_PREFIX = "inkpoint/ai/runtime";

/** 与 scripts/release/local-ai-runtime-contract.mjs 的 RUNTIME_PLATFORM_KEYS 对齐。 */
export const LOCAL_AI_RUNTIME_PLATFORM_KEYS = [
  "linux-aarch64",
  "linux-x86_64",
  "macos-aarch64",
  "windows-x86_64",
] as const;

const RUNTIME_VERSION_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;

export function isLocalAiRuntimeVersion(value: string): boolean {
  return RUNTIME_VERSION_PATTERN.test(value);
}

/** 归档名必须严格为 `<runtimeVersion>-<已知 platformKey>.tar.gz`。 */
export function isLocalAiRuntimeArchiveName(version: string, archive: string): boolean {
  return LOCAL_AI_RUNTIME_PLATFORM_KEYS.some((key) => archive === `${version}-${key}.tar.gz`);
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}

export async function handleLocalAiRuntimeRoutes(
  context: RouterContext,
): Promise<Response | undefined> {
  const { path, env, request, respond } = context;

  if (path !== LOCAL_AI_RUNTIME_PREFIX && !path.startsWith(`${LOCAL_AI_RUNTIME_PREFIX}/`)) {
    return undefined;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse({ error: "Method Not Allowed" }, 405);
  }

  // 1. 清单与签名：固定 key，短缓存；R2 原始字节直出，保证签名覆盖的字节不被改写。
  if (path === `${LOCAL_AI_RUNTIME_PREFIX}/manifest.json`) {
    const key = `${LOCAL_AI_RUNTIME_R2_PREFIX}/manifest.json`;
    const object = env.RELEASE_BUCKET ? await env.RELEASE_BUCKET.get(key) : null;
    if (!object) {
      return jsonResponse({ error: "Local AI runtime manifest not found", key }, 404);
    }
    const bytes = await object.arrayBuffer();
    return respond(
      new Response(bytes, {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(bytes.byteLength),
        },
      }),
    );
  }

  if (path === `${LOCAL_AI_RUNTIME_PREFIX}/manifest.json.sig`) {
    const key = `${LOCAL_AI_RUNTIME_R2_PREFIX}/manifest.json.sig`;
    const object = env.RELEASE_BUCKET ? await env.RELEASE_BUCKET.get(key) : null;
    if (!object) {
      return jsonResponse({ error: "Local AI runtime manifest signature not found", key }, 404);
    }
    const bytes = await object.arrayBuffer();
    return respond(
      new Response(bytes, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": String(bytes.byteLength),
        },
      }),
    );
  }

  // 2. 版本化归档：严格校验路径模式，只允许已知平台 key 的 .tar.gz。
  const relative = path.slice(LOCAL_AI_RUNTIME_PREFIX.length + 1);
  const segments = relative.split("/");
  if (segments.length !== 2) {
    return jsonResponse({ error: "Local AI runtime archive not found" }, 404);
  }
  const [version, archive] = segments;
  if (!isLocalAiRuntimeVersion(version) || !isLocalAiRuntimeArchiveName(version, archive)) {
    return jsonResponse({ error: "Local AI runtime archive not found" }, 404);
  }

  const key = `${LOCAL_AI_RUNTIME_R2_PREFIX}/${version}/${archive}`;
  const hit = await serveR2BucketObject(env.RELEASE_BUCKET, key, request, {
    contentType: "application/gzip",
    isImmutable: true,
  });
  if (!hit) {
    return jsonResponse({ error: "Local AI runtime archive not found", key }, 404);
  }
  // 运行时组件不属于桌面安装包：不调用 trackDownload，避免污染桌面端下载统计。
  return hit;
}
