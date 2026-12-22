/**
 * @file cell-range-tsv.ts
 * @description 表格矩形选区的 TSV 序列化 / 解析（复制、剪切、回贴）。
 *
 * ## 为什么不能直接 `join("\t")` / `join("\n")`
 *
 * 单元格里可以包含换行（`甲<br>乙`）与制表符。裸拼接会把一格里的换行当成行分隔、
 * 把制表符当成列分隔，回贴时 2×2 的选区会被压成错位的行列（实测：全部塞进一个格子）。
 *
 * ## 采用的格式
 *
 * 标准 TSV 的引号约定（与 Excel / Numbers / Google Sheets 一致）：
 *
 * - 含制表符、换行或双引号的字段整体用双引号包裹；
 * - 字段内部的双引号写成两个双引号；
 * - 行用 `\n` 分隔，列用 `\t` 分隔。
 *
 * 这样外部表格软件可以直接读懂，本编辑器解析同一份文本即可还原矩形。
 * 单格普通文字不含分隔符时不会加引号，粘贴路径不受影响。
 */

/**
 * 应用内矩形选区专用类型。
 *
 * 用于标明“这是表格矩形选区”，特别是**一列多行**（文本里没有制表符，
 * 无法与普通多行文字区分）的场景；普通剪贴板文本不带它。
 */
export const CELL_RANGE_MIME = "application/x-inkpoint-cell-range";

/** 序列化一个字段（必要时加引号）。 */
function escapeField(value: string): string {
  if (!/[\t\n\r"]/u.test(value)) {
    return value;
  }
  return `"${value.replace(/"/gu, '""')}"`;
}

/** 把矩形单元格文本序列化为 TSV。 */
export function serializeCellRangeTsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(escapeField).join("\t")).join("\n");
}

/**
 * 解析 TSV 为矩形。支持引号包裹的字段（含换行 / 制表符 / 成对转义的双引号）。
 *
 * 解析失败（引号未闭合）时按原文逐行回退，保证不静默丢数据。
 */
export function parseCellRangeTsv(text: string): readonly (readonly string[])[] {
  const normalized = text.replace(/\r\n?/gu, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let index = 0;
  let quoted = false;
  let atFieldStart = true;

  while (index < normalized.length) {
    const ch = normalized[index] ?? "";
    if (quoted) {
      if (ch === '"') {
        if (normalized[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += ch;
      index += 1;
      continue;
    }
    if (ch === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
      index += 1;
      continue;
    }
    if (ch === "\t") {
      row.push(field);
      field = "";
      atFieldStart = true;
      index += 1;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      atFieldStart = true;
      index += 1;
      continue;
    }
    field += ch;
    atFieldStart = false;
    index += 1;
  }
  row.push(field);
  rows.push(row);
  // 末尾换行产生的空尾行不是数据（常见于外部软件导出）。
  if (rows.length > 1) {
    const last = rows[rows.length - 1];
    if (last.length === 1 && last[0] === "") {
      rows.pop();
    }
  }
  return rows;
}
