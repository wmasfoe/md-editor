/**
 * 容器行（引用 / 列表）前缀解析：CommonMark 列宽与缩进代码块识别。
 *
 * 供 continuation.ts 的续行等价视图与 container-boundary.ts 的容器边界扫描共用，
 * 作为「容器标记后空白按 4 列 tab stop 计算、≥4 列起属于缩进代码块」的唯一实现。
 */
export interface ParsedContainerLine {
  readonly prefix: string;
  readonly content: string;
  readonly hasMarker: boolean;
  readonly hasQuote: boolean;
  readonly hasList: boolean;
  /** 容器标记之后剩余 ≥4 列缩进：CommonMark §4.4 缩进代码块（不参与续行前缀补齐 / 惰性续行） */
  readonly indentedCode: boolean;
}

const LIST_MARKER = /^([-+*]|\d{1,9}[.)])(?=[ \t]|$)/;

/** 按 CommonMark 4 列 Tab stop 计算一段文本结束后的列号 */
export function advanceColumn(column: number, text: string): number {
  let next = column;
  for (const char of text) {
    next += char === "\t" ? 4 - (next % 4) : 1;
  }
  return next;
}

/** 拆出行首容器前缀（引用/列表）与正文；列表标记折算为等宽空格作为续行缩进 */
export function parseContainerLine(line: string): ParsedContainerLine {
  let index = 0;
  let column = 0;
  let prefix = "";
  let hasMarker = false;
  let hasQuote = false;
  let hasList = false;
  let indentedCode = false;
  /** `>` 后紧跟 Tab 时，Tab 展开后除 1 列分隔外剩余的内容缩进列数 */
  let carriedIndent = 0;
  while (index < line.length) {
    // 容器标记后的空白：<4 列作为容器分隔/缩进并入前缀；≥4 列起为缩进代码块，保留在正文里
    let end = index;
    while (end < line.length && (line[end] === " " || line[end] === "\t")) end += 1;
    const whitespace = line.slice(index, end);
    const endColumn = advanceColumn(column, whitespace);
    const indentColumns = carriedIndent + (endColumn - column);
    carriedIndent = 0;
    if (end > index) {
      if (hasMarker && end < line.length && indentColumns >= 4) {
        indentedCode = true;
        break;
      }
      prefix += whitespace;
      column = endColumn;
      index = end;
      if (index >= line.length) break;
    }
    if (line[index] === ">") {
      const next = line[index + 1];
      const hasSeparator = next === " " || next === "\t";
      const consumed = hasSeparator ? line.slice(index, index + 2) : ">";
      const tabColumns = next === "\t" ? 4 - ((column + 1) % 4) : 0;
      prefix += hasSeparator ? "> " : ">";
      column = advanceColumn(column, consumed);
      index += consumed.length;
      hasMarker = true;
      hasQuote = true;
      // Tab 展开后只有 1 列属于 `>` 的可选分隔空格，其余列是内容缩进（下次空白扫描合并计算）
      carriedIndent = tabColumns > 1 ? tabColumns - 1 : 0;
      continue;
    }
    const marker = LIST_MARKER.exec(line.slice(index));
    if (marker) {
      const markerText = marker[1] ?? "";
      const markerEnd = index + markerText.length;
      const markerColumn = column + markerText.length;
      let whitespaceEnd = markerEnd;
      while (
        whitespaceEnd < line.length &&
        (line[whitespaceEnd] === " " || line[whitespaceEnd] === "\t")
      ) {
        whitespaceEnd += 1;
      }
      const markerWhitespace = line.slice(markerEnd, whitespaceEnd);
      const markerEndColumn = advanceColumn(markerColumn, markerWhitespace);
      const whitespaceColumns = markerEndColumn - markerColumn;
      hasMarker = true;
      hasList = true;
      if (whitespaceEnd >= line.length) {
        prefix += " ".repeat(markerText.length + whitespaceColumns);
        column = markerEndColumn;
        index = whitespaceEnd;
        break;
      }
      if (whitespaceColumns > 4) {
        // CommonMark：标记后 >4 列空白时只保留 1 列作为列表项分隔，其余构成缩进代码块
        prefix += " ".repeat(markerText.length + 1);
        indentedCode = true;
        index = markerEnd + 1;
        break;
      }
      prefix += " ".repeat(markerText.length + whitespaceColumns);
      column = markerEndColumn;
      index = whitespaceEnd;
      continue;
    }
    break;
  }
  return { prefix, content: line.slice(index), hasMarker, hasQuote, hasList, indentedCode };
}
