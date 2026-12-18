/**
 * @file router.ts
 * @description 分发 Worker 的请求入口：建立上下文 → 边缘缓存命中 → 按既有顺序分发路由族 → 404。
 *
 * 路由族按职责拆在 `router/routes/` 与 `distribution/`、`releases/` 下（见各自文件头）。
 * **顺序本身有行为语义**：purge/首页 → 版本 API/镜像/updater → 各端 latest/安装脚本 →
 * 跳转/目录/下载，因此这里保持显式顺序调用，不做注册表式重排。
 */

import { handlePluginGitHub } from "./distribution/plugin-github.ts";
import type { Env } from "./types.ts";
import { createRouterContext } from "./router/context.ts";
import { handleCatalogRoutes } from "./router/routes/catalog.ts";
import { handleLatestArtifactsRoutes } from "./router/routes/latest-artifacts.ts";
import { handleLocalAiRuntimeRoutes } from "./router/routes/local-ai-runtime.ts";
import { handleManifestApiRoutes } from "./router/routes/manifest-api.ts";
import { handleSystemRoutes } from "./router/routes/system.ts";

/**
 * 核心请求处理器
 */
export async function handleRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const pluginResponse = await handlePluginGitHub(request, env);
  if (pluginResponse) return pluginResponse;

  const { context, cachedResponse } = await createRouterContext(request, env, ctx);
  if (cachedResponse) {
    return cachedResponse;
  }

  // 本地推理运行时按需下载：必须早于目录/旧下载路由匹配，避免 /inkpoint/ai/runtime/...
  // 被 `/:app/:version/:filename` 等规则误解；该路由族自行拒绝前缀下的非法子路径。
  const localAiRuntimeResponse = await handleLocalAiRuntimeRoutes(context);
  if (localAiRuntimeResponse) {
    return localAiRuntimeResponse;
  }

  const systemResponse = await handleSystemRoutes(context);
  if (systemResponse) {
    return systemResponse;
  }

  const manifestApiResponse = await handleManifestApiRoutes(context);
  if (manifestApiResponse) {
    return manifestApiResponse;
  }

  const latestArtifactResponse = await handleLatestArtifactsRoutes(context);
  if (latestArtifactResponse) {
    return latestArtifactResponse;
  }

  const catalogResponse = await handleCatalogRoutes(context);
  if (catalogResponse) {
    return catalogResponse;
  }

  return new Response(
    JSON.stringify({
      error: "Route not found",
      requestedPath: context.path,
      hint: "Visit / for API and download route documentation",
    }),
    { status: 404, headers: { "Content-Type": "application/json" } },
  );
}
