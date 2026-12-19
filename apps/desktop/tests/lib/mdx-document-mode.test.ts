import { describe, expect, it } from "vitest";
import {
  markdownHasMdxComponentCandidate,
  resolveMdxDocumentMode,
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

  it("keeps untitled and explicit .mdx documents in MDX mode", () => {
    expect(resolveMdxDocumentMode(null, "plain text")).toBe(true);
    expect(resolveMdxDocumentMode("/docs/note.mdx", "plain text")).toBe(true);
    expect(resolveMdxDocumentMode("/docs/note.mdx", "<Br/>")).toBe(true);
    expect(resolveMdxDocumentMode("/docs/note.md", "a<Br/>b")).toBe(false);
    expect(resolveMdxDocumentMode("/docs/note.md", "<Callout/>")).toBe(true);
  });
});
