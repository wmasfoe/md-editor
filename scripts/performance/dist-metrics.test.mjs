import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  analyzeDist,
  categorizeAsset,
  detectBasePathFromReferences,
  extractStaticRelativeImports,
  parseBundleProbeOutput,
  parseHtmlReferences,
  resolveDistRelativePath,
} from "./dist-metrics.mjs";

function withTempDist(callback) {
  const root = mkdtempSync(join(tmpdir(), "md-editor-perf-dist-"));
  try {
    return callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("HTML 引用解析覆盖 module script、modulepreload 与 stylesheet", () => {
  const html = `<!doctype html><html><head>
    <script type="module" crossorigin src="/playground/assets/main-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/playground/assets/dep-def.js">
    <link rel="stylesheet" crossorigin href="/playground/assets/styles-ghi.css">
  </head><body></body></html>`;
  const refs = parseHtmlReferences(html);
  assert.deepEqual(refs.scripts, ["/playground/assets/main-abc.js"]);
  assert.deepEqual(refs.modulePreloads, ["/playground/assets/dep-def.js"]);
  assert.deepEqual(refs.stylesheets, ["/playground/assets/styles-ghi.css"]);
  assert.equal(
    detectBasePathFromReferences([...refs.scripts, ...refs.modulePreloads]),
    "/playground/",
  );
  assert.equal(
    resolveDistRelativePath("/playground/assets/main-abc.js", "/playground/"),
    "assets/main-abc.js",
  );
  assert.equal(resolveDistRelativePath("/assets/main.js", "/"), "assets/main.js");
  assert.equal(resolveDistRelativePath("./assets/main.js", "/"), "assets/main.js");
  assert.equal(resolveDistRelativePath("https://cdn.example/x.js", "/"), null);
});

test("静态 import 抽取排除动态 import() 与裸模块名", () => {
  const source = `import{a as b}from"./dep.js";import"./side.js";const x=import("./lazy.js");export*from"../other.js";`;
  const imports = extractStaticRelativeImports(source);
  assert.deepEqual(imports.toSorted(), ["../other.js", "./dep.js", "./side.js"]);
});

test("analyzeDist 计算启动 JS 静态图、全量分类与字体 CSS", () => {
  withTempDist((root) => {
    mkdirSync(join(root, "assets"));
    writeFileSync(
      join(root, "index.html"),
      `<html><head>
        <script type="module" crossorigin src="/playground/assets/main.js"></script>
        <link rel="modulepreload" href="/playground/assets/dep.js">
        <link rel="stylesheet" href="/playground/assets/styles.css">
      </head></html>`,
    );
    writeFileSync(
      join(root, "assets/main.js"),
      `import{a}from"./dep.js";import"./nested.js";const lazy=import("./lazy.js");`,
    );
    writeFileSync(join(root, "assets/dep.js"), "export const a=1;");
    writeFileSync(join(root, "assets/nested.js"), `export*from"./dep.js";`);
    writeFileSync(join(root, "assets/lazy.js"), "export const lazy=1;");
    writeFileSync(
      join(root, "assets/styles.css"),
      `@font-face{src:url("./font.woff2")}.a{color:red}`,
    );
    writeFileSync(join(root, "assets/font.woff2"), "font-bytes");
    writeFileSync(join(root, "assets/logo.svg"), "<svg></svg>");

    const report = analyzeDist(root);
    assert.equal(report.basePath, "/playground/");
    assert.equal(report.totalFiles, 8);
    assert.deepEqual(report.startupJs.files.map((file) => file.path).toSorted(), [
      "assets/dep.js",
      "assets/main.js",
      "assets/nested.js",
    ]);
    assert.ok(!report.startupJs.files.some((file) => file.path.includes("lazy")));
    assert.equal(report.startupJs.files.length, 3);
    assert.ok(report.startupJs.gzipBytes > 0);
    assert.equal(report.categories.js.files, 4);
    assert.equal(report.categories.css.files, 1);
    assert.equal(report.categories.fonts.files, 1);
    assert.equal(report.categories.images.files, 1);
    assert.equal(report.categories.html.files, 1);
    assert.equal(report.fontCss.count, 1);
    assert.equal(report.fontCss.fontFaceRules, 1);
    assert.equal(report.fontCss.files[0].path, "assets/styles.css");
    assert.equal(report.startupCss.files[0].path, "assets/styles.css");
  });
});

test("categorizeAsset 覆盖脚本、样式、字体、图片、HTML 与其它", () => {
  assert.equal(categorizeAsset("assets/a.js"), "js");
  assert.equal(categorizeAsset("assets/a.css"), "css");
  assert.equal(categorizeAsset("assets/a.woff2"), "fonts");
  assert.equal(categorizeAsset("assets/a.svg"), "images");
  assert.equal(categorizeAsset("index.html"), "html");
  assert.equal(categorizeAsset("assets/a.wasm"), "other");
});

test("解析既有桌面 bundle 探针输出与预算判定", () => {
  const stdout = `{
  "chunkCount": 161,
  "totalJavaScriptGzipBytes": 2699242,
  "bootJavaScriptGzipBytes": 802716
}

[bundle-budget] headroom=3%
  PASS  bootJavaScriptGzipBytes: 802716 / limit 826495（基线 802422）
  FAIL  totalJavaScriptGzipBytes: 3000000 / limit 2779800（基线 2698835）`;
  const parsed = parseBundleProbeOutput(stdout);
  assert.equal(parsed.report.chunkCount, 161);
  assert.equal(parsed.report.bootJavaScriptGzipBytes, 802716);
  assert.equal(parsed.checks.length, 2);
  assert.equal(parsed.checks[0].ok, true);
  assert.equal(parsed.checks[1].ok, false);
  assert.equal(parsed.checks[1].limit, 2779800);
  assert.throws(() => parseBundleProbeOutput("not json"), /无法解析既有桌面 bundle 探针输出/u);
});
