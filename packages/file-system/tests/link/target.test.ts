import { describe, expect, it } from "vitest";
import {
  decodeReferencePath,
  isExternalSchemeLink,
  isHttpLink,
  normalizeLocalHrefPath,
  parseReferenceTarget,
  resolveReferencePath,
  resolveReferenceTarget,
  splitLinkHref,
} from "../../src/link/target.ts";

const documentPath = "/workspace/docs/guide.md";

function alwaysExists(paths: readonly string[]) {
  return async (absolutePath: string) => paths.includes(absolutePath);
}

describe("parseReferenceTarget", () => {
  it("strips query and keeps the fragment", () => {
    expect(parseReferenceTarget("./docs/install.md?lang=zh#setup")).toEqual({
      pathText: "./docs/install.md",
      fragment: "setup",
      isExternal: false,
      isSelfAnchor: false,
    });
  });

  it("decodes percent escapes except %2F", () => {
    expect(parseReferenceTarget("./docs/real%23name.md").pathText).toBe("./docs/real#name.md");
    expect(parseReferenceTarget("./a%20b.md").pathText).toBe("./a b.md");
    expect(parseReferenceTarget("./a%2Fb.md").pathText).toBe("./a%2Fb.md");
  });

  it("decodes only safe escapes in mixed text", () => {
    expect(decodeReferencePath("安装%20指南%23v2.md")).toBe("安装 指南#v2.md");
  });

  it("keeps non-BMP characters intact next to encoded spaces", () => {
    // emoji 是代理对：按 UTF-16 码元切分会把它劈成两个孤立半区，文件名随即损坏。
    expect(parseReferenceTarget("./a%20📄.md").pathText).toBe("./a 📄.md");
    expect(parseReferenceTarget("./a%20%E2%9C%85.md").pathText).toBe("./a ✅.md");
  });

  it("unwraps angle brackets and keeps inner spaces", () => {
    expect(parseReferenceTarget("<./a b.md>").pathText).toBe("./a b.md");
  });

  it("classifies self anchors and external schemes", () => {
    expect(parseReferenceTarget("#section").isSelfAnchor).toBe(true);
    expect(parseReferenceTarget("https://example.com").isExternal).toBe(true);
    expect(parseReferenceTarget("mailto:hi@example.com").isExternal).toBe(true);
    expect(parseReferenceTarget("file:///a/b.md").isExternal).toBe(true);
  });

  it("does not treat windows drive letters as external schemes", () => {
    expect(parseReferenceTarget("C:/notes/a.md").isExternal).toBe(false);
    expect(isExternalSchemeLink("C:/notes/a.md")).toBe(false);
    expect(isExternalSchemeLink("mailto:hi@example.com")).toBe(true);
    expect(isHttpLink("./post.md")).toBe(false);
  });
});

describe("splitLinkHref / normalizeLocalHrefPath", () => {
  it("matches the historical split shape without query strings", () => {
    expect(splitLinkHref("./guide.md?x=1#install")).toEqual({
      path: "./guide.md",
      fragment: "install",
    });
    expect(splitLinkHref("#current")).toEqual({ path: "", fragment: "current" });
  });

  it("normalizes angle brackets, queries and decoding", () => {
    expect(normalizeLocalHrefPath("<docs/my%20post.md>?preview=true")).toBe("docs/my post.md");
  });
});

describe("resolveReferencePath", () => {
  it("resolves relative targets against the document directory", () => {
    expect(resolveReferencePath({ pathText: "../assets/a.png", documentPath })).toEqual({
      absolutePath: "/workspace/assets/a.png",
      kind: "filesystem-absolute",
    });
  });

  it("resolves workspace-root paths when a workspace is open", () => {
    expect(
      resolveReferencePath({ pathText: "/docs/a.md", documentPath, workspaceRoot: "/workspace" }),
    ).toEqual({ absolutePath: "/workspace/docs/a.md", kind: "workspace-relative" });
  });

  it("falls back to filesystem absolute paths without a workspace", () => {
    expect(resolveReferencePath({ pathText: "/docs/a.md", documentPath })).toEqual({
      absolutePath: "/docs/a.md",
      kind: "filesystem-absolute",
    });
  });

  it("marks targets that escape the workspace", () => {
    expect(
      resolveReferencePath({ pathText: "../../x.md", documentPath, workspaceRoot: "/workspace" }),
    ).toEqual({ absolutePath: "/x.md", kind: "outside-workspace" });
  });
});

describe("resolveReferenceTarget", () => {
  it("reports resolved / unresolved / external / self-anchor", async () => {
    const fileExists = alwaysExists(["/workspace/docs/guide-target.md", "/workspace/assets/a.png"]);

    expect(
      await resolveReferenceTarget({ rawTarget: "./guide-target.md#x", documentPath, fileExists }),
    ).toMatchObject({ resolution: "resolved", fragment: "x" });

    expect(
      await resolveReferenceTarget({ rawTarget: "./missing.md", documentPath, fileExists }),
    ).toMatchObject({ resolution: "unresolved" });

    expect(
      await resolveReferenceTarget({ rawTarget: "https://x.dev", documentPath, fileExists }),
    ).toMatchObject({ resolution: "external", absolutePath: null });

    expect(
      await resolveReferenceTarget({ rawTarget: "#only", documentPath, fileExists }),
    ).toMatchObject({ resolution: "self-anchor", absolutePath: null });
  });

  it("prefers the workspace root for absolute-looking targets that exist there", async () => {
    const fileExists = alwaysExists(["/workspace/docs/a.md"]);
    const resolved = await resolveReferenceTarget({
      rawTarget: "/docs/a.md",
      documentPath,
      workspaceRoot: "/workspace",
      fileExists,
    });
    expect(resolved).toMatchObject({
      resolution: "resolved",
      absolutePath: "/workspace/docs/a.md",
    });
  });

  it("falls back to the filesystem path when the workspace candidate is missing", async () => {
    const fileExists = alwaysExists(["/docs/a.md"]);
    const resolved = await resolveReferenceTarget({
      rawTarget: "/docs/a.md",
      documentPath,
      workspaceRoot: "/workspace",
      fileExists,
    });
    expect(resolved).toMatchObject({ resolution: "resolved", absolutePath: "/docs/a.md" });
  });

  it("marks escaping targets outside the workspace", async () => {
    const fileExists = alwaysExists(["/x.md"]);
    const resolved = await resolveReferenceTarget({
      rawTarget: "../../x.md",
      documentPath,
      workspaceRoot: "/workspace",
      fileExists,
    });
    expect(resolved).toMatchObject({ resolution: "outside-workspace" });
  });
});
