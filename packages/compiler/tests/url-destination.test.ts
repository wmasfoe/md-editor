import { describe, expect, it } from "vitest";

import { renderFragmentHtml, renderStaticHtml } from "../src/index.ts";
import { encodeLinkDestination } from "../src/emitter/url.ts";

function render(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

/**
 * 可解析性校验：Quick Look 的 JavaScriptCore 没有 `URL` 全局，这里只在本机存在该全局时
 * 用它交叉验证，缺失时视为通过（编码结果本身由字符串断言负责）。
 */
const HAS_URL_GLOBAL = typeof URL !== "undefined" && typeof URL.canParse === "function";

function canParseWithUrlGlobal(url: string): boolean {
  return HAS_URL_GLOBAL ? URL.canParse(url) : true;
}

function destinationOf(markdown: string): string {
  const html = render(markdown);
  const attribute = /(?:href|src)="([^"]*)"/.exec(html)?.[1] ?? "";
  // 属性上下文里 `&` 被转义成 `&amp;`，还原后才是 URL 本身
  return attribute.replace(/&amp;/g, "&");
}

describe("链接目的地：IPv6 字面量主机的方括号必须保留", () => {
  it.each([
    ["压缩形式与端口", "http://[::1]:1420/hello"],
    ["完整形式与查询片段", "https://[2001:db8::1]:8443/x?y=1#z"],
    ["IPv4 映射地址", "http://[::ffff:127.0.0.1]/a"],
    ["全零地址", "http://[::]/"],
    ["无路径", "http://[::1]"],
    ["无端口", "http://[2001:db8::1]/a"],
  ])("%s：方括号原样输出且可被 URL 解析", (_name, url) => {
    expect(encodeLinkDestination(url)).toBe(url);
    expect(canParseWithUrlGlobal(encodeLinkDestination(url))).toBe(true);
  });

  it("区域标识（%25eth0）保留方括号；WHATWG URL 本身不接受该形式", () => {
    // 方括号必须保留（编码后会从“URL 不支持”变成“语法损坏”），
    // 但带 zone id 的 IPv6 地址在 WHATWG URL 里本就不合法，因此不断言 canParse。
    expect(encodeLinkDestination("http://[fe80::1%25eth0]/x")).toBe("http://[fe80::1%25eth0]/x");
  });

  it("带 userinfo 时仍识别主机边界", () => {
    const withUserInfo = "http://user:secret@[::1]:1420/hello";
    expect(encodeLinkDestination(withUserInfo)).toBe(withUserInfo);
    expect(canParseWithUrlGlobal(withUserInfo)).toBe(true);
  });

  it("协议相对 // 形式同样保留方括号", () => {
    expect(encodeLinkDestination("//[::1]:1420/hello")).toBe("//[::1]:1420/hello");
    expect(encodeLinkDestination("//user@[::1]:1420/a")).toBe("//user@[::1]:1420/a");
  });

  it("userinfo 里带 %XX 时 UTF-16 偏移不跑偏，主机方括号仍保留", () => {
    // 回归：百分号转义跳过曾与 UTF-16 偏移失同步，导致主机方括号被编码
    expect(encodeLinkDestination("//a%21b@[2001:db8::2]:1234/b")).toBe(
      "//a%21b@[2001:db8::2]:1234/b",
    );
    expect(encodeLinkDestination("http://a%21b@[2001:db8::2]:1234/b")).toBe(
      "http://a%21b@[2001:db8::2]:1234/b",
    );
    expect(encodeLinkDestination("//a%20b%21c@[::1]:1420/x")).toBe("//a%20b%21c@[::1]:1420/x");
    // 带 %XX 的 userinfo + 中文路径 + emoji 同时出现
    expect(encodeLinkDestination("//u%21@[2001:db8::2]:1234/中文/😀")).toBe(
      "//u%21@[2001:db8::2]:1234/%E4%B8%AD%E6%96%87/%F0%9F%98%80",
    );
    expect(destinationOf("[本机](//a%21b@[2001:db8::2]:1234/b)")).toBe(
      "//a%21b@[2001:db8::2]:1234/b",
    );
  });

  it("链接与图片在 HTML 输出里都保留方括号", () => {
    expect(render("[本机](http://[::1]:1420/hello)")).toBe(
      '<p><a href="http://[::1]:1420/hello">本机</a></p>\n',
    );
    expect(render("![图](http://[::1]:1420/i.png)")).toBe(
      '<p><img src="http://[::1]:1420/i.png" alt="图" /></p>\n',
    );
    expect(destinationOf("![图](https://[2001:db8::1]:8443/i.png)")).toBe(
      "https://[2001:db8::1]:8443/i.png",
    );
  });

  it("主机边界之外的方括号仍然按 URL 语义编码", () => {
    // 路径、查询、片段里的方括号不是 URL 语法分隔符
    expect(encodeLinkDestination("http://[::1]/a[b]")).toBe("http://[::1]/a%5Bb%5D");
    expect(encodeLinkDestination("http://example.com/a[b]c")).toBe("http://example.com/a%5Bb%5Dc");
    expect(encodeLinkDestination("http://example.com/?q=[1]")).toBe(
      "http://example.com/?q=%5B1%5D",
    );
    expect(encodeLinkDestination("http://example.com/#[x]")).toBe("http://example.com/#%5Bx%5D");
    expect(encodeLinkDestination("/path/[brackets]/x.png")).toBe("/path/%5Bbrackets%5D/x.png");
  });

  it("畸形方括号不导致崩溃或越界改写", () => {
    // 未闭合：没有可识别的主机范围，方括号按普通字符编码
    expect(encodeLinkDestination("http://[::1")).toBe("http://%5B::1");
    // 多余的闭合方括号不属于主机范围
    expect(encodeLinkDestination("http://[::1]]")).toBe("http://[::1]%5D");
    expect(encodeLinkDestination("http://example.com/[x]")).toBe("http://example.com/%5Bx%5D");
  });
});

describe("链接目的地：IPv6 修复不改变既有编码行为", () => {
  it("中文与 emoji 仍按码点编码，不抛 URIError", () => {
    expect(destinationOf("[本机](http://[::1]:1420/中文/😀)")).toBe(
      "http://[::1]:1420/%E4%B8%AD%E6%96%87/%F0%9F%98%80",
    );
  });

  it("既有百分号转义不二次编码", () => {
    expect(destinationOf("[本机](http://[::1]:1420/a%20b)")).toBe("http://[::1]:1420/a%20b");
    expect(encodeLinkDestination("foo%20bä")).toBe("foo%20b%C3%A4");
    expect(encodeLinkDestination("/100%")).toBe("/100%25");
    expect(encodeLinkDestination("/a%zzb")).toBe("/a%25zzb");
  });

  it("空格、引号、反斜杠仍按 URL 语义编码", () => {
    expect(encodeLinkDestination("/my uri")).toBe("/my%20uri");
    expect(encodeLinkDestination('"title"')).toBe("%22title%22");
    expect(encodeLinkDestination("foo\\bar")).toBe("foo%5Cbar");
    expect(encodeLinkDestination("https://example.com?find=\\*")).toBe(
      "https://example.com?find=%5C*",
    );
  });

  it("data / blob / mailto 与非层级协议不受影响", () => {
    expect(encodeLinkDestination("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
    expect(encodeLinkDestination("blob:abc")).toBe("blob:abc");
    expect(encodeLinkDestination("mailto:a@b.com")).toBe("mailto:a@b.com");
    expect(encodeLinkDestination("javascript:alert(1)")).toBe("javascript:alert(1)");
    expect(encodeLinkDestination("javascript:[x]")).toBe("javascript:%5Bx%5D");
  });

  it("片段导出与静态渲染一致", () => {
    const markdown = "[本机](http://[::1]:1420/hello)";
    expect(renderFragmentHtml(markdown)).toBe(render(markdown));
  });
});
