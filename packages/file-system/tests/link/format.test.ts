import { describe, expect, it } from "vitest";
import {
  formatReferenceTarget,
  inferReferenceTargetStyle,
  splitReferenceTargetSuffix,
  type FormatReferenceTargetInput,
  type ReferenceTargetStyle,
} from "../../src/link/format.ts";

const ROOT = "/ws";

function format(
  absolutePath: string,
  documentPath: string,
  style: ReferenceTargetStyle,
  overrides: Partial<
    Omit<FormatReferenceTargetInput, "absolutePath" | "documentPath" | "style">
  > = {},
): string {
  return formatReferenceTarget({
    absolutePath,
    documentPath,
    workspaceRoot: ROOT,
    style,
    angleBrackets: false,
    encodeSegments: false,
    ...overrides,
  });
}

describe("formatReferenceTarget bare 风格", () => {
  it("F1 同目录保持裸文件名", () => {
    expect(format(`${ROOT}/docs/b.md`, `${ROOT}/docs/a.md`, "bare")).toBe("b.md");
  });

  it("F2 跨目录静默降级为相对地址", () => {
    expect(format(`${ROOT}/notes/b.md`, `${ROOT}/docs/a.md`, "bare")).toBe("../notes/b.md");
  });
});

describe("formatReferenceTarget dot-relative 风格", () => {
  it("F3 目标在源目录下用 ./sub/name", () => {
    expect(format(`${ROOT}/docs/sub/b.md`, `${ROOT}/docs/a.md`, "dot-relative")).toBe("./sub/b.md");
  });

  it("目标就是源文档本身时用 ./name 而不是空地址", () => {
    expect(format(`${ROOT}/docs/a.md`, `${ROOT}/docs/a.md`, "dot-relative")).toBe("./a.md");
  });

  it("F4 目标不在源目录下时降级为相对地址", () => {
    expect(format(`${ROOT}/notes/b.md`, `${ROOT}/docs/a.md`, "dot-relative")).toBe("../notes/b.md");
  });
});

describe("formatReferenceTarget workspace-absolute 风格", () => {
  it("F5 根绝对地址保持根写法", () => {
    expect(format(`${ROOT}/notes/b.md`, `${ROOT}/docs/a.md`, "workspace-absolute")).toBe(
      "/notes/b.md",
    );
  });

  it("F6 工作区根不可得时降级为相对地址", () => {
    expect(
      format(`${ROOT}/notes/b.md`, `${ROOT}/docs/a.md`, "workspace-absolute", {
        workspaceRoot: null,
      }),
    ).toBe("../notes/b.md");
  });

  it("目标落在工作区根之外时也降级为相对地址", () => {
    expect(format("/elsewhere/b.md", `${ROOT}/docs/a.md`, "workspace-absolute")).toBe(
      "../../elsewhere/b.md",
    );
  });
});

describe("formatReferenceTarget 尖括号与编码", () => {
  it("F7 尖括号与内部空格都保持", () => {
    const raw = "<my file.md>";
    const style = inferReferenceTargetStyle(raw);
    expect(style).toMatchObject({ style: "bare", angleBrackets: true, encodeSegments: false });
    expect(
      format(`${ROOT}/notes/my file.md`, `${ROOT}/docs/a.md`, style.style, {
        angleBrackets: style.angleBrackets,
        encodeSegments: style.encodeSegments,
      }),
    ).toBe("<../notes/my file.md>");
  });

  it("F8 原地址含 % 时按段重新编码（含非 ASCII 目录）", () => {
    const style = inferReferenceTargetStyle("%E6%96%87.md");
    expect(style).toMatchObject({ style: "bare", encodeSegments: true });
    expect(
      format(`${ROOT}/docs/笔记/文.md`, `${ROOT}/docs/a.md`, style.style, {
        encodeSegments: style.encodeSegments,
      }),
    ).toBe("%E7%AC%94%E8%AE%B0/%E6%96%87.md");
  });

  it("F9 %2F 保持编码，不被解码成路径分隔符", () => {
    const style = inferReferenceTargetStyle("a%2Fb.md");
    const formatted = format(`${ROOT}/docs/sub/a%2Fb.md`, `${ROOT}/docs/a.md`, style.style, {
      encodeSegments: style.encodeSegments,
    });
    expect(formatted).toBe("sub/a%2Fb.md");
    expect(formatted.split("/")).toHaveLength(2);
  });

  it("不需要编码时保留字面字符", () => {
    expect(
      format(`${ROOT}/docs/笔记 副本.md`, `${ROOT}/docs/a.md`, "bare", { encodeSegments: false }),
    ).toBe("笔记 副本.md");
  });

  it("F10 Windows 路径输出 / 分隔；跨盘时保留盘符", () => {
    expect(format("C:/ws/notes/b.md", "C:/ws/docs/a.md", "relative")).toBe("../notes/b.md");
    expect(format("D:/other/b.md", "C:/ws/docs/a.md", "relative")).toBe("D:/other/b.md");
    expect(
      format("C:/ws/notes/b.md", "C:/ws/docs/a.md", "workspace-absolute", {
        workspaceRoot: "C:/ws",
      }),
    ).toBe("/notes/b.md");
  });
});

describe("inferReferenceTargetStyle", () => {
  it("F11 按地址形状分类", () => {
    expect(inferReferenceTargetStyle("/x").style).toBe("workspace-absolute");
    expect(inferReferenceTargetStyle("./x").style).toBe("dot-relative");
    expect(inferReferenceTargetStyle("../x").style).toBe("relative");
    expect(inferReferenceTargetStyle("x").style).toBe("bare");
    expect(inferReferenceTargetStyle("a/b").style).toBe("relative");
  });

  it("盘符绝对路径归入绝对风格，query 不影响分类", () => {
    expect(inferReferenceTargetStyle("C:/notes/a.md").style).toBe("workspace-absolute");
    expect(inferReferenceTargetStyle("./a.md?raw=1").style).toBe("dot-relative");
  });
});

describe("splitReferenceTargetSuffix", () => {
  it("F12 在首个 ? 或 # 处切分并原样保留后缀", () => {
    expect(splitReferenceTargetSuffix("a.md?x=1#s")).toEqual({
      pathPrefix: "a.md",
      suffix: "?x=1#s",
    });
    expect(splitReferenceTargetSuffix("./a.md")).toEqual({ pathPrefix: "./a.md", suffix: "" });
  });

  it("F13 尖括号内的 # 属于文件名，不切分", () => {
    expect(splitReferenceTargetSuffix("<a#b.md>")).toEqual({
      pathPrefix: "<a#b.md>",
      suffix: "",
    });
    expect(splitReferenceTargetSuffix("<a b.md>?raw=1")).toEqual({
      pathPrefix: "<a b.md>",
      suffix: "?raw=1",
    });
  });

  it("F14 fragment 原样保留，不重新编码", () => {
    const split = splitReferenceTargetSuffix("a.md#第 1 节");
    expect(split).toEqual({ pathPrefix: "a.md", suffix: "#第 1 节" });
    expect(`${format(`${ROOT}/notes/b.md`, `${ROOT}/docs/a.md`, "relative")}${split.suffix}`).toBe(
      "../notes/b.md#第 1 节",
    );
  });
});
