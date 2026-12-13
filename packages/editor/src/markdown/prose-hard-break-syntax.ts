/**
 * @file prose-hard-break-syntax.ts
 * @description 正文硬换行的**纯语法判据**（与编辑器交互状态无关）。
 *
 * 一句话：把「段落头 + `\` + 换行 + 续行」拼成一小段源码，交给**文档自己的 Markdown 解析器**
 * （`state.facet(language).parser`），要求解析器在该反斜杠位置产出 `HardBreak` 节点。
 *
 * 为什么用解析器而不是形状正则：反斜杠在段落末行是**字面字符**（`路径 D:\` 导出的就是 `D:\`），
 * 段中的反斜杠还可能被别的反斜杠转义（`\\`）。只有解析器知道「这里到底是不是一条硬换行」，
 * 也顺带覆盖了「续行变成标题 / 列表 / 引用 / 围栏 / HTML / 分隔线 / Setext 下划线」这些
 * 会让段落提前结束的情形 —— 不需要维护第二份块级语法表。
 *
 * 三个入口对应三种时机：
 * - {@link pendingBoundaryBecomesHardBreak}：段末写过裸换行，续行第一次落字时决定补不补 `\`；
 * - {@link trackedMarkerStillFormsHardBreak}：已登记的标记在后续编辑后是否仍然成立；
 * - {@link interiorSplitFormsHardBreak}：段中 `Shift+Enter` 把段落就地切开后，切分点是否仍是硬换行。
 *
 * 判据只解析一个段落片段，调用方只在「落字那一刻」或「被改动触及的标记」上调用它，
 * 不随光标移动或保存扫全文。
 */

import { ensureSyntaxTree, language, syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Parser, SyntaxNode } from "@lezer/common";

/** 换行字符（`normalizeLineEndings` 之后文档里只有 `\n`）。 */
export const PROSE_LINE_BREAK = "\n";

// ─────────────────────────────────────────────────────────────────────────────
// 语法判据
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 分析用语法树：优先复用已被推进的解析上下文，超时回落到快照树。
 *
 * 与 `markdown/range-index.ts` 同口径 —— 索引本身已经在每个事务后
 * `ensureSyntaxTree(doc.length, 5000)`，这里 **0 预算**只取「已就绪的那棵树」，绝不为了
 * 一次按键在 keydown 里同步解析大文档。拿不到时退化成快照树：`paragraph.to` 可能偏小，
 * 而偏小最坏只会让我们把「段末」判成「段中」（写 `\` + 换行而不是裸换行），
 * 待处理边界机制本身会把这类偏差自纠回来，不会产出字面反斜杠。
 */
function analysisTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
}

/**
 * 光标所在行的**顶层正文段落**。
 *
 * 「顶层」= `Paragraph` 的直接父节点是 `Document`：引用 / 列表 / 任务项里的段落有自己的
 * 容器前缀与前缀续行规则，属其它交付；标题、代码块、表格、HTML、MDX 里根本没有 `Paragraph`。
 *
 * 以**行首**而不是光标本身去解析：光标落在块右边界时 `resolveInner(pos, -1)` 会退到上一个
 * 兄弟节点或文档根（见 `editing/block-prefix.ts` 同一处结论），行首 + `+1` 侧解析能稳定拿到
 * 「这一行所属的块」。
 */
export function topLevelProseParagraphAt(state: EditorState, position: number): SyntaxNode | null {
  const clamped = Math.max(0, Math.min(position, state.doc.length));
  const lineFrom = state.doc.lineAt(clamped).from;
  const tree = analysisTree(state);
  for (let node: SyntaxNode | null = tree.resolveInner(lineFrom, 1); node; node = node.parent) {
    if (node.name === "Paragraph") {
      return node.parent?.name === "Document" ? node : null;
    }
    if (node.name === "Document") {
      return null;
    }
  }
  return null;
}

/**
 * `head + "\\" + 换行 + continuation` 是否在反斜杠处产出 `HardBreak`。
 *
 * `continuation` 为空（没有可续的行）时一律为假：那时反斜杠只是段落末行的字面字符。
 */
function fragmentFormsHardBreak(state: EditorState, head: string, continuation: string): boolean {
  if (!continuation) {
    return false;
  }
  const parser = state.facet(language)?.parser;
  if (!parser) {
    return false;
  }
  return fragmentHasHardBreakAt(parser, `${head}\\${PROSE_LINE_BREAK}${continuation}`, head.length);
}

/** 片段解析里「反斜杠真的构成硬换行」：解析器必须在**该偏移**产出 `HardBreak`。 */
function fragmentHasHardBreakAt(parser: Parser, text: string, backslashOffset: number): boolean {
  let found = false;
  parser.parse(text).iterate({
    enter(node) {
      if (node.name === "HardBreak" && node.from === backslashOffset) {
        found = true;
      }
    },
  });
  return found;
}

/**
 * 硬换行判据的核心：`head + "\" + 换行 + 续行` 是否在标记位置产出 `HardBreak`。
 *
 * `headEnd` 是「去掉标记之后的行尾」，`boundary` 是那条换行本身的位置 —— 两个位置分开传，
 * 因为待处理边界此刻还没有反斜杠（`headEnd === boundary`），已登记标记则已经有
 * （`headEnd === boundary - 1`）。
 */
function fitsWithMarker(
  state: EditorState,
  doc: Text,
  paragraphFrom: number,
  headEnd: number,
  boundary: number,
): boolean {
  if (paragraphFrom < 0 || headEnd <= paragraphFrom || boundary >= doc.length) {
    return false;
  }
  if (doc.sliceString(boundary, boundary + 1) !== PROSE_LINE_BREAK) {
    return false;
  }
  const previousLine = doc.lineAt(boundary);
  if (previousLine.to !== boundary || previousLine.from < paragraphFrom) {
    return false;
  }
  const continuation = doc.lineAt(boundary + 1);
  if (!continuation.text) {
    // 空续行（空行 / 文档末尾）：反斜杠只会是字面字符，没有可续的行。
    return false;
  }
  return fragmentFormsHardBreak(state, doc.sliceString(paragraphFrom, headEnd), continuation.text);
}

/**
 * **段中**写入（把段落就地切成两行）后，反斜杠处是否真的构成硬换行。
 *
 * 段中与段末的差别：插入 `\` + 换行会把光标之后剩下的同段内容整体推到新行的行首，
 * 而那段文字可能恰好是块级起始（`# Heading` / `- item` / `> q` / 围栏 / HTML / 分隔线 /
 * Setext 下划线）。一旦它是新块的起点，段落会在反斜杠处提前结束、反斜杠退化成字面字符 ——
 * 所以这里必须用同一个片段判据验证**切分之后**的形态，不能只看「光标后面还有字」。
 *
 * 续行取**段落剩余的全部源码**（不是只取光标所在行的剩余部分）：光标停在段内某行行尾时，
 * 该行剩余部分是空串，但段落还在下一行继续 —— 只看当前行会把它误判成「没有可续的行」。
 */
export function interiorSplitFormsHardBreak(
  state: EditorState,
  paragraphFrom: number,
  caret: number,
  paragraphTo: number,
): boolean {
  return fragmentFormsHardBreak(
    state,
    state.doc.sliceString(paragraphFrom, caret),
    state.doc.sliceString(caret, paragraphTo),
  );
}

/**
 * **待处理边界**（`newline` 处还只有裸换行）补上反斜杠后，是否真的构成硬换行。
 *
 * 只看 `[paragraphFrom, 续行结尾)` 这一段源码。判据是「解析器在该反斜杠位置产出 `HardBreak`」，
 * 因此续行若变成新的块（标题 / 列表 / 引用 / 围栏 / HTML / 分隔线 / Setext 下划线），
 * 段落会在反斜杠处提前结束、反斜杠退化成字面字符，判据自然为假 —— 不需要第二份块级语法表。
 *
 * 反过来，续行是缩进代码这类**不能打断段落**的惰性续行时判据为真（CommonMark 允许），
 * 这与「续行仍是同一段」的直觉一致。
 */
export function pendingBoundaryBecomesHardBreak(
  state: EditorState,
  doc: Text,
  paragraphFrom: number,
  newline: number,
): boolean {
  return fitsWithMarker(state, doc, paragraphFrom, newline, newline);
}

/** **已登记反斜杠**（`backslash` 处有 `\`、其后紧跟换行）是否仍然构成硬换行。 */
export function trackedMarkerStillFormsHardBreak(
  state: EditorState,
  doc: Text,
  paragraphFrom: number,
  backslash: number,
): boolean {
  if (doc.sliceString(backslash, backslash + 1) !== "\\") {
    return false;
  }
  return fitsWithMarker(state, doc, paragraphFrom, backslash, backslash + 1);
}
