import { describe, expect, it } from "vitest";
import { splitFileDisplayName } from "../../src/lib/file-display-name";

describe("splitFileDisplayName", () => {
  it("keeps the common markdown extensions visible while the base name can truncate", () => {
    expect(splitFileDisplayName("demo.md")).toEqual({ base: "demo", extension: ".md" });
    expect(splitFileDisplayName("latex_and_mermaid_demo.md")).toEqual({
      base: "latex_and_mermaid_demo",
      extension: ".md",
    });
    expect(splitFileDisplayName("page.mdx")).toEqual({ base: "page", extension: ".mdx" });
    expect(splitFileDisplayName("long.spec.markdown")).toEqual({
      base: "long.spec",
      extension: ".markdown",
    });
    expect(splitFileDisplayName("readme.txt")).toEqual({ base: "readme", extension: ".txt" });
  });

  it("preserves the extension exactly as typed (case insensitive match)", () => {
    expect(splitFileDisplayName("Demo.MD")).toEqual({ base: "Demo", extension: ".MD" });
    expect(splitFileDisplayName("Note.Mdx")).toEqual({ base: "Note", extension: ".Mdx" });
  });

  it("does not split dot-files or names that are only an extension", () => {
    expect(splitFileDisplayName(".env")).toEqual({ base: ".env", extension: "" });
    expect(splitFileDisplayName(".md")).toEqual({ base: ".md", extension: "" });
    expect(splitFileDisplayName("README")).toEqual({ base: "README", extension: "" });
  });

  it("leaves non-preserved extensions inside the truncatable base", () => {
    expect(splitFileDisplayName("diagram.png")).toEqual({ base: "diagram.png", extension: "" });
  });
});
