import { describe, expect, it } from "vitest";
import { serializeTableRow } from "../../src/wysiwyg/editing/table-editing.ts";
import {
  decodeTableCellSource,
  encodeTableCellDisplay,
  splitTableRowCells,
} from "../../src/wysiwyg/widgets/table/cell-text.ts";

/** `serializeTableRow ∘ splitTableRowCells` 行往返 */
function roundTrip(row: string): string {
  return serializeTableRow(splitTableRowCells(row), rowHasLeading(row));
}

function rowHasLeading(row: string): boolean {
  return row.trimStart().startsWith("|");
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
 * | 转义竖线 `\|` | ✅ | 修复后不再二次转义（见下） |
 *
 * ## 已修复：转义竖线的二次转义（数据损坏）
 *
 * 旧实现里 `splitTableRowCells` 不反转义 `\|`，而 `serializeTableRow` 的
 * `escapeTableCellText` 会**再转义**一次 → 含转义竖线的单元格每 commit 一次就多一个
 * 反斜杠（`a \| b` → `a \\| b` → `a \\\\| b` …）。
 *
 * 现在职责拆开：`split` 输出**源码**单元文本，`serialize` 只给**未转义**管道补反斜杠，
 * 已转义写法保持原样。展示层用 `decodeTableCellSource` 解码，写入用
 * `encodeTableCellDisplay` 编码，两者互逆。
 *
 * 但「规范行往返恒等」仍不等于「全局恒等」：非规范 padded 行依旧会被规范化，
 * 因此 PM-4 的『跳出先于 commit』硬契约**继续强制**，不得以本举证为由豁免。
 */
describe("PM-4 举证：表格行往返恒等（serializeTableRow ∘ splitTableRowCells）", () => {
  it("规范行（无前导管道）往返恒等 → 同文本提交是 no-op", () => {
    expect(roundTrip("a | b")).toBe("a | b");
  });

  it("规范行（有前导管道）往返恒等 → 同文本提交是 no-op", () => {
    expect(roundTrip("| a | b |")).toBe("| a | b |");
  });

  it("🔴 非规范 padded 行被静默规范化 → PM-4 顺序契约不可豁免", () => {
    // E10/T20-cell 同款夹具
    expect(roundTrip("|  a  | b |")).toBe("| a | b |");
    expect(roundTrip("|  a  | b |")).not.toBe("|  a  | b |");
  });

  it("🔴 全 padded 行同样被规范化", () => {
    expect(roundTrip("|  a  |  b  |")).toBe("| a | b |");
  });

  it("🔴 尾随空格单元格同样被规范化", () => {
    expect(roundTrip("| a  | b |")).toBe("| a | b |");
  });

  it("转义竖线往返恒等（二次转义缺陷已修复，反斜杠不得倍增）", () => {
    expect(roundTrip("| a \\| b | c |")).toBe("| a \\| b | c |");
    expect(splitTableRowCells("| a \\| b | c |")).toEqual(["a \\| b", "c"]);
    // 反复往返保持稳定（每次 commit 不得让反斜杠继续增长）。
    let row = "| a \\| b | c |";
    for (let pass = 0; pass < 5; pass += 1) {
      row = roundTrip(row);
    }
    expect(row).toBe("| a \\| b | c |");
  });

  it("展示文本与源码文本互逆（解码/编码对称）", () => {
    const samples = ["a|b", "a\\|b", "a\\\\|b", "a\\b", "plain", "a\\*b|c"];
    for (const display of samples) {
      const encoded = encodeTableCellDisplay(display);
      expect(decodeTableCellSource(encoded)).toBe(display);
      // 编码结果里的 `|` 一律被奇数个反斜杠前缀保护，可安全作为单元格源码。
      expect(splitTableRowCells(`| ${encoded} | tail |`)).toEqual([encoded, "tail"]);
    }
  });

  it("契约结论：PM-4 的『跳出先于 commit』是硬契约，不得以本举证为由豁免", () => {
    const canonical = roundTrip("| a | b |");
    const padded = roundTrip("|  a  | b |");
    // 规范行恒等 ≠ 全局恒等：非规范行存在，故顺序契约必须保持强制
    expect(canonical).toBe("| a | b |");
    expect(padded).not.toBe("|  a  | b |");
  });
});
