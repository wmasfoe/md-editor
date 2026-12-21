/**
 * @file link-projection.ts
 * @description 链接、图像及分割线（ThematicBreak）的视觉投影与原子选区构建器。
 * 包含链接分段隐藏、图像挂件（ImageWidget）渲染、以及水平分割线（ThematicBreakWidget）装饰。
 */

import type { EditorState, Range } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import { getWysiwygDiagnostics } from "../../diagnostics.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { buildLinkLabelDecoration, linkDestinationFromRecord } from "../view/link-interaction.ts";
import { buildWholeLineBlockReplacement } from "../blocks/block-replacement.ts";
import { resolveImagePreview } from "../view/image-resolver.ts";
import { ImageWidget } from "../widgets/image-widget.ts";
import { ThematicBreakWidget } from "../widgets/thematic-break-widget.ts";

/**
 * 为链接、图像及水平分割线构建视觉投影装饰集（Layout Decorations）。
 *
 * @param record - 范围索引记录
 * @param active - 当前光标是否落入该记录范围（是否激活源码显示）
 * @param selected - 是否处于原子选中态
 * @param state - 编辑器状态对象
 */
export function buildLinkMediaLayoutDecorations(
  record: MarkdownRangeRecord,
  active: boolean,
  selected: boolean,
  state: EditorState,
): readonly Range<Decoration>[] {
  if (record.parserCoverage !== "complete") {
    return [];
  }
  if (record.kind === "link" && record.renderPolicy === "link-segmented") {
    return active ? [] : buildHiddenLinkFragments(record, "hidden", state.doc);
  }
  // 裸 URL / 尖括号 autolink：文本本身即是 URL ⇒ **不隐藏任何片段**（保持可编辑），
  // 但挂上 `<a href>` 与 `.cm-md-link` 标记，从而复用既有链接交互（单击 reveal、Cmd/Ctrl+单击打开）。
  if (record.kind === "autolink") {
    // 传 state：引用式链接需要按标签到定义里解析 URL
    const url = linkDestinationFromRecord(record, state.doc, state);
    const decoration = url === null ? null : buildLinkLabelDecoration(record, url);
    return decoration ? [decoration] : [];
  }
  // 引用式链接（`[点我][ref]`）：只显示标签，`[ref]` 与括号按链接语义隐藏；
  // href 由**定义**解析得到（未解析到定义时不产出标签装饰 ⇒ 无样式无 href，fail-closed）。
  if (record.kind === "reference-link") {
    if (active) {
      return [];
    }
    // 缺少有效定义时 fail-closed：保持原文（连方括号一起可见可编辑），
    // 不隐藏标记、不挂链接 class/href，避免变成可点的伪链接。
    const url = linkDestinationFromRecord(record, state.doc, state);
    if (url === null) {
      return [];
    }
    return buildHiddenLinkFragments(record, "hidden", state.doc, state);
  }
  if (record.kind === "image" && record.renderPolicy === "image-widget") {
    return [buildImageDecoration(record, state, active, selected)];
  }
  if (record.kind === "thematic-break" && record.renderPolicy === "thematic-break-widget") {
    // 光标仍停留在分割线源行时保持普通源码，允许继续敲 `----` / Enter / Backspace；
    // 光标离开该行（或整条分割线处于原子选中态）后立即恢复 `<hr>` widget。
    if (isThematicBreakSourceShown(record, state, selected)) {
      return [];
    }
    // 整行块级替换统一契约（不对称 Inclusivity）：起点覆盖避免上方幽灵空行，
    // 终点不覆盖避免吞并紧随换行。契约与机理见 block-replacement.ts。
    return buildWholeLineBlockReplacement({
      record,
      state,
      widget: new ThematicBreakWidget({
        recordId: record.id,
        selected,
        diagnostics: getWysiwygDiagnostics(state),
      }),
      role: "thematic-break-widget",
    });
  }
  return [];
}

export function buildLinkMediaAtomicRanges(
  record: MarkdownRangeRecord,
  active: boolean,
  selected: boolean,
  state: EditorState,
): readonly Range<Decoration>[] {
  if (record.parserCoverage !== "complete") {
    return [];
  }
  if (record.kind === "link" && record.renderPolicy === "link-segmented") {
    return active ? [] : buildHiddenLinkFragments(record, "atomic");
  }
  if (record.kind === "image" && record.renderPolicy === "image-widget" && !active) {
    return [atomicRange(record.id, "image-atomic", record.fullRange)];
  }
  if (record.kind === "thematic-break" && record.renderPolicy === "thematic-break-widget") {
    return isThematicBreakSourceShown(record, state, selected)
      ? []
      : [atomicRange(record.id, "thematic-break-atomic", record.fullRange)];
  }
  return [];
}

/**
 * 分割线源码展示门控：光标折叠停留在分割线所在行，且未整块原子选中时，
 * 不投影 widget、不建 atomic range，让用户把它当作普通 Markdown 源码继续编辑。
 *
 * 导出给 `virtual-trailing-line.ts` 复用：贴文末的分割线处于源码展示态时并未形成
 * 整行 widget 替换，不能再挂虚拟文末空行，否则优先级更高的虚拟行键位会吞掉
 * Enter / Backspace 并把输入物化到块下方。
 */
export function isThematicBreakSourceShown(
  record: MarkdownRangeRecord,
  state: EditorState,
  selected: boolean,
): boolean {
  if (selected) {
    return false;
  }
  return state.selection.ranges.some(
    (range) =>
      range.empty && range.head >= record.lineRange.from && range.head <= record.lineRange.to,
  );
}

function buildHiddenLinkFragments(
  record: MarkdownRangeRecord,
  type: "hidden" | "atomic",
  doc?: { sliceString(from: number, to: number): string },
  /** 引用式链接需要它按标签查定义解析 URL */
  state?: EditorState,
): readonly Range<Decoration>[] {
  const content = record.contentRange;
  if (!content) {
    return [];
  }
  const fragments = [
    fragmentDecoration(record.id, `link-prefix-${type}`, type, {
      from: record.fullRange.from,
      to: content.from,
    }),
    fragmentDecoration(record.id, `link-suffix-${type}`, type, {
      from: content.to,
      to: record.fullRange.to,
    }),
  ].filter((range) => range.from < range.to);
  if (type === "hidden" && doc) {
    const url = linkDestinationFromRecord(record, doc, state);
    const label = buildLinkLabelDecoration(record, url);
    if (label) {
      fragments.push(label);
    }
  }
  return fragments;
}

function fragmentDecoration(
  recordId: string,
  role: string,
  type: "hidden" | "atomic",
  range: SourceRange,
): Range<Decoration> {
  const decoration =
    type === "hidden"
      ? Decoration.replace({ inclusive: false, wysiwygRecordId: recordId, wysiwygRole: role })
      : Decoration.mark({ wysiwygRecordId: recordId, wysiwygRole: role });
  return decoration.range(range.from, range.to);
}

function buildImageDecoration(
  record: MarkdownRangeRecord,
  state: EditorState,
  active: boolean,
  selected: boolean,
): Range<Decoration> {
  const input = imageResolveInput(record, state);
  let previewSource: string | null = null;
  try {
    previewSource = resolveImagePreview(state, input).trim() || null;
    if (!previewSource) {
      getWysiwygDiagnostics(state)?.recordSafeFallback("IMAGE_PREVIEW_RESOLVE_EMPTY");
    }
  } catch {
    getWysiwygDiagnostics(state)?.recordSafeFallback("IMAGE_PREVIEW_RESOLVE_FAILED");
  }
  const widget = new ImageWidget({
    recordId: record.id,
    markdownSource: input.source,
    previewSource,
    alt: input.alt,
    title: input.title,
    active,
    selected,
    diagnostics: getWysiwygDiagnostics(state),
  });
  if (active) {
    return Decoration.widget({
      widget,
      block: true,
      side: 1,
      wysiwygRecordId: record.id,
      wysiwygRole: "image-active-preview",
    }).range(state.doc.lineAt(record.fullRange.to).to);
  }
  return Decoration.replace({
    widget,
    inclusive: false,
    wysiwygRecordId: record.id,
    wysiwygRole: "image-widget",
  }).range(record.fullRange.from, record.fullRange.to);
}

function imageResolveInput(
  record: MarkdownRangeRecord,
  state: EditorState,
): { readonly source: string; readonly alt: string; readonly title: string | null } {
  const destination = record.segments.find((segment) => segment.role === "destination");
  const title = record.segments.find((segment) => segment.role === "title");
  return {
    source: destination
      ? stripAngleDestination(state.sliceDoc(destination.from, destination.to))
      : "",
    alt: record.contentRange
      ? state.sliceDoc(record.contentRange.from, record.contentRange.to)
      : "",
    title: title ? stripTitleDelimiter(state.sliceDoc(title.from, title.to)) : null,
  };
}

function stripAngleDestination(source: string): string {
  return source.startsWith("<") && source.endsWith(">") ? source.slice(1, -1) : source;
}

function stripTitleDelimiter(title: string): string {
  const first = title[0];
  const last = title.at(-1);
  return (first === '"' && last === '"') ||
    (first === "'" && last === "'") ||
    (first === "(" && last === ")")
    ? title.slice(1, -1)
    : title;
}

function atomicRange(recordId: string, role: string, range: SourceRange): Range<Decoration> {
  return Decoration.mark({ wysiwygRecordId: recordId, wysiwygRole: role }).range(
    range.from,
    range.to,
  );
}
