/**
 * @file domain/types.ts
 * @module @md-editor/ai
 * @description
 * AI 领域层核心数据结构定义（纯领域模型，零平台/网络依赖）。
 *
 * 覆盖多协议云端提供商（OpenAI / Anthropic / Google + 自定义 Base URL）、
 * 桌面端本地 GGUF 小模型（Qwen 3 Lite / Gemma 4 Standard）、
 * 编辑器光标上下文快照以及结构化续写/纠错建议数据。
 */

/** 支持的标准云端推理协议类型 */
export type AiProtocolId = "openai" | "anthropic" | "google";

/** 兼容导出的 AI 提供商类型：三大云端协议 + 桌面端离线本地模型（仅用于旧调用签名） */
export type AiProviderType = AiProtocolId | "local";

/**
 * App Harness 调度的逻辑任务标识。
 *
 * - `editing` / `continuation` 是四态路由与能力矩阵的规范任务名；
 * - `gec` / `completion` 是本地推理桥接与 LoRA 运行时仍在使用的历史别名，
 *   路由与能力查询会自动将它们折叠为对应的规范任务；
 * - `unified-edit` / `distill` / `style-analysis` 在两端保持一致。
 */
export type AiTaskKind =
  "gec" | "completion" | "editing" | "continuation" | "distill" | "style-analysis" | "unified-edit";

/** 本地模型下载与校验生命周期状态 */
export type AiLocalModelStatus =
  "not-downloaded" | "downloading" | "verifying" | "available" | "failed";

/** 本地模型硬件档位 */
export type LocalModelTier = "lite" | "standard" | "pro";

/** 编辑器视图模式 */
export type AiEditorMode = "source" | "wysiwyg";

/** 单个云端协议端点的连接凭据与模型配置 */
export interface AiProtocolEndpointSettings {
  /** 自定义或官方 API 根地址（例如 https://api.openai.com/v1 或 https://api.deepseek.com） */
  readonly baseUrl: string;
  /** 目标模型 ID（例如 gpt-4.1-mini、deepseek-chat、claude-sonnet-4-5、gemini-2.5-flash） */
  readonly model: string;
  /** API 访问密钥（连接本地 Ollama / LM Studio 等回环地址时允许为空） */
  readonly apiKey: string;
}

/** 按协议隔离保存的端点配置表（切换协议时不丢失已填 Key 与 URL） */
export type AiEndpointsRecord = Readonly<Record<AiProtocolId, AiProtocolEndpointSettings>>;

/** 快速填充预设项（支持一键切换 DeepSeek / Ollama / OpenAI / Claude / Gemini） */
export interface AiUrlPreset {
  readonly id: "openai" | "deepseek" | "ollama" | "anthropic" | "google";
  readonly label: string;
  readonly protocol: AiProtocolId;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKeyPlaceholder: string;
  readonly requiresApiKey: boolean;
}

/** 本地模型内置目录描述元数据 */
export interface AiLocalModelDescriptor {
  readonly id: string;
  readonly tier: LocalModelTier;
  readonly displayName: string;
  readonly parameterSize: string;
  readonly downloadSizeBytes: number;
  readonly recommendedMemoryGb: number;
  readonly description: string;
  readonly isAvailable: boolean;
  /** 该基座模型支持的 Harness 任务能力矩阵；缺省时由能力解析器回退判定 */
  readonly capabilities?: readonly AiTaskKind[];
}

/** AI 写作子能力开关 */
export interface AiFeatureSettings {
  /** 允许自动生成建议和提炼文档上下文；默认关闭 */
  readonly backgroundProcessing: boolean;
  /** 行内幽灵续写与主动续写 */
  readonly continuation: boolean;
  /** 局部语法、错别字与标点修复 (GEC) */
  readonly editing: boolean;
}

/** 本地模型运行时配置与进度状态 */
export interface AiLocalModelSettings {
  readonly enabled: boolean;
  readonly modelId: string;
  readonly version: string | null;
  readonly latestVersion?: string | null;
  readonly hasUpdate?: boolean;
  readonly status: AiLocalModelStatus;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly error: string | null;
}

/** 云端使用写作偏好的授权，绑定到具体的 provider 与服务地址 origin */
export interface AiStyleCloudConsent {
  readonly provider: string;
  readonly origin: string;
  readonly grantedAt: string;
}

/** 用户风格学习设置；学习只在本地 Standard 模型上进行 */
export interface AiStyleLearningSettings {
  /** 风格学习总开关，默认关闭 */
  readonly enabled: boolean;
  /** 目录移动后按内容自动找回画像，默认关闭 */
  readonly autoRelink: boolean;
  /** 云端请求附带写作偏好的授权；null 表示未授权 */
  readonly cloudConsent: AiStyleCloudConsent | null;
}

/** 三端统一的 AI 偏好设置领域对象（双开关模型：cloudEnabled + localModel.enabled） */
export interface AiSettings {
  /** 只读派生值：cloudEnabled || localModel.enabled（平台不支持本地时由归一化阶段保证异步） */
  readonly enabled: boolean;
  /** 云端 AI 独立总开关 */
  readonly cloudEnabled: boolean;
  /** 归一化后的云端协议（本地/旧协议标识在迁移时折叠为 openai） */
  readonly provider: AiProtocolId;
  /** 配置结构版本号，用于一次性兼容迁移与幂等校验 */
  readonly settingsVersion?: number;
  readonly features: AiFeatureSettings;
  readonly endpoints: AiEndpointsRecord;
  readonly localModel: AiLocalModelSettings;
  readonly styleLearning: AiStyleLearningSettings;
  /** 兼容历史 openAiCompatible 字段（与 endpoints.openai 双向同步，保障原生存储平滑升级） */
  readonly openAiCompatible?: AiProtocolEndpointSettings;
}

/** 连通性测试结果 */
export interface AiConnectionTestResult {
  readonly ok: boolean;
  readonly message: string;
  readonly latencyMs?: number;
}

/** 选区范围快照 */
export interface AiTextSelectionSnapshot {
  readonly from: number;
  readonly to: number;
}

/** 光标位置快照 */
export interface AiCursorSnapshot {
  readonly position: number;
  readonly selection?: AiTextSelectionSnapshot;
}

/** 文档基础元信息快照 */
export interface AiDocumentSnapshot {
  readonly filePath?: string | null;
  readonly language?: string;
  readonly title?: string;
}

/** 确定性 AST 提取与后台 Distill 融合后的宏观文档上下文 */
export interface AiDocumentContext {
  readonly title?: string;
  readonly outline?: readonly string[];
  readonly topic?: string;
  readonly domain?: string;
  readonly tags?: readonly string[];
  readonly isDistilled?: boolean;
}

/** Markdown 章节智能分块片段 */
export interface MarkdownSectionChunk {
  readonly heading?: string;
  readonly level: number;
  readonly content: string;
  readonly charCount: number;
}

/** 编辑器发起 AI 任务时的完整上下文快照 */
export interface AiContextSnapshot {
  readonly before: string;
  readonly after: string;
  readonly selectedText: string;
  readonly mode: AiEditorMode;
  readonly cursor?: AiCursorSnapshot;
  readonly document?: AiDocumentSnapshot;
  readonly documentContext?: AiDocumentContext;
}

/** RFC-002 / RFC-004 紧凑四元组 Diff 格式：[startCodePoint, endCodePoint, original, replacement] */
export type CompactTupleDiff = readonly [
  start: number,
  end: number,
  original: string,
  replacement: string,
];

/** 经过三重防御与文本锚点校验后的精确 UTF-16 Diff 条目 */
export interface ValidatedDiffItem {
  readonly start: number;
  readonly end: number;
  readonly utf16From: number;
  readonly utf16To: number;
  readonly original: string;
  readonly replacement: string;
  readonly wasAdjusted?: boolean;
  /** 修改种类：`fix` 为模型纠错，`style` 为按写作偏好给出的风格统一建议；缺省视为 `fix` */
  readonly kind?: "fix" | "style";
}

/** 结构化单处或多处语法修改建议 */
export interface AiWritingEditSuggestion {
  readonly hasEdit?: boolean;
  readonly original: string;
  readonly replacement: string;
  readonly reason?: string;
  readonly start?: number;
  readonly end?: number;
  readonly utf16From?: number;
  readonly utf16To?: number;
  readonly diffs?: readonly ValidatedDiffItem[];
}

/** 交付给编辑器渲染层的最终纯领域建议结果 */
export interface AiWritingSuggestion {
  readonly hasContinuation?: boolean;
  readonly continuation?: string;
  readonly hasEdit?: boolean;
  readonly edit?: AiWritingEditSuggestion | null;
}

/** 类 Cursor Tab 统一单次决策动作类型 */
export type UnifiedEditAction = "none" | "edit" | "continuation";

/**
 * 统一编辑建议项（支持紧凑 Diff 替换与 Ghost Text 续写）。
 *
 * 坐标契约约定：
 * fromOffset 与 toOffset 必须严格以传入的微观滑动窗口（Micro-Window 切片）
 * 起始字符为 0 索引的 UTF-16 code units 相对偏移量。
 */
export interface UnifiedEditItem {
  readonly action: "edit" | "continuation";
  /** 严格以传入的微观滑动窗口切片起始为 0 索引的 UTF-16 偏移 */
  readonly fromOffset: number;
  /** 严格以传入的微观滑动窗口切片起始为 0 索引的 UTF-16 偏移 */
  readonly toOffset: number;
  /** 替换或续写的建议文本 */
  readonly text: string;
  /** 待替换的原文字符串（供四重防御强比对使用；continuation 时可为空） */
  readonly originalText?: string;
  /** 建议理由或简短说明 */
  readonly reason?: string;
}

/** 统一单次前向推理决策输出 */
export interface UnifiedEditDecision {
  readonly action: UnifiedEditAction;
  readonly items: readonly UnifiedEditItem[];
  readonly rawModelOutput?: string;
  /** 本次微观切片前缀长度（用于客户端绝对坐标对齐） */
  readonly slicePrefixLength?: number;
}
