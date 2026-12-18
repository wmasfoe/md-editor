import { describe, expect, it } from "vitest";
import { serializeTableRow } from "../../src/wysiwyg/editing/table-editing.ts";
import { splitTableRowCells } from "../../src/wysiwyg/projections/table-projection.ts";

/** `serializeTableRow ∘ splitTableRowCells` 行往返 */
function roundTrip(row: string, leading: boolean): string {
  return serializeTableRow(splitTableRowCells(row, leading), leading);
}

/**
 * PM-4 举证义务（Architect 共识评审 pass-2 Nit-3 明确要求）。
 *
 * 背景：`table-widget.ts` 的 Tab 分支此前先 `flushCellCommit`（**文档变更**）再移动焦点，
 * 会破坏 T20「零文本变更」契约。D-1 的硬契约是**括号跳出先于任何 commit**。
 * 作为**纵深防御**，须证明「同文本提交是 no-op」的适用边界。
 *
 * ## 实测结论（本文件即回归锁，不得回退）
 *
 * | 行类 | 往返恒等？ | 含义 |
 * |---|---|---|
 * | 规范行（无 padding） | ✅ | 同文本提交确为 no-op（`commitTableCell` 的两道守卫生效） |
 * | padded / 尾随空格 | ❌ 被规范化 | **同文本提交会改文档** → PM-4 顺序契约**不可豁免** |
 * | 转义竖线 `\|` | ✅ | 已有正确转义不再重复（见下） |
 *
 * ## 转义竖线回归锁
 *
 * `splitTableRowCells` 返回的是已编码源码片段（保留 `\|`），`serializeTableRow` 的
 * `escapeTableCellText` 按反斜杠奇偶识别裸竖线：只对未转义竖线补一次 `\`，
 * 已编码的 `\|` / `\\\|` 保持原字节，不再出现反斜杠倍增。
 */
describe("PM-4 举证：表格行往返恒等（serializeTableRow ∘ splitTableRowCells）", () => {
  it("规范行（无前导管道）往返恒等 → 同文本提交是 no-op", () => {
    expect(roundTrip("a | b", false)).toBe("a | b");
  });

  it("规范行（有前导管道）往返恒等 → 同文本提交是 no-op", () => {
    expect(roundTrip("| a | b |", true)).toBe("| a | b |");
  });

  it("🔴 非规范 padded 行被静默规范化 → PM-4 顺序契约不可豁免", () => {
    // E10/T20-cell 同款夹具
    expect(roundTrip("|  a  | b |", true)).toBe("| a | b |");
    expect(roundTrip("|  a  | b |", true)).not.toBe("|  a  | b |");
  });

  it("🔴 全 padded 行同样被规范化", () => {
    expect(roundTrip("|  a  |  b  |", true)).toBe("| a | b |");
  });

  it("🔴 尾随空格单元格同样被规范化", () => {
    expect(roundTrip("| a  | b |", true)).toBe("| a | b |");
  });

  it("转义竖线往返保持单层转义（已有正确转义不重复）", () => {
    // splitTableRowCells 保留源码片段；serializeTableRow 按奇偶只转义裸竖线。
    expect(roundTrip("| a \\| b | c |", true)).toBe("| a \\| b | c |");
    const alreadyEscapedPipe = `${"\\".repeat(3)}| b`;
    expect(roundTrip(`| a ${alreadyEscapedPipe} | c |`, true)).toBe(
      `| a ${alreadyEscapedPipe} | c |`,
    );
    expect(splitTableRowCells("| a \\| b | c |", true)).toEqual(["a \\| b", "c"]);
  });

  it("契约结论：PM-4 的『跳出先于 commit』是硬契约，不得以本举证为由豁免", () => {
    const canonical = roundTrip("| a | b |", true);
    const padded = roundTrip("|  a  | b |", true);
    // 规范行恒等 ≠ 全局恒等：非规范行存在，故顺序契约必须保持强制
    expect(canonical).toBe("| a | b |");
    expect(padded).not.toBe("|  a  | b |");
  });
});
