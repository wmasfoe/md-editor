import { describe, expect, it } from "vitest";
import { getMarkdownNodePolicy, isExplicitDeferredNode } from "../../src/markdown/node-policy.ts";

describe("Markdown node policy registry", () => {
  it("maps every M1 semantic node to an explicit policy", () => {
    expect(getMarkdownNodePolicy("StrongEmphasis")).toMatchObject({
      kind: "bold",
      renderPolicy: "inline-visible-markers",
      editPolicy: "native",
    });
    expect(getMarkdownNodePolicy("ATXHeading6")).toMatchObject({
      kind: "heading-atx",
      renderPolicy: "heading-active-marker",
    });
    expect(getMarkdownNodePolicy("ListItem", "OrderedList")?.kind).toBe("list-item-ordered");
    expect(getMarkdownNodePolicy("ListItem", "BulletList")?.kind).toBe("list-item-unordered");
    expect(getMarkdownNodePolicy("Image", "Paragraph", ["LinkMark", "URL"])).toMatchObject({
      kind: "image",
      editPolicy: "atom-delete",
    });
    expect(
      getMarkdownNodePolicy("Image", "Paragraph", ["LinkMark", "LinkMark", "LinkMark", "LinkMark"]),
    ).toMatchObject({
      kind: "image",
      renderPolicy: "image-widget",
      editPolicy: "atom-delete",
    });
    expect(
      getMarkdownNodePolicy("Image", "Paragraph", ["LinkMark", "LinkMark", "LinkLabel"]),
    ).toMatchObject({
      kind: "reference-image",
      renderPolicy: "source-only-atom",
    });
    expect(getMarkdownNodePolicy("Image", "Paragraph", ["LinkMark", "LinkMark"])).toBeNull();
    expect(
      getMarkdownNodePolicy("Link", "Paragraph", ["LinkMark", "LinkMark", "LinkMark", "LinkMark"]),
    ).toMatchObject({
      kind: "link",
      renderPolicy: "link-segmented",
    });
    expect(
      getMarkdownNodePolicy("Link", "Paragraph", ["LinkMark", "LinkMark", "LinkLabel"]),
    ).toMatchObject({
      kind: "reference-link",
      // 属主手测驱动：引用式链接也改为普通可编辑文本（原先作为受保护原子，删不掉/进不去）
      renderPolicy: "raw-fallback",
    });
    // 简写引用 `[label]` 需要文档级定义上下文：命中有效定义才升级为 reference-link，
    // 未定义/缺少上下文时保持普通文本（不建记录）。
    expect(getMarkdownNodePolicy("Link", "Paragraph", ["LinkMark", "LinkMark"])).toBeNull();
    expect(
      getMarkdownNodePolicy("Link", "Paragraph", ["LinkMark", "LinkMark"], undefined, {
        shortcutReferenceDefined: false,
      }),
    ).toBeNull();
    expect(
      getMarkdownNodePolicy("Link", "Paragraph", ["LinkMark", "LinkMark"], undefined, {
        shortcutReferenceDefined: true,
      }),
    ).toMatchObject({
      kind: "reference-link",
      renderPolicy: "raw-fallback",
      contentStrategy: "link-label",
    });
    // 图片简写 `![label]` 不因标签命中定义而变成引用图（保持普通文本/既有行为）。
    expect(
      getMarkdownNodePolicy("Image", "Paragraph", ["LinkMark", "LinkMark"], undefined, {
        shortcutReferenceDefined: true,
      }),
    ).toBeNull();
    expect(getMarkdownNodePolicy("HorizontalRule")).toMatchObject({
      kind: "thematic-break",
      interactionPolicy: "select-atom",
    });
  });

  it("keeps structural and marker nodes transparent", () => {
    for (const nodeName of [
      "Document",
      "Paragraph",
      "BulletList",
      "OrderedList",
      "EmphasisMark",
      "LinkMark",
      "TableCell",
    ]) {
      expect(getMarkdownNodePolicy(nodeName)).toBeNull();
    }
  });

  it("treats top-level GFM URL nodes as plain editable text (属主手测缺陷：曾按受保护原子处理，导致改不了/删不掉)", () => {
    expect(getMarkdownNodePolicy("URL", "Paragraph")).toMatchObject({
      kind: "autolink",
      renderPolicy: "raw-fallback",
      editPolicy: "native",
    });
    expect(getMarkdownNodePolicy("URL", "Autolink")).toBeNull();
    expect(getMarkdownNodePolicy("URL", "Link")).toBeNull();
    expect(getMarkdownNodePolicy("URL", "Image")).toBeNull();
  });

  it("claims GFM tables with a structured table-widget policy", () => {
    expect(getMarkdownNodePolicy("Table")).toMatchObject({
      kind: "table",
      renderPolicy: "table-widget",
      editPolicy: "structured",
      interactionPolicy: "structured-block",
    });
    // TableHeader/Row/Cell/Delimiter are transparent and must not receive policies.
    for (const nodeName of ["TableHeader", "TableRow", "TableCell", "TableDelimiter"]) {
      expect(getMarkdownNodePolicy(nodeName)).toBeNull();
    }
  });

  it("marks deferred scope raw and gives unknown nodes a raw fallback", () => {
    for (const nodeName of ["FencedCode", "CodeBlock", "HTMLTag"]) {
      expect(isExplicitDeferredNode(nodeName)).toBe(true);
      expect(getMarkdownNodePolicy(nodeName)).toMatchObject({
        renderPolicy: "deferred-raw",
        editPolicy: "native",
      });
    }
    expect(isExplicitDeferredNode("HTMLBlock")).toBe(false);
    expect(getMarkdownNodePolicy("HTMLBlock")).toMatchObject({
      kind: "html",
      renderPolicy: "html-widget",
      editPolicy: "native",
      interactionPolicy: "reveal-source",
    });
    expect(getMarkdownNodePolicy("CommentBlock")).toMatchObject({
      kind: "deferred-html",
      renderPolicy: "deferred-raw",
      editPolicy: "native",
      interactionPolicy: "none",
    });
    expect(getMarkdownNodePolicy("FutureExtensionNode")).toMatchObject({
      kind: "raw-fallback",
      renderPolicy: "raw-fallback",
      editPolicy: "native",
    });
  });
});
