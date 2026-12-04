/**
 * @file tools.ts
 * @description Inkpoint MCP 的**用户可见操作清单**：只有两个。
 *
 * 1. `read_active_selection`：经用户在 Inkpoint 内显式授权后，读取当前非空选区及其
 *    未保存文本 + 稳定文档/版本上下文；
 * 2. `submit_selection_replacement`：为**同一次授权**提交替换文本，进入 Inkpoint 的
 *    diff 评审；用户接受前文档一个字符都不会变。
 *
 * 本模块只定义契约与结果映射（纯函数）；读取选区、弹审批、落地编辑都在
 * `desktop-host.ts`。刻意没有文件系统、整篇文档或目录级工具。
 */

export const READ_SELECTION_TOOL_NAME = "read_active_selection";
export const SUBMIT_REPLACEMENT_TOOL_NAME = "submit_selection_replacement";

/** 单次提议替换的文本上限：与传输层 256 KiB 报文上限同一量级，避免把正文当工具入参搬运。 */
export const MAX_REPLACEMENT_LENGTH = 200_000;

/** 工具结局。除 `authorized` / `accepted` 外都可预期，一律以 `isError` 工具结果返回。 */
export type InkpointToolStatus =
  /** 读取成功：选区文本已授权释放。 */
  | "authorized"
  /** 用户在 Inkpoint 里明确拒绝了本次读取。 */
  | "authorization-declined"
  /** 用户在审批预算内没有回应；授权未建立，文档未被读取。 */
  | "authorization-timeout"
  /** Inkpoint 在用户决定前撤销了审批/评审（换文档、关桥、窗口销毁）：需要重新发起。 */
  | "voided"
  /** 当前选区为空（本功能只作用于明确的非空选区）。 */
  | "no-selection"
  /** 编辑器尚未就绪 / 窗口已销毁。 */
  | "editor-unavailable"
  /** 授权 id 未知、已过期，或与当前文档/版本/选区不再匹配。 */
  | "authorization-invalid"
  /** 提议文本与当前选区原文一致，没有可评审的差异。 */
  | "no-changes"
  /** 提议文本超出上限。 */
  | "replacement-too-large"
  /** 用户在评审里放弃/关闭了提议。 */
  | "rejected"
  /** 用户已在 Inkpoint 接受，替换已作为一个可撤销编辑落地。 */
  | "accepted"
  /** 评审仍在进行中（仅指真正的客户端超时）：文档未改动，用户稍后仍可在 Inkpoint 内接受或放弃。 */
  | "pending-review"
  /** 接受前复核发现文档/版本/原文已变化：不落地，需重新读取。 */
  | "stale"
  /** 组合输入（IME）进行中：为不打断上屏而拒绝落地。 */
  | "composing"
  /** 已有一个读取审批或评审在进行（单客户端桥一次只处理一个）。 */
  | "busy"
  /** 桥内部异常：文档没有被改动，可按提示重试。 */
  | "internal-error";

/** 读取成功时返回给客户端的稳定文档/版本上下文。 */
export interface InkpointSelectionContext {
  /**
   * 稳定文档身份：本次会话内随机分配、与路径无可推导关系；同一篇文档在会话内不变。
   * 只用于判断「还是同一篇吗」，不是安全边界。
   */
  readonly documentId: string;
  /** 展示用文档名（不含目录，避免暴露文件系统布局）。 */
  readonly documentTitle: string;
  readonly isDirty: boolean;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly selection: {
    readonly from: number;
    readonly to: number;
    readonly length: number;
    readonly text: string;
  };
}

export type InkpointToolOutcome =
  | {
      readonly status: "authorized";
      readonly authorizationId: string;
      readonly context: InkpointSelectionContext;
    }
  | { readonly status: Exclude<InkpointToolStatus, "authorized">; readonly message: string };

/** 宿主端口：MCP 工具语义的唯一实现入口（桌面实现见 `desktop-host.ts`）。 */
export interface InkpointMcpHost {
  readAuthorizedSelection(): Promise<InkpointToolOutcome>;
  submitReplacement(input: {
    readonly authorizationId: string;
    readonly replacement: string;
  }): Promise<InkpointToolOutcome>;
}

interface McpToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: Record<string, unknown>;
}

/** 工具清单。描述按 Codex 文档要求写成「什么时候该用、失败意味着什么」。 */
export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = Object.freeze([
  {
    name: READ_SELECTION_TOOL_NAME,
    title: "Read the active Inkpoint selection",
    description: [
      "Return the user's current non-empty selection in the Inkpoint window that is open right now, together with a stable document identity and document/version context.",
      "The user must approve the read inside Inkpoint; approval is scoped to the current window, document and selection, and expires.",
      "Returns status=no-selection when nothing is selected, status=authorization-declined when the user refuses, status=authorization-timeout when nobody answers in time, and status=voided when Inkpoint closed the approval itself (document switched, bridge turned off, window closed). Call it again after any document switch or edit instead of reusing an old authorizationId.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: SUBMIT_REPLACEMENT_TOOL_NAME,
    title: "Propose a replacement for the authorized Inkpoint selection",
    description: [
      "Submit proposed replacement text for the selection that a previous read_active_selection call was authorized for. Pass the authorizationId that call returned.",
      "This is review-only: Inkpoint opens a diff review and nothing is written until the user explicitly accepts it there. On acceptance the replacement becomes a single undoable edit and stays a dirty draft until the user saves the document explicitly; Inkpoint does not autosave.",
      "Returns status=rejected when the user declines, status=pending-review when the review is still open at the deadline (do not resubmit the same proposal), status=voided when Inkpoint closed the review before the user decided (document switched, bridge turned off, window closed), status=stale when the document, revision or original text changed, and status=authorization-invalid when the authorization expired or no longer matches.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        authorizationId: {
          type: "string",
          description: "The authorizationId returned by read_active_selection.",
        },
        replacement: {
          type: "string",
          description: "The full replacement text for the authorized selection range.",
        },
      },
      required: ["authorizationId", "replacement"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
]);

interface McpToolContent {
  readonly type: "text";
  readonly text: string;
}

interface McpToolResult {
  readonly content: readonly McpToolContent[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: true;
}

function describeSelection(context: InkpointSelectionContext): string {
  const dirty = context.isDirty ? "has unsaved changes" : "is saved";
  return [
    `Document: ${context.documentTitle} (${dirty}, generation ${context.documentGeneration}, content revision ${context.contentRevision}).`,
    `Selection: characters ${context.selection.from}-${context.selection.to}.`,
    "Selected text:",
    context.selection.text,
  ].join("\n");
}

/** 结局 → MCP 工具结果。`status` 同时进 `structuredContent` 便于客户端分支判断。 */
export function toMcpToolResult(outcome: InkpointToolOutcome): McpToolResult {
  if (outcome.status === "authorized") {
    return {
      content: [{ type: "text", text: describeSelection(outcome.context) }],
      structuredContent: {
        status: outcome.status,
        authorizationId: outcome.authorizationId,
        documentId: outcome.context.documentId,
        documentTitle: outcome.context.documentTitle,
        isDirty: outcome.context.isDirty,
        documentGeneration: outcome.context.documentGeneration,
        contentRevision: outcome.context.contentRevision,
        selection: outcome.context.selection,
      },
    };
  }
  if (outcome.status === "accepted") {
    return {
      content: [
        {
          type: "text",
          text: "The user accepted the proposal in Inkpoint. The replacement was applied as one undoable edit; saving follows Inkpoint's normal path.",
        },
      ],
      structuredContent: { status: outcome.status },
    };
  }
  if (outcome.status === "pending-review") {
    return {
      content: [
        {
          type: "text",
          text: "The proposal is still under review in Inkpoint; nothing has been written yet. Do not resubmit it — the user can still accept or discard it in the app.",
        },
      ],
      structuredContent: { status: outcome.status },
      isError: true,
    };
  }
  return {
    content: [{ type: "text", text: outcome.message }],
    structuredContent: { status: outcome.status },
    isError: true,
  };
}

/** 参数校验的失败结局（复用工具结局，避免第二套错误词汇）。 */
export function validateSubmitArguments(
  args: Record<string, unknown>,
):
  | { readonly ok: true; readonly authorizationId: string; readonly replacement: string }
  | { readonly ok: false; readonly message: string } {
  const authorizationId = args.authorizationId;
  const replacement = args.replacement;
  if (typeof authorizationId !== "string" || authorizationId.length === 0) {
    return {
      ok: false,
      message: "submit_selection_replacement requires a string authorizationId.",
    };
  }
  if (typeof replacement !== "string") {
    return { ok: false, message: "submit_selection_replacement requires string replacement text." };
  }
  if (replacement.length > MAX_REPLACEMENT_LENGTH) {
    return {
      ok: false,
      message: `Replacement text exceeds the ${MAX_REPLACEMENT_LENGTH} character limit.`,
    };
  }
  return { ok: true, authorizationId, replacement };
}
