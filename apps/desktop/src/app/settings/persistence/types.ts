/**
 * @fileoverview 应用程序全局设置模型定义
 */

import type { AiSettings } from "@md-editor/ai";
import type { LanguageSetting } from "@md-editor/i18n";
import type { AppDictationSettings } from "../dictation/types.ts";
import type { ErrorReportingSettings } from "../error-reporting/types.ts";
import type { EditorDisplaySettings, PluginSettings } from "../editor/types.ts";
import type { McpBridgeSettings } from "../mcp/types.ts";
import type { ShortcutSetting } from "../shortcuts/types.ts";
import type { AppThemeSettings } from "../theme/types.ts";
import type { AppUpdateSettings } from "../updates/types.ts";

/**
 * 客户端全局应用设置完整对象
 */
export interface AppSettings {
  /** 快捷键自定义绑定列表 */
  readonly shortcuts: readonly ShortcutSetting[];
  /** 图片资产相对保存目录 */
  readonly assetsDirectory: string;
  /** 编辑器显示偏好 */
  readonly editor: EditorDisplaySettings;
  /** 主题外观偏好 */
  readonly theme: AppThemeSettings;
  /** AI 助写与端侧小模型偏好 */
  readonly ai: AiSettings;
  /** 在线自动更新偏好 */
  readonly update: AppUpdateSettings;
  /** 语法扩展插件开关偏好 */
  readonly plugins: PluginSettings;
  /** 界面本土化语言 */
  readonly language: LanguageSetting;
  /** 匿名错误上报偏好 */
  readonly errorReporting: ErrorReportingSettings;
  /** 本地 MCP 桥（外部客户端连接）opt-in 开关 */
  readonly mcpBridge: McpBridgeSettings;
  /** macOS 语音输入（听写）opt-in 开关与语言 */
  readonly dictation: AppDictationSettings;
  /** AI 操作提示音（独立于 AI 配置与听写触感，默认关闭） */
  readonly operationSoundEnabled: boolean;
  /** macOS 原生桌面开启 AI 时的触感反馈（独立可关闭，默认关闭） */
  readonly activationHapticEnabled: boolean;
}
