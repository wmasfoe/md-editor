import { describe, expect, it } from "vitest";
import { findFrontmatterSourceRange, splitFrontmatter } from "../src/index.ts";
import {
  analyzeFrontmatterYamlContent,
  getFrontmatterDecisionRange,
  isFrontmatterMetadata,
  resolveFrontmatterMetadata,
} from "../src/frontmatter-metadata.ts";

/**
 * Frontmatter 语义判定（专用入口 `@md-editor/markdown-fidelity/frontmatter`）：
 * - 原始围栏范围 API 合同保持不变（不解析 YAML）；
 * - 只有「闭合 + YAML 无错 + 顶层映射 + 至少一个非空 key」才是可折叠 / 剥离的静态元数据；
 * - 文首分隔线 / Setext 标题 / 普通正文按 Markdown；带显式 key 的无效或未闭合 YAML 保留
 *   诊断交互，导出按原文留下。
 */
describe("frontmatter metadata classification", () => {
  it("raw fence range contract stays unchanged (does not parse YAML)", () => {
    const markdown = "---\nFoo\n---\nBar\n";
    const range = findFrontmatterSourceRange(markdown);
    expect(range).toMatchObject({
      status: "closed",
      precedence: "frontmatter",
      content: "Foo\n",
    });
    expect(splitFrontmatter(markdown)).toEqual({
      raw: "---\nFoo\n---",
      body: "Bar\n",
    });
    // 语义判定才把它当普通 Markdown。
    expect(resolveFrontmatterMetadata(markdown).status).toBe("not-metadata");
    expect(isFrontmatterMetadata(markdown)).toBe(false);
  });

  it("accepts closed, error-free top-level mappings with at least one non-empty key", () => {
    for (const markdown of [
      "---\ntitle: Hi\ntags: [a, b]\n---\n# H\n",
      '---\n# comment\ntitle: "Post"\n---\n# H\n',
      '---\n{"a": 1}\n---\n',
      "---\ntitle: CRLF\r\n---\r\n# H\r\n",
      "---\ntitle: End\n---",
      "---\ntitle: End\n---\n",
      "---\n? complex\n: value\n---\n",
    ]) {
      const resolution = resolveFrontmatterMetadata(markdown);
      expect([markdown, resolution.status]).toEqual([markdown, "metadata"]);
      expect(resolution.diagnostics).toEqual([]);
      expect(resolution.range).not.toBeNull();
    }
    expect(resolveFrontmatterMetadata("---\ntitle: End\n---").range?.raw).toBe(
      "---\ntitle: End\n---",
    );
  });

  it("treats leading thematic break / setext / plain prose / non-mapping YAML as Markdown", () => {
    for (const markdown of [
      "---\nFoo\n---\nBar\n---\nBaz\n",
      "---\nFoo\n---\n# H\n",
      "---\n# comment\n---\n# H\n",
      "---\n- a\n- b\n---\n",
      "---\n[a, b]\n---\n",
      "---\n: value\n---\n",
      '---\n"": x\n---\n',
      "---\n---\n# H\n",
      "---\n",
      "---\nFoo\n---",
    ]) {
      const resolution = resolveFrontmatterMetadata(markdown);
      expect([markdown, resolution.status]).toEqual([markdown, "not-metadata"]);
      expect([markdown, resolution.range?.status]).toBeDefined();
      expect(isFrontmatterMetadata(markdown)).toBe(false);
    }
  });

  it("returns none only when the document does not start with a --- fence candidate", () => {
    for (const markdown of ["Hello\n", "Heading\n---\n", "Body\n\n---\ntitle: Later\n---\n"]) {
      const resolution = resolveFrontmatterMetadata(markdown);
      expect([markdown, resolution.status]).toEqual([markdown, "none"]);
      expect(resolution.range).toBeNull();
    }
  });

  it("keeps explicit-key invalid / unterminated YAML as diagnostics states (raw source kept)", () => {
    for (const markdown of [
      "---\ntitle: [invalid\n---\n",
      "---\ntitle: ok\n  bad indent: x\n---\n",
      "---\ntitle: [unclosed\n---\n",
    ]) {
      const resolution = resolveFrontmatterMetadata(markdown);
      expect([markdown, resolution.status]).toEqual([markdown, "invalid"]);
      expect([markdown, resolution.hasExplicitKey]).toEqual([markdown, true]);
      expect([markdown, resolution.diagnostics.length > 0]).toEqual([markdown, true]);
      expect(resolution.range?.status).toBe("closed");
    }

    for (const markdown of [
      "---\ntitle: Missing fence\n",
      "---\ntitle: [unclosed\n",
      "---\n# comment\ntitle: x\n# still open\n",
    ]) {
      const resolution = resolveFrontmatterMetadata(markdown);
      expect([markdown, resolution.status]).toEqual([markdown, "unterminated"]);
      expect([markdown, resolution.hasExplicitKey]).toEqual([markdown, true]);
      expect(resolution.range?.status).toBe("unterminated");
    }

    // 未闭合但没有显式 key / 错误恢复伪 key 的普通正文按 Markdown
    //（含正文里带 URL 冒号等非键值行的快速否定路径）。
    for (const markdown of [
      "---\n# Heading\n",
      "---\nFoo\n",
      "---\n[unclosed\n",
      "---\n# Heading\n\nVisit http://example.com without keys\n",
    ]) {
      expect([markdown, resolveFrontmatterMetadata(markdown).status]).toEqual([
        markdown,
        "not-metadata",
      ]);
    }
  });

  it("accepts keys containing colons (og:image / dc:title) and reports their YAML errors", () => {
    for (const markdown of [
      "---\nog:image: /cover.png\n---\n# H\n",
      '---\ndc:title: "Post"\ndc:creator: Inkpoint\n---\n',
      "---\n# comment\nog:image: /cover.png\n---\n",
    ]) {
      expect([markdown, resolveFrontmatterMetadata(markdown).status]).toEqual([
        markdown,
        "metadata",
      ]);
    }
    const invalid = resolveFrontmatterMetadata("---\nog:image: [invalid\n---\n");
    expect(invalid.status).toBe("invalid");
    expect(invalid.hasExplicitKey).toBe(true);
    expect(invalid.diagnostics.length).toBeGreaterThan(0);

    // 未闭合草稿同样按文首映射起始识别并保留未闭合状态（不解析整篇 YAML）。
    const draft = resolveFrontmatterMetadata("---\nog:image: /cover.png\nbody text\n");
    expect(draft.status).toBe("unterminated");
    expect(draft.hasExplicitKey).toBe(true);
  });

  it("does not misjudge URLs or plain prose, even when a Key: value appears later", () => {
    for (const markdown of [
      "---\nhttps://example.com/cover.png\n---\n",
      "---\nSee https://example.com for details\n---\n",
      "---\nSome prose paragraph\n\nKey: value\n---\n# H\n",
      "---\nSome prose paragraph\n\nKey: value\n# still open\n",
      "---\n\nSome prose paragraph\n\nKey: value\n",
      "---\n- Key: value\n---\n",
      "---\nhttp://example.com:8080/path\n---\n",
    ]) {
      const resolution = resolveFrontmatterMetadata(markdown);
      expect([markdown, resolution.status]).toEqual([markdown, "not-metadata"]);
      expect([markdown, resolution.hasExplicitKey]).toEqual([markdown, false]);
    }
  });

  it("reports the bounded decision range used by incremental updates", () => {
    const closed = "---\ntitle: x\n---\n\nBody\n";
    expect(getFrontmatterDecisionRange(closed)).toEqual({ from: 0, to: 16 });
    const unterminated = "---\n# comment\nog:image: /x\n" + "body\n".repeat(100);
    const headEnd = unterminated.indexOf("og:image: /x") + "og:image: /x".length + 1; // 含行尾换行
    expect(getFrontmatterDecisionRange(unterminated)).toEqual({ from: 0, to: headEnd });
    expect(getFrontmatterDecisionRange("# Title\n\nBody\n")).toEqual({ from: 0, to: 4 });
  });

  it("reports content-relative YAML tokens and clamped diagnostics", () => {
    const content = [
      "# note",
      'title: "Quoted"',
      "defaults: &defaults enabled",
      "copy: *defaults",
      "",
    ].join("\n");
    const analysis = analyzeFrontmatterYamlContent(content);
    expect(analysis.hasExplicitKey).toBe(true);
    expect(analysis.isKeyedMapping).toBe(true);
    expect(analysis.diagnostics).toEqual([]);
    expect(new Set(analysis.tokens.map((token) => token.kind))).toEqual(
      new Set(["comment", "key", "string", "anchor", "alias", "scalar"]),
    );
    for (const token of analysis.tokens) {
      expect(token.from).toBeGreaterThanOrEqual(0);
      expect(token.to).toBeLessThanOrEqual(content.length);
      expect(content.slice(token.from, token.to)).not.toBe("");
    }

    const invalid = analyzeFrontmatterYamlContent("title: [invalid\n");
    expect(invalid.diagnostics.length).toBeGreaterThan(0);
    expect(new Set(invalid.diagnostics.map((item) => `${item.from}:${item.to}`)).size).toBe(
      invalid.diagnostics.length,
    );
    for (const diagnostic of invalid.diagnostics) {
      expect(diagnostic.from).toBeGreaterThanOrEqual(0);
      expect(diagnostic.to).toBeLessThanOrEqual("title: [invalid\n".length);
      expect(
        "title: [invalid\n".slice(diagnostic.from, diagnostic.to).trim().length,
      ).toBeGreaterThan(0);
    }

    // 错误恢复产生的伪 key（无冒号分隔符）不算显式 key 证据。
    const pseudoKey = analyzeFrontmatterYamlContent("[unclosed\n");
    expect(pseudoKey.hasExplicitKey).toBe(false);
    expect(pseudoKey.diagnostics.length).toBeGreaterThan(0);
  });
});
