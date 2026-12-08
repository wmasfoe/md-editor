import { describe, expect, it } from "vitest";
import {
  formatReferenceTarget,
  inferReferenceTargetStyle,
  splitReferenceTargetSuffix,
  type FormatReferenceTargetInput,
  type ReferenceTargetStyle,
} from "../../src/link/format.ts";
import { parseReferenceTarget, resolveReferencePath } from "../../src/link/target.ts";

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

  it("不需要转义时保留字面字符（非 ASCII 不强行编码）", () => {
    expect(
      format(`${ROOT}/docs/笔记副本.md`, `${ROOT}/docs/a.md`, "bare", { encodeSegments: false }),
    ).toBe("笔记副本.md");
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

describe("formatReferenceTarget 输出自检（新名字引入需要转义的字符）", () => {
  const DOCUMENT = `${ROOT}/docs/a.md`;

  /**
   * 不变量：格式化结果经**解析链路**必须还原成同一个绝对路径。
   *
   * 只看输出字符串容易漏掉「看似编码、解回来是另一个文件」这类错误，所以每条用例都做一次往返。
   */
  function expectRoundTrip(formatted: string, absolutePath: string): void {
    const parsed = parseReferenceTarget(formatted);
    const resolved = resolveReferencePath({
      pathText: parsed.pathText,
      documentPath: DOCUMENT,
      workspaceRoot: ROOT,
    });
    expect(resolved.absolutePath).toBe(absolutePath);
  }

  it("R1 改名为含空格的名字时按段编码（不写裸空格）", () => {
    const target = `${ROOT}/docs/user guide.md`;
    const formatted = format(target, DOCUMENT, "dot-relative");
    expect(formatted).toBe("./user%20guide.md");
    expectRoundTrip(formatted, target);
  });

  it("R2 文件夹改名为含空格的名字时每个段都编码", () => {
    const target = `${ROOT}/my notes/chapter 1.md`;
    const formatted = format(target, DOCUMENT, "relative");
    expect(formatted).toBe("../my%20notes/chapter%201.md");
    expectRoundTrip(formatted, target);
  });

  it("R3 新名字含 # 时不能让它变成 fragment", () => {
    const target = `${ROOT}/docs/a#b.md`;
    const formatted = format(target, DOCUMENT, "bare");
    expect(formatted).toBe("a%23b.md");
    const parsed = parseReferenceTarget(formatted);
    expect(parsed.fragment).toBeNull();
    expect(parsed.pathText).toBe("a#b.md");
    expectRoundTrip(formatted, target);
  });

  it("R4 新名字含 ? 时不能让它变成 query", () => {
    const target = `${ROOT}/docs/a?b.md`;
    const formatted = format(target, DOCUMENT, "bare");
    expect(formatted).toBe("a%3Fb.md");
    expectRoundTrip(formatted, target);
  });

  it("R5 新名字含裸 % 时编码成 %25", () => {
    const target = `${ROOT}/docs/100%.md`;
    const formatted = format(target, DOCUMENT, "bare");
    expect(formatted).toBe("100%25.md");
    expect(parseReferenceTarget(formatted).pathText).toBe("100%.md");
    expectRoundTrip(formatted, target);
  });

  it("R6 工作区根风格与尖括号包裹同样自检", () => {
    expect(format(`${ROOT}/my notes/b.md`, DOCUMENT, "workspace-absolute")).toBe(
      "/my%20notes/b.md",
    );
    // 尖括号内空格与 # 合法，保持字面更可读。
    expect(
      format(`${ROOT}/my notes/a#b.md`, DOCUMENT, "dot-relative", { angleBrackets: true }),
    ).toBe("<../my notes/a#b.md>");
    // 尖括号内出现 > 会提前闭合，必须编码。
    const target = `${ROOT}/docs/a>b.md`;
    const formatted = format(target, DOCUMENT, "bare", { angleBrackets: true });
    expect(formatted).toBe("<a%3Eb.md>");
    expectRoundTrip(formatted, target);
  });

  it("R7 原地址已经编码（encodeSegments）时新名字依旧安全", () => {
    const style = inferReferenceTargetStyle("./old%20name.md");
    expect(style.encodeSegments).toBe(true);
    const target = `${ROOT}/docs/new name#1.md`;
    const formatted = format(target, DOCUMENT, style.style, {
      encodeSegments: style.encodeSegments,
    });
    expect(formatted).toBe("./new%20name%231.md");
    expectRoundTrip(formatted, target);
  });

  it("R8 文件名含字面 %XX（a%41b.md）时 % 一律写 %25，不解到另一个文件", () => {
    // 字面 `%41` 若原样保留，解析端会解成 `A`，链接就指向了 `aAb.md`。
    const target = `${ROOT}/docs/a%41b.md`;
    const formatted = format(target, DOCUMENT, "bare");
    expect(formatted).toBe("a%2541b.md");
    expect(parseReferenceTarget(formatted).pathText).toBe("a%41b.md");
    expectRoundTrip(formatted, target);
  });

  it("R9 尖括号地址里的字面 %XX 同样重编（包裹内照样会被解码）", () => {
    const target = `${ROOT}/docs/a%20b.md`;
    const formatted = format(target, DOCUMENT, "bare", { angleBrackets: true });
    expect(formatted).toBe("<a%2520b.md>");
    expect(parseReferenceTarget(formatted).pathText).toBe("a%20b.md");
    expectRoundTrip(formatted, target);
  });

  it("R10 原地址编码风格下，字面 %E4%B8%AD%E6%96%87.md 也不被误解码", () => {
    const style = inferReferenceTargetStyle("./old%20name.md");
    expect(style.encodeSegments).toBe(true);
    const target = `${ROOT}/docs/%E4%B8%AD%E6%96%87.md`;
    const formatted = format(target, DOCUMENT, style.style, {
      encodeSegments: style.encodeSegments,
    });
    expect(formatted).toBe("./%25E4%25B8%25AD%25E6%2596%2587.md");
    expect(parseReferenceTarget(formatted).pathText).toBe("./%E4%B8%AD%E6%96%87.md");
    expectRoundTrip(formatted, target);
  });

  it("R11 POSIX 下改名为含冒号的名字时冒号编码，不被解析链路当成外部协议", () => {
    // 字面输出 `foo:bar.md` 会被 `isExternalSchemeLink` 判成 `foo:` 协议，整条地址作废；
    // 解码自检看不见这一层（它只看解码后的路径文本），必须由解析链路自检拦下。
    const target = `${ROOT}/docs/foo:bar.md`;
    const formatted = format(target, DOCUMENT, "bare");
    expect(formatted).toBe("foo%3Abar.md");
    expect(parseReferenceTarget(formatted).isExternal).toBe(false);
    expectRoundTrip(formatted, target);
  });

  it("R12 含冒号的目录段同样编码；尖括号地址本来就安全，保持字面", () => {
    const target = `${ROOT}/docs/foo:bar/b.md`;
    const relative = format(target, DOCUMENT, "relative");
    expect(relative).toBe("foo%3Abar/b.md");
    expectRoundTrip(relative, target);

    const angled = format(target, DOCUMENT, "relative", { angleBrackets: true });
    expect(angled).toBe("<foo:bar/b.md>");
    expectRoundTrip(angled, target);
  });

  it("R13 冒号不在首段时解析链路安全，不额外编码（保持原字节）", () => {
    const target = `${ROOT}/docs/sub/a:b.md`;
    const formatted = format(target, DOCUMENT, "relative");
    expect(formatted).toBe("sub/a:b.md");
    expectRoundTrip(formatted, target);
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
