import { describe, expect, it } from "vitest";
import { toggleStrikethroughMarkdown } from "../../src/lib/strikethrough-toggle.ts";

describe("移动端删除线切换（与桌面端 toggleStrikethrough 同一语义）", () => {
  it("纯文本选区用主写法 `~~` 包裹，光标落在内容之后", () => {
    const result = toggleStrikethroughMarkdown("strike", 0, 6);
    expect(result.nextMarkdown).toBe("~~strike~~");
    expect(result.newCursor).toBe(10);
  });

  it("选中 `~~strike~~` 全文再切换 ⇒ 解包", () => {
    const result = toggleStrikethroughMarkdown("~~strike~~", 0, 11);
    expect(result.nextMarkdown).toBe("strike");
    expect(result.newCursor).toBe(6);
  });

  it("选中单波浪号 `~strike~` 全文再切换 ⇒ 解包（不得变成 ~~~strike~~~）", () => {
    const result = toggleStrikethroughMarkdown("~strike~", 0, 9);
    expect(result.nextMarkdown).toBe("strike");
    expect(result.nextMarkdown).not.toBe("~~~strike~~~");
    expect(result.newCursor).toBe(6);
  });

  it("仅选中内容文本、外部由单波浪号包裹 ⇒ 解包", () => {
    const result = toggleStrikethroughMarkdown("~strike~", 1, 7);
    expect(result.nextMarkdown).toBe("strike");
    expect(result.nextMarkdown).not.toContain("~");
    expect(result.newCursor).toBe(6);
  });

  it("仅选中内容文本、外部由双波浪号包裹 ⇒ 解包（长的定界符优先）", () => {
    const result = toggleStrikethroughMarkdown("~~strike~~", 2, 8);
    expect(result.nextMarkdown).toBe("strike");
    expect(result.newCursor).toBe(6);
  });

  it("混合上下文里只解包紧邻选区的那个波浪号对", () => {
    const result = toggleStrikethroughMarkdown("前~删除~后", 2, 4);
    expect(result.nextMarkdown).toBe("前删除后");
  });

  it("空选区保持原生命令行为：插入 `~~~~` 且光标居中", () => {
    const result = toggleStrikethroughMarkdown("hello ", 6, 6);
    expect(result.nextMarkdown).toBe("hello ~~~~");
    expect(result.newCursor).toBe(8);
  });

  it("包裹后再次切换回到纯文本", () => {
    const wrapped = toggleStrikethroughMarkdown("strike", 0, 6);
    const unwrapped = toggleStrikethroughMarkdown(
      wrapped.nextMarkdown,
      0,
      wrapped.nextMarkdown.length,
    );
    expect(unwrapped.nextMarkdown).toBe("strike");
  });
});
