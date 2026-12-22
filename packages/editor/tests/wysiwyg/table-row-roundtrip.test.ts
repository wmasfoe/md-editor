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

  it("展示文本与源码文本互逆：偶数反斜杠逐字互逆，奇数反斜杠渲染等价且稳定", () => {
    // 解码结果里 `|` 前的反斜杠数恒为偶数（GFM §4.10 只剥紧贴管道的 1 个），
    // 所以偶数前缀能做到逐字互逆。
    const evenSamples = ["a|b", "a\\\\|b", "a\\\\\\\\|b", "a\\b", "plain", "a\\*b|c"];
    for (const display of evenSamples) {
      const encoded = encodeTableCellDisplay(display);
      expect(decodeTableCellSource(encoded)).toBe(display);
      // 编码结果里的 `|` 一律被奇数个反斜杠前缀保护，可安全作为单元格源码。
      expect(splitTableRowCells(`| ${encoded} | tail |`)).toEqual([encoded, "tail"]);
    }
    // 奇数前缀的显示态（只能来自用户手输）：逐字还原在数学上不可达
    // （需 n-1=m 且 n 为奇数 ⇒ m 必须为偶数）。编码保持原样（已是奇数即已受保护），
    // 做到不切裂单元格、渲染等价、再保存一次即稳定 no-op。
    for (const display of ["a\\|b", "a\\\\\\|b"]) {
      const encoded = encodeTableCellDisplay(display);
      expect(encoded).toBe(display);
      expect(splitTableRowCells(`| ${encoded} | tail |`)).toEqual([encoded, "tail"]);
      const roundTripped = decodeTableCellSource(encoded);
      expect(roundTripped).not.toBe(display);
      expect(encodeTableCellDisplay(roundTripped)).toBe(encoded);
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

/** n 个字面反斜杠（拼接构造，避免测试源码里反斜杠转义歧义）。 */
function bs(n: number): string {
  return "\\".repeat(n);
}

describe("GFM §4.10：单元格内 1/2/3/4 个反斜杠接 `|` 的编解码（与 marked 实测对齐）", () => {
  it("decode 只剥紧贴 `|` 的 1 个反斜杠（代码跨度内、外一致）", () => {
    // marked 实测：`| `a\\\|b` |` 切出的单元格行内为 `a\\|b`（渲染 <code>a\\|b</code>），
    // 即切分器只消费紧贴 `|` 的那 1 个反斜杠，剩余反斜杠交给行内 Markdown 解释。
    expect(decodeTableCellSource("`a|b`")).toBe("`a|b`");
    expect(decodeTableCellSource(`\`a${bs(1)}|b\``)).toBe("`a|b`");
    expect(decodeTableCellSource(`\`a${bs(2)}|b\``)).toBe(`\`a${bs(2)}|b\``);
    expect(decodeTableCellSource(`\`a${bs(3)}|b\``)).toBe(`\`a${bs(2)}|b\``);
    expect(decodeTableCellSource(`\`a${bs(4)}|b\``)).toBe(`\`a${bs(4)}|b\``);
    expect(decodeTableCellSource(`\`a${bs(5)}|b\``)).toBe(`\`a${bs(4)}|b\``);
    // 代码跨度外同一规则（外层 `\\` 随后由行内转义规则解释，不在此处多剥）。
    expect(decodeTableCellSource(`a${bs(1)}|b`)).toBe("a|b");
    expect(decodeTableCellSource(`a${bs(3)}|b`)).toBe(`a${bs(2)}|b`);
    expect(decodeTableCellSource(`a${bs(5)}|b`)).toBe(`a${bs(4)}|b`);
  });

  it("代码跨度内奇数前缀源码 ↔ 偶数前缀显示逐字互逆（源码 → 显示 → 编码回源码）", () => {
    for (const n of [1, 3, 5]) {
      const cell = `\`a${bs(n)}|b\``;
      expect(splitTableRowCells(`| ${cell} | tail |`)).toEqual([cell, "tail"]);
      const display = decodeTableCellSource(cell);
      expect(display).toBe(`\`a${bs(n - 1)}|b\``);
      expect(encodeTableCellDisplay(display)).toBe(cell);
    }
  });

  it("显示态偶数 0/2/4 逐字互逆，且编码后仍是单个单元格（绝不出偶数前缀）", () => {
    for (const m of [0, 2, 4]) {
      const display = `\`a${bs(m)}|b\``;
      const encoded = encodeTableCellDisplay(display);
      expect(encoded).toBe(`\`a${bs(m + 1)}|b\``);
      expect(decodeTableCellSource(encoded)).toBe(display);
      expect(splitTableRowCells(`| ${encoded} | tail |`)).toEqual([encoded, "tail"]);
    }
  });

  it("未修改保存零漂移：整行切分后源码单元与编码结果字节不变", () => {
    for (const n of [1, 3, 5]) {
      const row = `| \`a${bs(n)}|b\` | tail |`;
      const cells = splitTableRowCells(row);
      expect(cells).toEqual([`\`a${bs(n)}|b\``, "tail"]);
      // 解码后再编码回到同一源码单元（未修改保存不漂移）。
      expect(encodeTableCellDisplay(decodeTableCellSource(cells[0]!))).toBe(cells[0]);
    }
  });
});
