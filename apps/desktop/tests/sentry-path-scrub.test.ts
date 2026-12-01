/**
 * 上报前路径脱敏：事件文案里的绝对路径与文件名统一替换成占位符。
 *
 * 背景（INKPOINT-F/G/H/J/M/N）：文件系统错误天然带工作区路径。旧实现只对风格学习事件
 * 抹路径，于是「打开着的文件夹被删掉」这类事件会把用户的完整目录结构送上去；
 * 同时同一个 bug 因路径不同被 Sentry 拆成多个 issue，告警噪音被放大。
 */
import { describe, expect, it } from "vitest";
import { handleBeforeSend, scrubPaths } from "../src/app/error-reporting/sentry";

describe("事件文案脱敏", () => {
  it("removes absolute paths and file names but keeps the error description", () => {
    const event = {
      message: "读取样本失败：/Users/me/notes/diary/private.md 无法读取",
      exception: { values: [{ value: "style-learning: C:\\Users\\me\\notes\\a.md 不存在" }] },
      tags: { feature: "style-learning" },
    };
    const scrubbed = scrubPaths(event);
    expect(scrubbed.message).toContain("读取样本失败");
    expect(scrubbed.message).not.toContain("/Users/me");
    expect(scrubbed.message).not.toContain("private.md");
    expect(scrubbed.exception.values[0]!.value).not.toContain("a.md");
    expect(scrubbed.exception.values[0]!.value).not.toContain("C:\\Users");
  });

  it("scrubs every event in beforeSend, not only style-learning ones", () => {
    const style = handleBeforeSend(
      { message: "风格学习失败：/Users/me/notes/a.md", tags: { feature: "style-learning" } },
      { isDev: false, isEnabled: true },
    );
    expect(style?.message).not.toContain("/Users/me");

    // 文件系统错误的真实形状：Rust 侧把路径拼进错误串。
    const fsEvent = handleBeforeSend(
      {
        message:
          "Failed to resolve root folder /home/user/rb-author/build/test-work/inkpoint/cases/button-new-seed: No such file or directory (os error 2)",
      },
      { isDev: false, isEnabled: true },
    );
    expect(fsEvent?.message).toBe(
      "Failed to resolve root folder [path]: No such file or directory (os error 2)",
    );
    expect(fsEvent?.message).not.toContain("/home/user");
  });

  it("keeps numbers, versions and ordinary text intact", () => {
    expect(scrubPaths({ message: "比例 12/34，版本 1.2.3 保持稳定" }).message).toBe(
      "比例 12/34，版本 1.2.3 保持稳定",
    );
  });

  it("matches the real Rust sample errors and strips their paths", () => {
    for (const message of [
      "该文件不能作为风格样本：diary/private.md",
      "读取样本失败：/Users/me/notes/diary/private.md 不存在",
      "读取样本失败：C:\\Users\\me\\notes\\a.md 不存在",
    ]) {
      const scrubbed = scrubPaths({ message });
      expect(scrubbed.message).not.toContain("private.md");
      expect(scrubbed.message).not.toContain("a.md");
    }
  });
});

describe("CJK paths and engine failures", () => {
  it("strips Chinese file paths and bare Chinese file names", () => {
    expect(scrubPaths({ message: "该文件不能作为风格样本：日记/2024/私人.md" }).message).toBe(
      "该文件不能作为风格样本：[path]",
    );
    expect(scrubPaths({ message: "该文件不能作为风格样本：客户合同.md" }).message).toBe(
      "该文件不能作为风格样本：[file]",
    );
  });
});

describe("uppercase extensions and spaced names", () => {
  it("strips uppercase extensions and file names containing spaces", () => {
    expect(scrubPaths({ message: "该文件不能作为风格样本：合同.MD" }).message).toBe(
      "该文件不能作为风格样本：[file]",
    );
    expect(scrubPaths({ message: "该文件不能作为风格样本：我的 笔记.md" }).message).toBe(
      "该文件不能作为风格样本：[file]",
    );
    expect(scrubPaths({ message: "读取样本失败：客户 合同/2024.md 不存在" }).message).toBe(
      "读取样本失败：[path] 不存在",
    );
  });
});

describe("spaced directory names", () => {
  it("strips paths whose folders contain spaces", () => {
    expect(scrubPaths({ message: "该文件不能作为风格样本：客户A/我的 笔记.md" }).message).toBe(
      "该文件不能作为风格样本：[path]",
    );
    expect(
      scrubPaths({ message: "读取样本失败：/Users/me/我的 笔记/秘密.md 不存在" }).message,
    ).toBe("读取样本失败：[path] 不存在");
  });
});

describe("whitespace handling", () => {
  it("joins spaced segments but never merges across a newline", () => {
    expect(scrubPaths({ message: "该文件不能作为风格样本：我的\t笔记.md" }).message).toBe(
      "该文件不能作为风格样本：[file]",
    );
    const text = "读取失败: notes.md\n接下来是普通说明文字 以及更多内容.txt";
    expect(scrubPaths({ message: text }).message).toContain("接下来是普通说明文字");
  });
});

describe("extensionless absolute directories", () => {
  it("strips workspace and app-data directory paths", () => {
    const message =
      "无法创建风格学习数据目录：/Users/ikun/Library/Application Support/md-editor/style-learning (os error 13)";
    const scrubbed = scrubPaths({ message }).message;
    expect(scrubbed).toContain("无法创建风格学习数据目录");
    expect(scrubbed).not.toContain("/Users/ikun");
    expect(scrubbed).toContain("(os error 13)");

    const outside = scrubPaths({
      message: "/Users/ikun/notes/diary/private.md is outside opened folder /Users/ikun/notes.",
    }).message;
    expect(outside).not.toContain("/Users/ikun");
  });

  it("scrubs the whole labelled tail: privacy wins over keeping prose", () => {
    // 冒号后的整段视为文件名/路径。宁可少留一点描述，也不让带空格的文件名漏出去。
    expect(scrubPaths({ message: "读取样本失败：无法读取 notes.md" }).message).toBe(
      "读取样本失败：[file]",
    );
  });

  it("strips Windows directory paths without extensions", () => {
    const scrubbed = scrubPaths({
      message: "C:\\Users\\me\\notes\\secret\\a.md is outside opened folder C:\\Users\\me\\notes.",
    }).message;
    expect(scrubbed).not.toContain("Users\\me");
  });
});
