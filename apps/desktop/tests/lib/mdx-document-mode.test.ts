import { describe, expect, it } from "vitest";
import {
  markdownHasMdxComponentCandidate,
  resolveMdxDocumentMode,
  resolveMdxDocumentModePolicy,
} from "../../src/lib/mdx-document-mode.ts";

describe("markdownHasMdxComponentCandidate", () => {
  it("ignores legal line-break tags in either case", () => {
    expect(markdownHasMdxComponentCandidate("a<Br/>b<BR />c<br/>d")).toBe(false);
    expect(markdownHasMdxComponentCandidate('<Br title="a>b"/> and <BR\t/>')).toBe(false);
  });

  it("detects real components, closing tags, mixed and invalid input", () => {
    expect(markdownHasMdxComponentCandidate("<Callout/>")).toBe(true);
    expect(markdownHasMdxComponentCandidate("x<Br/>y<Callout/>z")).toBe(true);
    expect(markdownHasMdxComponentCandidate("<Br>text</Br>")).toBe(true);
    expect(markdownHasMdxComponentCandidate("<Brx/>")).toBe(true);
    expect(markdownHasMdxComponentCandidate('<Br/ class="x">')).toBe(true);
    expect(markdownHasMdxComponentCandidate("plain <br/> text")).toBe(false);
  });

  it("treats a trailing < or </ as no candidate instead of NaN true", () => {
    // charCodeAt 越界返回 NaN，`NaN < 65` 与 `NaN > 90` 都是 false；旧实现用区间取反
    // 会把「刚敲下 < 或 </」误判成组件候选，导致 mdxMode 翻转并触发一次全文重解析。
    for (const doc of ["abc<", "甲</", "<", "</", "甲<br><", "甲<br></"]) {
      expect(markdownHasMdxComponentCandidate(doc)).toBe(false);
    }
    // 越界之后接真实大写标签仍然要识别（增量边缘：末尾 `<` 不掩盖前面的组件）。
    expect(markdownHasMdxComponentCandidate("<Callout/><")).toBe(true);
    expect(markdownHasMdxComponentCandidate("甲</Callout>乙<")).toBe(true);
  });

  it("keeps untitled and explicit .mdx documents in MDX mode", () => {
    expect(resolveMdxDocumentMode(null, "plain text")).toBe(true);
    expect(resolveMdxDocumentMode("/docs/note.mdx", "plain text")).toBe(true);
    expect(resolveMdxDocumentMode("/docs/note.mdx", "<Br/>")).toBe(true);
    expect(resolveMdxDocumentMode("/docs/note.md", "a<Br/>b")).toBe(false);
    expect(resolveMdxDocumentMode("/docs/note.md", "<Callout/>")).toBe(true);
  });
});

describe("resolveMdxDocumentModePolicy", () => {
  it("derives the policy from the path only and delegates .md to editor auto mode", () => {
    expect(resolveMdxDocumentModePolicy(null)).toBe(true);
    expect(resolveMdxDocumentModePolicy("/docs/note.mdx")).toBe(true);
    expect(resolveMdxDocumentModePolicy("/docs/note.md")).toBe("auto");
    expect(resolveMdxDocumentModePolicy("/docs/note.markdown")).toBe("auto");
    expect(resolveMdxDocumentModePolicy("/docs/note.txt")).toBe("auto");
  });
});
