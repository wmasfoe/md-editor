import type { MarkdownNodePolicy } from "@md-editor/plugin-sdk/syntax";

function definePolicy(policy: MarkdownNodePolicy): MarkdownNodePolicy {
  return Object.freeze({
    ...policy,
    markerNodeNames: Object.freeze([...policy.markerNodeNames]),
  });
}

const INLINE_MARKS = Object.freeze({
  StrongEmphasis: definePolicy({
    kind: "bold",
    renderPolicy: "inline-visible-markers",
    editPolicy: "native",
    interactionPolicy: "text",
    priority: 40,
    markerNodeNames: ["EmphasisMark"],
    contentStrategy: "between-markers",
  }),
  Emphasis: definePolicy({
    kind: "italic",
    renderPolicy: "inline-visible-markers",
    editPolicy: "native",
    interactionPolicy: "text",
    priority: 41,
    markerNodeNames: ["EmphasisMark"],
    contentStrategy: "between-markers",
  }),
  Strikethrough: definePolicy({
    kind: "strikethrough",
    renderPolicy: "inline-visible-markers",
    editPolicy: "native",
    interactionPolicy: "text",
    priority: 42,
    markerNodeNames: ["StrikethroughMark"],
    contentStrategy: "between-markers",
  }),
  InlineCode: definePolicy({
    kind: "inline-code",
    renderPolicy: "inline-visible-markers",
    editPolicy: "native",
    interactionPolicy: "text",
    priority: 43,
    markerNodeNames: ["CodeMark"],
    contentStrategy: "between-markers",
  }),
});

const POLICIES: Readonly<Record<string, MarkdownNodePolicy>> = Object.freeze({
  ...INLINE_MARKS,
  Blockquote: definePolicy({
    kind: "quote",
    renderPolicy: "marker-hidden",
    editPolicy: "structured",
    interactionPolicy: "structured-block",
    priority: 30,
    markerNodeNames: ["QuoteMark"],
    contentStrategy: "after-first-marker",
  }),
  Task: definePolicy({
    kind: "task",
    renderPolicy: "marker-hidden",
    editPolicy: "structured",
    interactionPolicy: "toggle",
    priority: 70,
    markerNodeNames: ["TaskMarker"],
    contentStrategy: "none",
  }),
  Link: definePolicy({
    kind: "link",
    renderPolicy: "link-segmented",
    editPolicy: "native",
    interactionPolicy: "reveal-source",
    priority: 60,
    markerNodeNames: ["LinkMark"],
    contentStrategy: "link-label",
  }),
  Image: definePolicy({
    kind: "image",
    renderPolicy: "image-widget",
    editPolicy: "atom-delete",
    interactionPolicy: "reveal-source",
    priority: 90,
    markerNodeNames: ["LinkMark"],
    contentStrategy: "link-label",
  }),
  HorizontalRule: definePolicy({
    kind: "thematic-break",
    renderPolicy: "thematic-break-widget",
    editPolicy: "atom-delete",
    interactionPolicy: "select-atom",
    priority: 80,
    markerNodeNames: [],
    contentStrategy: "none",
  }),
  Autolink: definePolicy({
    // 属主手测驱动（与裸 URL 同一原则）：尖括号 autolink 此前也是「不渲染的受保护原子」
    // ⇒ 黑字 + 原子描边 + 改不了 + 删不掉（实测：方向键整段跳过、整串选中 Backspace 被拒）。
    // 现改为普通可编辑文本：可落光标进入、可就地改、可删除，且不产生装饰。
    kind: "autolink",
    renderPolicy: "raw-fallback",
    editPolicy: "native",
    interactionPolicy: "text",
    priority: 50,
    markerNodeNames: ["LinkMark"],
    contentStrategy: "url",
  }),
  LinkReference: definePolicy({
    kind: "reference-definition",
    renderPolicy: "source-only-atom",
    editPolicy: "source-mode-only",
    interactionPolicy: "source-mode-required",
    priority: 50,
    markerNodeNames: ["LinkMark"],
    contentStrategy: "full",
  }),
  FencedCode: definePolicy({
    kind: "deferred-code",
    renderPolicy: "deferred-raw",
    editPolicy: "native",
    interactionPolicy: "none",
    priority: 0,
    markerNodeNames: [],
    contentStrategy: "full",
  }),
  CodeBlock: definePolicy({
    kind: "deferred-code",
    renderPolicy: "deferred-raw",
    editPolicy: "native",
    interactionPolicy: "none",
    priority: 0,
    markerNodeNames: [],
    contentStrategy: "full",
  }),
  Table: definePolicy({
    kind: "table",
    renderPolicy: "table-widget",
    editPolicy: "structured",
    interactionPolicy: "structured-block",
    priority: 25,
    markerNodeNames: ["TableDelimiter"],
    contentStrategy: "full",
  }),
  HTMLBlock: definePolicy({
    kind: "html",
    renderPolicy: "html-widget",
    editPolicy: "native",
    interactionPolicy: "reveal-source",
    priority: 20,
    markerNodeNames: [],
    contentStrategy: "full",
  }),
  // 注释是作者笔记，不是可渲染 HTML。走 html-widget 时清洗结果为空，
  // 会显示成「不安全 HTML」占位卡片。保留源码，只加弱化行样式。
  CommentBlock: definePolicy({
    kind: "deferred-html",
    renderPolicy: "deferred-raw",
    editPolicy: "native",
    interactionPolicy: "none",
    priority: 20,
    markerNodeNames: [],
    contentStrategy: "full",
  }),
  HTMLTag: definePolicy({
    kind: "deferred-html",
    renderPolicy: "deferred-raw",
    editPolicy: "native",
    interactionPolicy: "none",
    priority: 0,
    markerNodeNames: [],
    contentStrategy: "full",
  }),
  Footnote: definePolicy({
    kind: "footnote",
    renderPolicy: "source-only-atom",
    editPolicy: "source-mode-only",
    interactionPolicy: "source-mode-required",
    priority: 50,
    markerNodeNames: ["FootnoteMark"],
    contentStrategy: "full",
  }),
  FootnoteDefinition: definePolicy({
    kind: "footnote",
    renderPolicy: "source-only-atom",
    editPolicy: "source-mode-only",
    interactionPolicy: "source-mode-required",
    priority: 50,
    markerNodeNames: ["FootnoteMark"],
    contentStrategy: "full",
  }),
});

const TRANSPARENT_OR_SEGMENT_NODES = new Set([
  "Document",
  "Paragraph",
  "BulletList",
  "OrderedList",
  "EmphasisMark",
  "StrikethroughMark",
  "CodeMark",
  "HeaderMark",
  "QuoteMark",
  "ListMark",
  "TaskMarker",
  "LinkMark",
  "FootnoteMark",
  "LinkLabel",
  "URL",
  "LinkTitle",
  "CodeInfo",
  "CodeText",
  "TableHeader",
  "TableRow",
  "TableCell",
  "TableDelimiter",
]);

const RAW_FALLBACK_POLICY = definePolicy({
  kind: "raw-fallback",
  renderPolicy: "raw-fallback",
  editPolicy: "native",
  interactionPolicy: "none",
  priority: -1,
  markerNodeNames: [],
  contentStrategy: "full",
});

const REFERENCE_LINK_POLICY = definePolicy({
  // 同上（属主手测：引用式链接 `[点我][ref]` 与尖括号形态症状完全相同）。
  kind: "reference-link",
  renderPolicy: "raw-fallback",
  editPolicy: "native",
  interactionPolicy: "text",
  priority: 50,
  markerNodeNames: ["LinkMark"],
  contentStrategy: "link-label",
});

const REFERENCE_IMAGE_POLICY = definePolicy({
  kind: "reference-image",
  renderPolicy: "source-only-atom",
  editPolicy: "source-mode-only",
  interactionPolicy: "source-mode-required",
  priority: 50,
  markerNodeNames: ["LinkMark"],
  contentStrategy: "link-label",
});

const BARE_AUTOLINK_POLICY = definePolicy({
  // 裸 URL（无尖括号）在 markdown 里**就是普通文本** —— 属主手测缺陷：此前按
  // 「不渲染的原子 + 仅源码模式可编辑」处理，导致光标离开再回来**改不了**（保护层静默拒绝）、
  // **删不掉**（不在 DeletableAtom 白名单），且光标进入时出现原子描边。
  // 现改回文本语义：可落光标、可就地输入、可删除，且不产生任何装饰。
  // 注意：`<https://…>` 形态走上面的 `Autolink` 策略（渲染为链接、点击即可编辑），保持不动。
  kind: "autolink",
  renderPolicy: "raw-fallback",
  editPolicy: "native",
  interactionPolicy: "text",
  priority: 50,
  markerNodeNames: [],
  contentStrategy: "full",
});

function headingPolicy(nodeName: string): MarkdownNodePolicy | null {
  if (/^ATXHeading[1-6]$/u.test(nodeName)) {
    return definePolicy({
      kind: "heading-atx",
      renderPolicy: "heading-active-marker",
      editPolicy: "native",
      interactionPolicy: "active-line",
      priority: 20,
      markerNodeNames: ["HeaderMark"],
      contentStrategy: "between-markers",
    });
  }
  if (/^SetextHeading[12]$/u.test(nodeName)) {
    return definePolicy({
      kind: "heading-setext",
      renderPolicy: "source-only-atom",
      editPolicy: "source-mode-only",
      interactionPolicy: "source-mode-required",
      priority: 50,
      markerNodeNames: ["HeaderMark"],
      contentStrategy: "before-last-marker",
    });
  }
  return null;
}

function listItemPolicy(parentName: string | null): MarkdownNodePolicy {
  return definePolicy({
    kind: parentName === "OrderedList" ? "list-item-ordered" : "list-item-unordered",
    renderPolicy: "marker-hidden",
    editPolicy: "structured",
    interactionPolicy: "structured-block",
    priority: 35,
    markerNodeNames: ["ListMark"],
    contentStrategy: "after-first-marker",
  });
}

/**
 * 判断 Link 或 Image 节点是否为内联式（[text](url)、![alt](url)、[text]()、![]()、![alt]( "title") 等）。
 * 内联式链接/图片包含圆括号，在 Lezer 语法树中表现为含有 URL、LinkTitle 或 3 个及以上 LinkMark（包含 [、]、(、)）。
 */
function isInlineLinkOrImage(childNodeNames: readonly string[]): boolean {
  if (childNodeNames.includes("URL") || childNodeNames.includes("LinkTitle")) {
    return true;
  }
  const linkMarkCount = childNodeNames.filter((name) => name === "LinkMark").length;
  return linkMarkCount >= 3;
}

/** 独立成块的换行 HTML（如单独一行 `<br>`）：由换行投影接管，不进 HTML 挂件/源码态。 */
export const LINE_BREAK_HTML_BLOCK_POLICY = definePolicy({
  kind: "deferred-html",
  renderPolicy: "deferred-raw",
  editPolicy: "native",
  interactionPolicy: "none",
  priority: 20,
  markerNodeNames: [],
  contentStrategy: "full",
});

/** 节点策略判定所需的文档级上下文（超出纯语法形状的部分）。 */
export interface MarkdownNodePolicyContext {
  /**
   * 简写引用式链接 `[label]` 的归一化标签在文档引用定义索引中命中了有效定义。
   * 由范围索引层查表后传入；纯形态判断（`[label]` 单对括号）本身不足以判定引用。
   */
  readonly shortcutReferenceDefined?: boolean;
}

export function getMarkdownNodePolicy(
  nodeName: string,
  parentName: string | null = null,
  childNodeNames: readonly string[] = [],
  pluginRegistry?: { getNodePolicy(name: string): MarkdownNodePolicy | null },
  context?: MarkdownNodePolicyContext,
): MarkdownNodePolicy | null {
  const pluginPolicy = pluginRegistry?.getNodePolicy(nodeName);
  if (pluginPolicy) {
    return pluginPolicy;
  }
  if (
    nodeName === "URL" &&
    parentName !== "Autolink" &&
    parentName !== "Link" &&
    parentName !== "Image" &&
    parentName !== "LinkReference"
  ) {
    return BARE_AUTOLINK_POLICY;
  }
  if (TRANSPARENT_OR_SEGMENT_NODES.has(nodeName)) {
    return nodeName === "ListItem" ? listItemPolicy(parentName) : null;
  }
  if (nodeName === "ListItem") {
    return listItemPolicy(parentName);
  }
  if (nodeName === "Link") {
    if (childNodeNames.includes("LinkLabel")) {
      return REFERENCE_LINK_POLICY;
    }
    if (isInlineLinkOrImage(childNodeNames)) {
      return POLICIES["Link"];
    }
    // 简写引用式链接 `[label]`：只有文档内命中有效定义时才识别为引用；
    // 未定义的 `[1]` / `[hello]` 保持普通文本（无记录、不拦截编辑）。
    if (
      context?.shortcutReferenceDefined &&
      childNodeNames.filter((name) => name === "LinkMark").length === 2
    ) {
      return REFERENCE_LINK_POLICY;
    }
    return null;
  }
  if (nodeName === "Image") {
    if (childNodeNames.includes("LinkLabel")) {
      return REFERENCE_IMAGE_POLICY;
    }
    if (isInlineLinkOrImage(childNodeNames)) {
      return POLICIES["Image"];
    }
    // 单括号如 ![alt]，在输入完圆括号前作为普通文本不干预
    return null;
  }
  return POLICIES[nodeName] ?? headingPolicy(nodeName) ?? RAW_FALLBACK_POLICY;
}

export function isExplicitDeferredNode(nodeName: string): boolean {
  return ["FencedCode", "CodeBlock", "Table", "HTMLTag"].includes(nodeName);
}
