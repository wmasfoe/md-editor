/**
 * @file html-table-extract.ts
 * @description 纯字符串 HTML 表格静态网格提取（不创建 DOM、不执行脚本、不加载资源）。
 *
 * ## 为什么不用 DOMParser / innerHTML
 *
 * 剪贴板里的 `text/html` 来自不可信外部软件。即使 DOMParser 通常是惰性的，也仍会
 * 构建完整 HTML 文档并可能挂接资源/自定义元素钩子；渲染层本身也禁止用 innerHTML
 * 装载用户内容。这里只做**词法级**字符串扫描：
 *
 * - 完全不触碰 DOM / `eval` / `Function`，Node 与浏览器行为一致；
 * - 只读取 `<table>/<tr>/<td>/<th>` 结构与单元格文本，忽略所有属性与样式；
 * - `<script>/<style>/<template>/<noscript>` 等原始文本内容整体跳过，绝不进入单元格；
 * - 任何 `colspan` / `rowspan` 不等于 1 的单元格都标记为 `merged`：矩形网格无法
 *   忠实表达合并格，调用方必须整次拒绝粘贴。
 *
 * 属性永远不会被解释为 URL，因此不会产生任何网络请求；无法识别或畸形标签按文本
 * 或忽略处理，不会抛出异常。
 */

export type HtmlTableExtraction =
  | { readonly kind: "none" }
  | { readonly kind: "merged" }
  | { readonly kind: "grid"; readonly rows: readonly (readonly string[])[] };

interface ParsedTag {
  readonly closing: boolean;
  readonly name: string;
  readonly attrs: string;
  readonly next: number;
}

const RAW_TEXT_TAGS = new Set(["script", "style", "template", "noscript", "textarea", "xmp"]);
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu, (match, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
        return match;
      }
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

function normalizeTextToken(raw: string): string {
  // 普通 HTML 流空白折叠为单个空格；`<br>`/块边界另行插入真实换行。
  return decodeHtmlEntities(raw).replace(/[\t\n\r\f ]+/gu, " ");
}

/** 读取开始标签到匹配 `>`；引号内的 `>` 不截断。畸形标签返回 null。 */
function parseTagAt(html: string, start: number): ParsedTag | null {
  const length = html.length;
  let index = start + 1;
  let closing = false;
  if (html[index] === "/") {
    closing = true;
    index += 1;
  }
  // HTML 标签名必须以 ASCII 字母开头；`<3 and 7>` 这类文本不得被当作标签吞掉。
  if (!/[A-Za-z]/u.test(html[index] ?? "")) {
    return null;
  }
  const nameStart = index;
  index += 1;
  while (index < length && /[A-Za-z0-9:-]/u.test(html[index] ?? "")) {
    index += 1;
  }
  const name = html.slice(nameStart, index).toLowerCase();
  const attrsStart = index;
  let quote: string | null = null;
  let end = index;
  for (; end < length; end += 1) {
    const ch = html[end] ?? "";
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") {
      break;
    }
  }
  if (end >= length) {
    return null;
  }
  const attrs = html.slice(attrsStart, end);
  let next = end + 1;
  if (!closing && RAW_TEXT_TAGS.has(name)) {
    // 原始文本元素内容不是可见文档文本，整体跳过直到对应结束标签。
    const closePattern = new RegExp(`</${name}\\s*>`, "giu");
    closePattern.lastIndex = next;
    const closeMatch = closePattern.exec(html);
    next = closeMatch ? closeMatch.index + closeMatch[0].length : length;
  }
  return { closing, name, attrs, next };
}

function isNonUnitSpanValue(raw: string): boolean {
  const value = raw.trim();
  if (value === "") {
    return false;
  }
  if (/^\d+$/u.test(value)) {
    return Number.parseInt(value, 10) !== 1;
  }
  return true;
}

/**
 * 该属性存在且不等于 1 ⇒ 合并格（无法映射到矩形网格）。
 *
 * 逐属性名/值扫描，而不是在整串 `attrs` 上跑正则：`title="a colspan=2"`、
 * `data-rowspan="2"`、`style="..."` 里出现的文字不是属性名，绝不能误判为合并格。
 */
function hasNonUnitSpan(attrs: string, name: "colspan" | "rowspan"): boolean {
  const length = attrs.length;
  let index = 0;
  while (index < length) {
    while (index < length && /[\s/]/u.test(attrs[index] ?? "")) {
      index += 1;
    }
    if (index >= length) {
      break;
    }
    const nameStart = index;
    while (index < length && !/[\s=/>]/u.test(attrs[index] ?? "")) {
      index += 1;
    }
    if (index === nameStart) {
      index += 1;
      continue;
    }
    const attrName = attrs.slice(nameStart, index).toLowerCase();
    while (index < length && /\s/u.test(attrs[index] ?? "")) {
      index += 1;
    }
    let value = "";
    if (attrs[index] === "=") {
      index += 1;
      while (index < length && /\s/u.test(attrs[index] ?? "")) {
        index += 1;
      }
      const quote = attrs[index];
      if (quote === '"' || quote === "'") {
        index += 1;
        const valueStart = index;
        while (index < length && attrs[index] !== quote) {
          index += 1;
        }
        value = attrs.slice(valueStart, index);
        if (index < length) {
          index += 1;
        }
      } else {
        const valueStart = index;
        while (index < length && !/[\s/>]/u.test(attrs[index] ?? "")) {
          index += 1;
        }
        value = attrs.slice(valueStart, index);
      }
    }
    if (attrName === name && isNonUnitSpanValue(value)) {
      return true;
    }
  }
  return false;
}

function trimCellText(text: string): string {
  return text.replace(/^[\t\n\r\f ]+|[\t\n\r\f ]+$/gu, "");
}

/**
 * 从剪贴板 HTML 中提取第一个非空表格的静态网格文本。
 *
 * - 没有 `<table>` 或表格没有任何单元格 ⇒ `{ kind: "none" }`；
 * - 表格出现合并格 ⇒ `{ kind: "merged" }`（哪怕同时有 text/plain 也拒绝）；
 * - 正常表格 ⇒ 每行每个单元格的可见文本（`<br>` 记为换行，空白折叠）。
 */
export function extractHtmlTableGrid(html: string): HtmlTableExtraction {
  if (!html || !html.trim()) {
    return { kind: "none" };
  }
  const length = html.length;
  let index = 0;
  let seenTable = false;
  let tableDepth = 0;
  let merged = false;
  let rows: string[][] = [];
  let currentRow: string[] | null = null;
  let currentCellParts: string[] | null = null;

  const finalizeCell = () => {
    if (currentCellParts === null) {
      return;
    }
    if (!currentRow) {
      currentRow = [];
    }
    currentRow.push(trimCellText(currentCellParts.join("")));
    currentCellParts = null;
  };
  const finalizeRow = () => {
    finalizeCell();
    if (currentRow && currentRow.length > 0) {
      rows.push(currentRow);
    }
    currentRow = null;
  };
  const finishTable = (): HtmlTableExtraction | null => {
    finalizeRow();
    if (rows.length === 0) {
      // 空表不是有效数据：继续寻找后续表格；若没有则最终返回 none。
      return null;
    }
    return merged ? { kind: "merged" } : { kind: "grid", rows };
  };
  const appendText = (raw: string) => {
    if (currentCellParts !== null && raw) {
      currentCellParts.push(normalizeTextToken(raw));
    }
  };
  const appendBreak = () => {
    if (currentCellParts !== null) {
      currentCellParts.push("\n");
    }
  };

  while (index < length) {
    const lt = html.indexOf("<", index);
    if (lt < 0) {
      if (tableDepth >= 1) {
        appendText(html.slice(index));
      }
      break;
    }
    if (lt > index && tableDepth >= 1) {
      appendText(html.slice(index, lt));
    }
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      index = commentEnd < 0 ? length : commentEnd + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const declarationEnd = html.indexOf(">", lt + 2);
      index = declarationEnd < 0 ? length : declarationEnd + 1;
      continue;
    }
    const tag = parseTagAt(html, lt);
    if (!tag) {
      if (tableDepth >= 1) {
        appendText("<");
      }
      index = lt + 1;
      continue;
    }
    index = tag.next;

    if (tag.name === "table") {
      if (!seenTable && !tag.closing) {
        seenTable = true;
        tableDepth = 1;
        merged = false;
        rows = [];
        currentRow = null;
        currentCellParts = null;
      } else if (seenTable && tag.closing) {
        tableDepth -= 1;
        if (tableDepth <= 0) {
          const finished = finishTable();
          if (finished) {
            return finished;
          }
          seenTable = false;
          tableDepth = 0;
          merged = false;
          rows = [];
          currentRow = null;
          currentCellParts = null;
        }
      } else if (seenTable && !tag.closing) {
        tableDepth += 1;
      }
      continue;
    }

    if (!seenTable || tableDepth <= 0) {
      continue;
    }
    if (tableDepth > 1) {
      // 嵌套表：结构标签并入外层单元格文本，仅保留 <br> 换行。
      if (!tag.closing && tag.name === "br") {
        appendBreak();
      }
      continue;
    }

    if (tag.name === "tr") {
      if (tag.closing) {
        finalizeRow();
      } else {
        finalizeRow();
        currentRow = [];
      }
      continue;
    }
    if (tag.name === "td" || tag.name === "th") {
      if (tag.closing) {
        finalizeCell();
      } else {
        finalizeCell();
        if (!currentRow) {
          currentRow = [];
        }
        currentCellParts = [];
        if (hasNonUnitSpan(tag.attrs, "colspan") || hasNonUnitSpan(tag.attrs, "rowspan")) {
          merged = true;
        }
      }
      continue;
    }
    if (!tag.closing && tag.name === "br") {
      appendBreak();
      continue;
    }
    if (tag.closing && (tag.name === "p" || tag.name === "div" || tag.name === "li")) {
      appendBreak();
    }
  }

  if (seenTable && tableDepth >= 1) {
    const finished = finishTable();
    if (finished) {
      return finished;
    }
  }
  return { kind: "none" };
}
