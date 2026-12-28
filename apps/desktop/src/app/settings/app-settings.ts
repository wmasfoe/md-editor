/**
 * @fileoverview 桌面端应用设置与偏好配置入口 (App Settings Facade)
 *
 * 本文件作为向下兼容的门面层（Facade），重新导出拆分后的各个高内聚子域：
 * - `shortcuts/`: 键盘快捷键定义、跨平台修饰键规范化与事件捕获
 * - `theme/`: 明暗主题偏好、自定义 CSS 与多窗口实时预览协调器
 * - `updates/`: 应用内更新的状态类型、默认偏好与规范化
 * - `editor/`: 编辑器排版字号、正文/等宽代码字体族栈与语法插件开关
 * - `mcp/`: 本地 MCP 桥 opt-in 开关
 * - `dictation/`: macOS 语音输入（听写）opt-in 开关与语言
 * - `persistence/`: 全局配置存储持久化 (Tauri IPC / LocalStorage) 与跨窗口通知
 */

export type { LanguageSetting } from "@md-editor/i18n";
export {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GOOGLE_BASE_URL,
  normalizeAiSettings,
} from "@md-editor/ai";

export * from "./shortcuts/index.ts";
export * from "./theme/index.ts";
export * from "./updates/index.ts";
export * from "./editor/index.ts";
export * from "./error-reporting/index.ts";
export * from "./mcp/index.ts";
export * from "./dictation/index.ts";
export * from "./command-palette/index.ts";
export * from "./persistence/index.ts";
