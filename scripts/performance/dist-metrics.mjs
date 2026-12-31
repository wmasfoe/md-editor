/**
 * @file dist-metrics.mjs
 * @description 生产构建产物（dist）静态资源与启动 JS 依赖图测量。
 *
 * 与现有 `apps/desktop/scripts/code-language-bundle-probe.mjs` 的关系：
 * - 桌面端既有探针继续作为「启动 JS / 全量 JS gzip」的权威口径与预算检查，
 *   本模块只负责通用 dist 扫描并解析既有探针输出，不修改其基线或 3% headroom。
 * - Web 应用没有对应的 Rollup boot 探针，这里用生产 `index.html` 的
 *   `<script type="module">` / `<link rel="modulepreload">` 作为入口种子，
 *   递归跟踪构建产物里的静态 import（排除动态 `import()`），得到「静态启动 JS」。
 *
 * 所有 gzip 字节数使用 Node `zlib.gzipSync` 默认参数，与现有探针一致。
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const CSS_EXTENSIONS = new Set([".css"]);
const FONT_EXTENSIONS = new Set([".woff", ".woff2", ".ttf", ".otf", ".eot"]);
const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".ico",
  ".avif",
]);
const HTML_EXTENSIONS = new Set([".html", ".htm"]);

/** 按扩展名归类静态资源。 */
export function categorizeAsset(filePath) {
  const extension = extname(filePath).toLowerCase();
  if (JS_EXTENSIONS.has(extension)) return "js";
  if (CSS_EXTENSIONS.has(extension)) return "css";
  if (FONT_EXTENSIONS.has(extension)) return "fonts";
  if (IMAGE_EXTENSIONS.has(extension)) return "images";
  if (HTML_EXTENSIONS.has(extension)) return "html";
  return "other";
}

function toPosixPath(path) {
  return path.split(sep).join("/");
}

function walkFiles(root, current = root, collected = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const absolutePath = join(current, entry.name);
    if (entry.isDirectory()) {
      walkFiles(root, absolutePath, collected);
    } else if (entry.isFile()) {
      collected.push({ absolutePath, relativePath: toPosixPath(relative(root, absolutePath)) });
    }
  }
  return collected;
}

/**
 * 解析 index.html 中的 script/link 引用。
 * 不依赖 HTML 解析库：生产构建由 Vite 生成，标签形态稳定；测试夹具覆盖常见写法。
 */
export function parseHtmlReferences(html) {
  const scripts = [];
  const modulePreloads = [];
  const stylesheets = [];

  for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gu)) {
    scripts.push(match[1]);
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gu)) {
    const tag = match[0];
    const href = /\bhref\s*=\s*["']([^"']+)["']/u.exec(tag)?.[1];
    if (!href) continue;
    const rel = /\brel\s*=\s*["']([^"']+)["']/u.exec(tag)?.[1]?.toLowerCase() ?? "";
    if (rel.split(/\s+/u).includes("modulepreload")) {
      modulePreloads.push(href);
    } else if (rel.split(/\s+/u).includes("stylesheet")) {
      stylesheets.push(href);
    }
  }

  return { scripts, modulePreloads, stylesheets };
}

/**
 * 从引用路径推断构建 base（例如 `/playground/assets/main.js` → `/playground/`）。
 * 找不到统一前缀时返回 `/`，由调用方显式覆盖。
 */
export function detectBasePathFromReferences(references) {
  const candidates = references.filter(Boolean);
  for (const reference of candidates) {
    if (/^https?:\/\//u.test(reference)) continue;
    const marker = reference.indexOf("assets/");
    if (marker < 0) continue;
    const prefix = reference.slice(0, marker);
    if (prefix === "") return "/";
    if (prefix.startsWith("/") && prefix.endsWith("/")) return prefix;
    if (prefix.startsWith("./")) return "/";
  }
  return "/";
}

/** 将 HTML 引用转换为 dist 内相对路径。 */
export function resolveDistRelativePath(reference, basePath = "/") {
  const cleaned = reference.split(/[?#]/u)[0];
  if (!cleaned) return null;
  if (/^https?:\/\//u.test(cleaned)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(cleaned);
  } catch {
    decoded = cleaned;
  }
  if (decoded.startsWith(basePath)) {
    const stripped = decoded.slice(basePath.length);
    return stripped === "" ? "index.html" : stripped.replace(/^\/+/u, "");
  }
  if (decoded.startsWith("/")) {
    return decoded.replace(/^\/+/u, "");
  }
  return decoded.replace(/^\.\//u, "");
}

const STATIC_IMPORT_PATTERN = /(?:import|export)(?:[^"'()]*?\bfrom\s*|\s*)["']([^"']+)["']/gu;

/** 抽取一个 JS 文件里的静态相对导入（排除动态 import() 与裸模块名）。 */
export function extractStaticRelativeImports(source) {
  const imports = [];
  for (const match of source.matchAll(STATIC_IMPORT_PATTERN)) {
    const specifier = match[1];
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
    if (!/\.(?:m?js|cjs)(?:[?#].*)?$/u.test(specifier)) continue;
    imports.push(specifier.split(/[?#]/u)[0]);
  }
  return [...new Set(imports)];
}

function resolveRelativeImport(fromRelativePath, specifier) {
  const directory = fromRelativePath.includes("/")
    ? fromRelativePath.slice(0, fromRelativePath.lastIndexOf("/"))
    : "";
  const parts = `${directory}/${specifier}`.split("/");
  const stack = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join("/");
}

function readGzipBytes(absolutePath, buffer) {
  return gzipSync(buffer).byteLength;
}

function sumDetails(details) {
  return {
    files: details.length,
    bytes: details.reduce((sum, detail) => sum + detail.bytes, 0),
    gzipBytes: details.reduce((sum, detail) => sum + detail.gzipBytes, 0),
  };
}

/**
 * 分析一个生产 dist 目录：全量资源分类、字体 CSS、静态启动 JS 图。
 * @param {string} distDir
 */
export function analyzeDist(distDir) {
  const root = resolve(distDir);
  const files = walkFiles(root).map(({ absolutePath, relativePath }) => {
    const buffer = readFileSync(absolutePath);
    const info = statSync(absolutePath);
    return {
      absolutePath,
      relativePath,
      bytes: info.size,
      gzipBytes: readGzipBytes(absolutePath, buffer),
      category: categorizeAsset(relativePath),
      buffer,
    };
  });
  const byRelativePath = new Map(files.map((file) => [file.relativePath, file]));

  const indexFile = byRelativePath.get("index.html");
  const html = indexFile ? indexFile.buffer.toString("utf8") : "";
  const references = parseHtmlReferences(html);
  const basePath = detectBasePathFromReferences([
    ...references.scripts,
    ...references.modulePreloads,
    ...references.stylesheets,
  ]);

  const entrySeeds = new Set();
  for (const reference of [...references.scripts, ...references.modulePreloads]) {
    const relativePath = resolveDistRelativePath(reference, basePath);
    if (relativePath && /\.(?:m?js|cjs)$/u.test(relativePath) && byRelativePath.has(relativePath)) {
      entrySeeds.add(relativePath);
    }
  }

  // 递归收集静态启动 JS：入口脚本 + modulepreload + 它们文件内的静态相对 import。
  const startupJsSet = new Set();
  const queue = [...entrySeeds].toSorted();
  while (queue.length > 0) {
    const relativePath = queue.shift();
    if (startupJsSet.has(relativePath)) continue;
    const file = byRelativePath.get(relativePath);
    if (!file) continue;
    startupJsSet.add(relativePath);
    const imports = extractStaticRelativeImports(file.buffer.toString("utf8"));
    for (const specifier of imports) {
      const importedPath = resolveRelativeImport(relativePath, specifier);
      if (!startupJsSet.has(importedPath) && byRelativePath.has(importedPath)) {
        queue.push(importedPath);
      }
    }
  }
  const startupJsFiles = [...startupJsSet].toSorted();

  const startupCssFiles = references.stylesheets
    .map((reference) => resolveDistRelativePath(reference, basePath))
    .filter((relativePath) => relativePath && byRelativePath.has(relativePath))
    .toSorted();

  const categories = {};
  for (const category of ["js", "css", "fonts", "images", "html", "other"]) {
    categories[category] = { files: 0, bytes: 0, gzipBytes: 0 };
  }
  const fontCssFiles = [];
  let totalBytes = 0;
  let totalGzipBytes = 0;
  for (const file of files) {
    totalBytes += file.bytes;
    totalGzipBytes += file.gzipBytes;
    const category = categories[file.category];
    category.files += 1;
    category.bytes += file.bytes;
    category.gzipBytes += file.gzipBytes;
    if (file.category === "css") {
      const css = file.buffer.toString("utf8");
      const fontFaceCount = (css.match(/@font-face/gu) ?? []).length;
      if (fontFaceCount > 0) {
        fontCssFiles.push({
          path: file.relativePath,
          bytes: file.bytes,
          gzipBytes: file.gzipBytes,
          fontFaceRules: fontFaceCount,
        });
      }
    }
  }

  const startupJsDetails = startupJsFiles.map((relativePath) => {
    const file = byRelativePath.get(relativePath);
    return { path: relativePath, bytes: file.bytes, gzipBytes: file.gzipBytes };
  });
  const startupCssDetails = startupCssFiles.map((relativePath) => {
    const file = byRelativePath.get(relativePath);
    return { path: relativePath, bytes: file.bytes, gzipBytes: file.gzipBytes };
  });
  return {
    distDir: root,
    totalFiles: files.length,
    totalBytes,
    totalGzipBytes,
    basePath,
    html: {
      scripts: references.scripts,
      modulePreloads: references.modulePreloads,
      stylesheets: references.stylesheets,
    },
    startupJs: {
      definition:
        "index.html 的 module script / modulepreload 种子 + 其静态相对 import（不含动态 import()）",
      ...sumDetails(startupJsDetails),
      files: startupJsDetails,
    },
    startupCss: {
      definition: "index.html 的 rel=stylesheet 引用",
      ...sumDetails(startupCssDetails),
      files: startupCssDetails,
    },
    categories,
    fontCss: {
      definition: "包含 @font-face 规则的 CSS 文件",
      files: fontCssFiles.toSorted((left, right) => left.path.localeCompare(right.path)),
      count: fontCssFiles.length,
      bytes: fontCssFiles.reduce((sum, file) => sum + file.bytes, 0),
      gzipBytes: fontCssFiles.reduce((sum, file) => sum + file.gzipBytes, 0),
      fontFaceRules: fontCssFiles.reduce((sum, file) => sum + file.fontFaceRules, 0),
      fontAssetCount: categories.fonts.files,
      fontAssetBytes: categories.fonts.bytes,
    },
    files: files
      .map(({ relativePath, bytes, gzipBytes, category }) => ({
        path: relativePath,
        bytes,
        gzipBytes,
        category,
      }))
      .toSorted((left, right) => left.path.localeCompare(right.path)),
  };
}

/**
 * 解析现有桌面端探针的 stdout：
 * 前段是 JSON 报告，后段是 `[bundle-budget]` 预算判定文本。
 */
export function parseBundleProbeOutput(stdout) {
  const text = String(stdout ?? "");
  const markerIndex = text.indexOf("\n\n[bundle-budget]");
  const jsonPart = markerIndex >= 0 ? text.slice(0, markerIndex) : text;
  const budgetPart = markerIndex >= 0 ? text.slice(markerIndex + 2).trim() : null;
  let report;
  try {
    report = JSON.parse(jsonPart.trim());
  } catch (error) {
    throw new Error(`无法解析既有桌面 bundle 探针输出：${error.message}`, { cause: error });
  }
  const budgetLines = budgetPart ? budgetPart.split("\n") : [];
  const checks = [];
  for (const line of budgetLines) {
    const match = /^\s*(PASS|FAIL)\s+(\w+):\s+(\d+)\s+\/\s+limit\s+(\d+)（基线\s+(\d+)）/u.exec(
      line,
    );
    if (!match) continue;
    checks.push({
      ok: match[1] === "PASS",
      metric: match[2],
      actual: Number(match[3]),
      limit: Number(match[4]),
      baseline: Number(match[5]),
    });
  }
  return { report, budgetLines, checks };
}
