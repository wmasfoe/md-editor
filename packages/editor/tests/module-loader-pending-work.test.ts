/**
 * 就绪后是否需要重算：必须同时认「MDX partial」与「HTML 块」两类。
 *
 * 曾经的漏判：只看 `parserCoverage !== "complete"`。HTML 块记录本身是 complete
 * （语法解析没问题），但**消毒器**缺失时投影层渲染的是 "Loading HTML preview…"
 * 占位 —— 只看 coverage 会漏掉它，导致 HTML 块永久停在占位（e2e 实测复现）。
 */
import { describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";

import { sanitizeHtmlBlockDetailed } from "../src/markdown/html-sanitize.ts";
import { createRendererTestHarness } from "../src/testing.ts";
import {
  getOptionalModule,
  onOptionalModuleReady,
  preloadPasteConverter,
  resetOptionalModuleCache,
} from "../src/module-loader";

function createHarness(markdown: string) {
  const document = createDocumentState({ markdown });
  return createRendererTestHarness({
    initialSnapshot: document.getSnapshot(),
    onEditorChange(change) {
      document.applyEditorChange(change.markdown, change.origin);
    },
    onQueuedExternalEditReady() {},
    onQueuedExternalEditCancelled() {},
  });
}

describe("可选模块就绪后的重算判定", () => {
  it("keeps the HTML sanitizer and MDX parser cold in an ordinary document", async () => {
    resetOptionalModuleCache();
    const harness = createHarness("alpha\n\nbeta\n");
    try {
      const before = harness.probe().stateRevision;
      await preloadPasteConverter();
      expect(getOptionalModule("turndown")).toBeDefined();
      expect(getOptionalModule("sanitize-html")).toBeUndefined();
      expect(getOptionalModule("mdx-parser")).toBeUndefined();
      expect(harness.probe().stateRevision).toBe(before);
    } finally {
      harness.renderer.destroy();
    }
  });

  it("starts the sanitizer on first use and keeps unsafe attributes out", async () => {
    resetOptionalModuleCache();
    const html = '<div id="probe" onclick="alert(1)">hello</div>';
    expect(sanitizeHtmlBlockDetailed(html)).toBeNull();
    await vi.waitFor(() => {
      const sanitized = sanitizeHtmlBlockDetailed(html);
      expect(sanitized?.html).toContain("hello");
      expect(sanitized?.html).not.toContain("onclick");
    });
    expect(getOptionalModule("mdx-parser")).toBeUndefined();
  });

  it("onOptionalModuleReady 返回可退订函数", () => {
    const detach = onOptionalModuleReady(() => undefined);
    expect(typeof detach).toBe("function");
    detach();
  });
});
