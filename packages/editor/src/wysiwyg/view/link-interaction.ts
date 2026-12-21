import { Facet, Prec, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import {
  normalizeReferenceDestination,
  referenceUseLabel,
} from "../../markdown/reference-definitions.ts";
import { of as referenceOf } from "../../markdown/reference-definition-sync.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";

/**
 * 链接点击交互(对齐竞品 WYSIWYG 编辑器的链接行为,自研实现):
 *
 * - 非 active 链接渲染为真 `<a href>`(label 挂 a 标签 + href + cm-md-link class);
 * - 普通点击:光标移入 label → 链接转为显示源码(reveal);
 * - Cmd/Ctrl+点击 或 Mod-Enter:把 URL 交给宿主回调打开(文档内锚点/内部 markdown 文件/资产/外部链接由宿主决策);
 * - modifier 按下时编辑器根挂 data-link-modifier,主题据此显示 pointer 光标;
 * - blur 清理 modifier 状态。
 *
 * 打开动作不在渲染层执行(渲染层不知道内部文件 vs 外部 URL),只回调宿主。
 * URL 必须先过协议白名单(javascript:/data:/vbscript: 等一律拒绝,fail-closed)。
 */

/** 宿主注入的链接打开回调;未注入时点击仅 reveal 源码、不打开 */
export const openLinkTargetFacet = Facet.define<
  ((url: string) => void) | null,
  ((url: string) => void) | null
>({
  combine: (values) => values.at(-1) ?? null,
});

/** 是否含 ASCII/C1 控制字符（浏览器会裁掉或改写协议边界）。 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/** 链接可安全打开的 URL 判定:http/https/mailto 协议或相对路径(内部文件链接) */
export function isSafeLinkTarget(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) {
    return false;
  }
  // URL 中的控制字符会被浏览器忽略/改写协议边界（如 `java\nscript:`），一律拒绝。
  if (hasControlCharacter(trimmed)) {
    return false;
  }
  // 显式协议:只放行常见安全协议
  const protocolMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (protocolMatch) {
    const protocol = protocolMatch[1].toLowerCase();
    return protocol === "http" || protocol === "https" || protocol === "mailto";
  }
  // 无协议前缀 = 相对路径(内部 markdown/资产链接)或锚点,放行
  return !trimmed.startsWith("//");
}

/**
 * 引用式链接（`[查看][r]`、`[r][]`、`[r]`）按**归一化标签**到文档级引用定义索引里取 URL。
 * 语义依据：引用式链接自身不含 URL，URL 写在别处的定义里（CommonMark §4.7/§4.8）：
 * - 完整引用 `[text][label]` 用 `LinkLabel`；
 * - 折叠 `[text][]` 的标签为空时回退到链接文字；
 * - 简写 `[label]` 没有 `LinkLabel`，也使用链接文字；
 * - 文档内重名定义取首个（索引由范围索引层按位置顺序首个优先构建）。
 */
export function referenceDefinitionUrl(
  state: EditorState,
  record: MarkdownRangeRecord,
): string | null {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  const wanted = referenceUseLabel(record, state.doc);
  if (!wanted) {
    return null;
  }
  return referenceOf(index).definitions.get(wanted)?.destination ?? null;
}

/** 协议/URI scheme（`http:`、`https:`、`mailto:`、`xmpp:`、`foo:` 等）。 */
const AUTOLINK_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;

/**
 * 自动链接目的地按语法语义解析（GFM §6.9 扩展自动链接 / CommonMark §6.3 URI 自动链接）：
 * - GFM 裸 `www.…`：规范要求自动补上 `http://`；
 * - 裸邮箱与尖括号邮箱 `<z@example.com>`：补 `mailto:`；
 * - 已有 scheme 的协议/URI 自动链接（`http(s)://`、`mailto:`、`xmpp:`、`<foo:bar>`）：
 *   源码本身就是目的地，原样返回；自动链接内的 `&amp;` 是地址字面量，不做字符引用解码。
 */
function resolveAutolinkDestination(raw: string): string {
  if (raw.toLowerCase().startsWith("www.")) {
    return `http://${raw}`;
  }
  if (AUTOLINK_SCHEME_PATTERN.test(raw)) {
    return raw;
  }
  if (raw.includes("@")) {
    return `mailto:${raw}`;
  }
  return raw;
}

/**
 * 按语法解析链接记录的目标地址（href 与打开动作的唯一来源）：
 * - 引用式链接：按归一化标签查文档级定义（定义目的地已单遍解码）；
 * - 显式 Markdown 链接 `[标签](目的地)`：目的地按 CommonMark 字符串单遍反转义/解码字符引用；
 * - 自动链接：按 GFM/CommonMark 自动链接语法补 scheme，不解码地址内字符引用。
 *
 * 返回值未经安全协议校验；调用方必须再走 `isSafeLinkTarget`（fail-closed）。
 */
export function linkDestinationFromRecord(
  record: MarkdownRangeRecord,
  doc: { sliceString(from: number, to: number): string },
  /** 可选：引用式链接需要按标签查定义，故需要 state */
  state?: EditorState,
): string | null {
  // 引用式链接（`[点我][ref]`）：URL 在定义里，必须先解析（否则会误把 `[ref]` 当 URL）
  if (record.kind === "reference-link") {
    return state ? referenceDefinitionUrl(state, record) : null;
  }
  const destination = record.segments.find((segment) => segment.role === "destination");
  // 裸 URL / 尖括号 autolink 可能没有 destination segment（其自身就是 URL）⇒ 回退到记录文本。
  const raw = destination
    ? doc.sliceString(destination.from, destination.to).trim()
    : doc.sliceString(record.fullRange.from, record.fullRange.to).trim();
  if (record.kind === "autolink") {
    // 角括号包裹的 URL(如 <https://example.com>)去掉尖括号
    const withoutAngles = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
    return resolveAutolinkDestination(withoutAngles);
  }
  if (record.kind === "link") {
    // 显式链接没有 destination segment 时（如 `[label]()`）目标为空串；
    // 不能把整段 `[label]()` 当作 URL。
    return destination ? normalizeReferenceDestination(raw) : "";
  }
  // 其他记录（兜底）：保留既有去尖括号行为。
  return raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
}

/**
 * 非 active 链接的 label 装饰:挂 `<a href>`(URL 安全时)+ 链接 class。
 * active(显示源码)时返回空,由调用方保持既有 reveal 行为。
 */
export function buildLinkLabelDecoration(
  record: MarkdownRangeRecord,
  url: string | null,
): Range<Decoration> | null {
  const content = record.contentRange;
  if (!content || content.from === content.to) {
    return null;
  }
  const safeUrl = url !== null && isSafeLinkTarget(url) ? url : null;
  return Decoration.mark({
    class: "cm-md-link-label cm-md-link" + (safeUrl ? " cm-md-link--openable" : ""),
    ...(safeUrl
      ? {
          tagName: "a",
          attributes: { href: safeUrl, draggable: "false" },
        }
      : {}),
    inclusive: true,
    wysiwygRecordId: record.id,
    wysiwygRole: "link-label",
  }).range(content.from, content.to);
}

/**
 * 「链接类」记录：`link`（`[标签](URL)`）、`autolink`（裸 URL 与 `<URL>`）、`reference-link`。
 *
 * 属主需求：**裸 `http://…` 与 `[]()` 都要**支持 Cmd/Ctrl+左击用默认浏览器打开；
 * 且这些文本同时必须**可编辑**（`editPolicy: "native"`，见 node-policy）。三者的记录结构不同，
 * 但"链接交互"（落光标 reveal / Cmd+点击打开 / Mod-Enter 打开）应共用同一套机制。
 */
function isLinkLikeRecord(record: MarkdownRangeRecord): boolean {
  return record.kind === "link" || record.kind === "autolink" || record.kind === "reference-link";
}

/** 指定位置命中的链接记录（选区头与指针点击共用）。 */
function linkRecordAtPosition(state: EditorState, position: number): MarkdownRangeRecord | null {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  for (const record of index.records) {
    if (
      isLinkLikeRecord(record) &&
      position >= record.fullRange.from &&
      position <= record.fullRange.to
    ) {
      return record;
    }
  }
  return null;
}

/**
 * 解析记录目标、复用既有安全协议白名单校验后交给宿主打开回调。
 * Mod-Enter 与现有点击命令共用；未命中、目标不安全或未注入回调时返回 false。
 */
function openLinkRecord(view: EditorView, record: MarkdownRangeRecord): boolean {
  const url = linkDestinationFromRecord(record, view.state.doc, view.state);
  const open = view.state.facet(openLinkTargetFacet);
  if (!url || !isSafeLinkTarget(url) || !open) {
    return false;
  }
  open(url);
  return true;
}

/**
 * 打开光标处的链接(Mod-Enter);未命中或 URL 不安全返回 false。
 */
export function openLinkAtCursor(view: EditorView): boolean {
  const record = linkRecordAtPosition(view.state, view.state.selection.main.head);
  return record ? openLinkRecord(view, record) : false;
}

/** reveal:把光标移入链接 label,触发既有 activeSyntaxIds 的源码显示 */
function revealLinkSourceAt(view: EditorView, position: number): boolean {
  const index = view.state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const record = index.records.find(
    (candidate) =>
      isLinkLikeRecord(candidate) &&
      position >= candidate.fullRange.from &&
      position <= candidate.fullRange.to,
  );
  const content = record?.contentRange;
  if (!record || !content) {
    return false;
  }
  // 光标放到 label 起点右侧(进入 reveal 状态,显示源码)
  view.focus();
  view.dispatch({
    selection: { anchor: Math.min(content.from + 1, content.to) },
    scrollIntoView: true,
  });
  return true;
}

function linkPositionFromEvent(event: MouseEvent, view: EditorView): number | null {
  const target = event.target;
  if (!(target instanceof Element)) {
    return null;
  }
  const link = target.closest(".cm-md-link");
  if (!link || !view.contentDOM.contains(link)) {
    return null;
  }
  try {
    return view.posAtDOM(link, 0);
  } catch {
    return null;
  }
}

function syncLinkModifierCursor(
  view: EditorView,
  event: Pick<KeyboardEvent | MouseEvent, "ctrlKey" | "metaKey">,
): void {
  if (event.metaKey || event.ctrlKey) {
    view.dom.dataset.linkModifier = "true";
  } else {
    delete view.dom.dataset.linkModifier;
  }
}

/** 链接点击/指针交互扩展(挂在渲染层,打开回调由 facet 注入) */
export const linkInteractionExtension: Extension[] = [
  // Mod-Enter 打开链接需最高优先级:markdown 结构命令组(Prec.highest)注册了
  // 无修饰 "Enter",在部分平台上会把 Ctrl+Enter 一并匹配吞掉,导致打开命令不触发。
  Prec.highest(
    keymap.of([
      {
        key: "Mod-Enter",
        run: (view) => openLinkAtCursor(view),
      },
    ]),
  ),
  EditorView.baseTheme({
    // 普通悬停:默认光标(点击 = reveal 源码);modifier 按下:pointer(可打开)
    ".cm-md-link": { cursor: "default" },
    ".cm-content[data-link-modifier] .cm-md-link": { cursor: "pointer" },
  }),
  EditorView.domEventHandlers({
    blur(_event, view) {
      delete view.dom.dataset.linkModifier;
      return false;
    },
    click(event, view) {
      // 打开动作在 mousedown 完成(Codemirror 移光标前);click 只拦截防止后续默认行为
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".cm-md-link")) {
        return false;
      }
      if (!view.contentDOM.contains(target)) {
        return false;
      }
      event.preventDefault();
      return true;
    },
    keydown(event, view) {
      syncLinkModifierCursor(view, event);
      return false;
    },
    keyup(event, view) {
      syncLinkModifierCursor(view, event);
      return false;
    },
    mousedown(event, view) {
      if (event.button !== 0) {
        return false;
      }
      const position = linkPositionFromEvent(event, view);
      if (position === null) {
        return false;
      }
      if (event.metaKey || event.ctrlKey) {
        // modifier 点击:与 Mod-Enter 共用同一套按语法解析 + 安全校验后的目标，
        // 不再信任 DOM href（渲染只是同一目标的展示）。
        const record = linkRecordAtPosition(view.state, position);
        if (!record || !openLinkRecord(view, record)) {
          return false;
        }
        event.preventDefault();
        return true;
      }
      // Shift+点击:完全交给 CM 处理(添加选区);光标移动本身会触发 reveal。
      if (event.shiftKey) {
        return false;
      }
      // 普通点击:reveal 源码(光标进 label)。
      if (!revealLinkSourceAt(view, position)) {
        return false;
      }
      event.preventDefault();
      return true;
    },
    mousemove(event, view) {
      syncLinkModifierCursor(view, event);
      return false;
    },
  }),
];
