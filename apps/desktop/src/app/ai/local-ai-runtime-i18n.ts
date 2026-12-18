/**
 * @file local-ai-runtime-i18n.ts
 * @description
 * 本地推理运行时专用的四语言文案，随按需加载的运行时组件/错误处理 chunk 一起进入页面，
 * 不占用首屏启动包。模块加载时把文案深度合并进当前 i18n 实例的 `settings.ai.localRuntime`。
 */
import { ensureI18nInitialized } from "@md-editor/i18n";

export const LOCAL_AI_RUNTIME_MESSAGES = {
  en: {
    title: "Local inference runtime",
    desc: "The llama.cpp runtime (llama-server and shared libraries) needed by local models. It is no longer bundled with the app.",
    platformLabel: "Platform",
    downloadSizeLabel: "Download size",
    installedSizeLabel: "Disk usage",
    loading: "Reading runtime status...",
    statusNotInstalled: "Not installed",
    statusDownloading: "Downloading",
    statusInstalled: "Installed",
    statusUpdateAvailable: "Update available",
    statusIncompatible: "Incompatible",
    statusError: "Error",
    notInstalledHint: "Install the runtime before running local models.",
    splitNotice:
      "The runtime is now a separate component. After installing it, your existing models keep working without downloading them again.",
    downloadAction: "Download runtime",
    updateAction: "Update runtime",
    deleteAction: "Delete runtime",
    retryAction: "Retry",
    checkUpdate: "Check for updates",
    checkingUpdate: "Checking...",
    cancelDownload: "Cancel download",
    downloadingProgress: "Downloading runtime {{progress}}%",
    downloadingUnknown: "Downloading runtime...",
    confirmTitle: "Download the local inference runtime?",
    confirmUpdateTitle: "Update the local inference runtime?",
    confirmBody:
      "The official runtime component ({{version}}{{size}}) will be downloaded from download.jiaqi.im and verified. Nothing is downloaded until you confirm.",
    confirmAction: "Confirm download",
    confirmUpdateAction: "Confirm update",
    confirmDeleteTitle: "Delete the local inference runtime?",
    confirmDeleteBody:
      "This removes the installed runtime {{version}} ({{size}}). Local model files are kept, and the runtime can be downloaded again later.",
    confirmDeleteAction: "Confirm delete",
    installedVersion: "Version {{version}}",
    upgradePath: "Installed {{installed}} → latest {{latest}}",
    errorMissing:
      "The local inference runtime is not installed. Open the local inference runtime card in AI settings to install it.",
    errorIncompatible:
      "The local inference runtime is incompatible with this app or platform. Update or reinstall the runtime.",
    errorCorrupt: "The local inference runtime files are corrupted. Reinstall the runtime.",
    errorFallback: "The local inference runtime operation failed. Try again.",
    openSettingsAction: "Open AI settings",
    scrollToRuntimeAction: "View runtime",
    deletedToast: "Local inference runtime deleted and disk space reclaimed.",
  },
  zh: {
    title: "本地推理运行时",
    desc: "本地模型所需的 llama.cpp 推理组件（llama-server 与运行库），不再随应用打包。",
    platformLabel: "运行平台",
    downloadSizeLabel: "下载大小",
    installedSizeLabel: "占用空间",
    loading: "正在读取运行时状态...",
    statusNotInstalled: "未安装",
    statusDownloading: "下载中",
    statusInstalled: "已安装",
    statusUpdateAvailable: "需更新",
    statusIncompatible: "不兼容",
    statusError: "错误",
    notInstalledHint: "安装后才能运行本地模型。",
    splitNotice: "运行时已拆分为独立组件，安装后可继续使用已有模型，无需重新下载模型。",
    downloadAction: "下载运行时",
    updateAction: "更新运行时",
    deleteAction: "删除运行时",
    retryAction: "重试",
    checkUpdate: "检查更新",
    checkingUpdate: "检查中...",
    cancelDownload: "取消下载",
    downloadingProgress: "正在下载运行时 {{progress}}%",
    downloadingUnknown: "正在下载运行时...",
    confirmTitle: "下载本地推理运行时？",
    confirmUpdateTitle: "更新本地推理运行时？",
    confirmBody:
      "将从 download.jiaqi.im 下载并验证官方运行时组件（{{version}}{{size}}）。只有确认后才会开始下载。",
    confirmAction: "确认下载",
    confirmUpdateAction: "确认更新",
    confirmDeleteTitle: "删除本地推理运行时？",
    confirmDeleteBody:
      "将删除已安装的运行时 {{version}}（占用 {{size}}），本地模型文件不会被删除。之后可重新下载安装运行时。",
    confirmDeleteAction: "确认删除",
    installedVersion: "版本 {{version}}",
    upgradePath: "已安装 {{installed}} → 最新 {{latest}}",
    errorMissing: "本地推理运行时尚未安装，请前往 AI 设置的本地推理运行时卡片安装。",
    errorIncompatible: "本地推理运行时与当前应用或平台不兼容，请更新或重新安装运行时。",
    errorCorrupt: "本地推理运行时文件损坏，请重新安装运行时。",
    errorFallback: "本地推理运行时操作失败，请重试。",
    openSettingsAction: "打开 AI 设置",
    scrollToRuntimeAction: "查看运行时",
    deletedToast: "本地推理运行时已删除，已释放磁盘空间。",
  },
  "zh-Hant": {
    title: "本機推論執行階段",
    desc: "本機模型所需的 llama.cpp 執行元件（llama-server 與共享函式庫），不再隨應用程式打包。",
    platformLabel: "執行平台",
    downloadSizeLabel: "下載大小",
    installedSizeLabel: "佔用空間",
    loading: "正在讀取執行階段狀態...",
    statusNotInstalled: "未安裝",
    statusDownloading: "下載中",
    statusInstalled: "已安裝",
    statusUpdateAvailable: "需更新",
    statusIncompatible: "不相容",
    statusError: "錯誤",
    notInstalledHint: "安裝後才能執行本機模型。",
    splitNotice: "執行階段已拆分為獨立元件，安裝後可繼續使用既有模型，無需重新下載模型。",
    downloadAction: "下載執行階段",
    updateAction: "更新執行階段",
    deleteAction: "刪除執行階段",
    retryAction: "重試",
    checkUpdate: "檢查更新",
    checkingUpdate: "檢查中...",
    cancelDownload: "取消下載",
    downloadingProgress: "正在下載執行階段 {{progress}}%",
    downloadingUnknown: "正在下載執行階段...",
    confirmTitle: "下載本機推論執行階段？",
    confirmUpdateTitle: "更新本機推論執行階段？",
    confirmBody:
      "將從 download.jiaqi.im 下載並驗證官方執行階段元件（{{version}}{{size}}）。只有確認後才會開始下載。",
    confirmAction: "確認下載",
    confirmUpdateAction: "確認更新",
    confirmDeleteTitle: "刪除本機推論執行階段？",
    confirmDeleteBody:
      "將刪除已安裝的執行階段 {{version}}（佔用 {{size}}），本機模型檔案不會被刪除。之後可重新下載安裝執行階段。",
    confirmDeleteAction: "確認刪除",
    installedVersion: "版本 {{version}}",
    upgradePath: "已安裝 {{installed}} → 最新 {{latest}}",
    errorMissing: "本機推論執行階段尚未安裝，請前往 AI 設定中的本機推論執行階段卡片安裝。",
    errorIncompatible: "本機推論執行階段與目前應用程式或平台不相容，請更新或重新安裝。",
    errorCorrupt: "本機推論執行階段檔案損壞，請重新安裝。",
    errorFallback: "本機推論執行階段操作失敗，請重試。",
    openSettingsAction: "開啟 AI 設定",
    scrollToRuntimeAction: "查看執行階段",
    deletedToast: "本機推論執行階段已刪除，已釋放磁碟空間。",
  },
  ja: {
    title: "ローカル推論ランタイム",
    desc: "ローカルモデルが必要とする llama.cpp 実行コンポーネント（llama-server と共有ライブラリ）。アプリには同梱されなくなりました。",
    platformLabel: "プラットフォーム",
    downloadSizeLabel: "ダウンロードサイズ",
    installedSizeLabel: "使用容量",
    loading: "ランタイムの状態を読み込み中...",
    statusNotInstalled: "未インストール",
    statusDownloading: "ダウンロード中",
    statusInstalled: "インストール済み",
    statusUpdateAvailable: "更新あり",
    statusIncompatible: "非対応",
    statusError: "エラー",
    notInstalledHint: "ローカルモデルを実行するにはランタイムをインストールしてください。",
    splitNotice:
      "ランタイムは独立したコンポーネントになりました。インストール後も既存のモデルは再ダウンロード不要でそのまま使えます。",
    downloadAction: "ランタイムをダウンロード",
    updateAction: "ランタイムを更新",
    deleteAction: "ランタイムを削除",
    retryAction: "再試行",
    checkUpdate: "更新を確認",
    checkingUpdate: "確認中...",
    cancelDownload: "ダウンロードをキャンセル",
    downloadingProgress: "ランタイムをダウンロード中 {{progress}}%",
    downloadingUnknown: "ランタイムをダウンロード中...",
    confirmTitle: "ローカル推論ランタイムをダウンロードしますか？",
    confirmUpdateTitle: "ローカル推論ランタイムを更新しますか？",
    confirmBody:
      "download.jiaqi.im から公式ランタイムコンポーネント（{{version}}{{size}}）をダウンロードして検証します。確認するまでダウンロードは開始されません。",
    confirmAction: "ダウンロードを確認",
    confirmUpdateAction: "更新を確認",
    confirmDeleteTitle: "ローカル推論ランタイムを削除しますか？",
    confirmDeleteBody:
      "インストール済みのランタイム {{version}}（使用容量 {{size}}）を削除します。ローカルモデルのファイルは削除されません。後から再インストールできます。",
    confirmDeleteAction: "削除を確認",
    installedVersion: "バージョン {{version}}",
    upgradePath: "インストール済み {{installed}} → 最新 {{latest}}",
    errorMissing:
      "ローカル推論ランタイムがインストールされていません。AI 設定のローカル推論ランタイムカードからインストールしてください。",
    errorIncompatible:
      "ローカル推論ランタイムが現在のアプリまたはプラットフォームと互換性がありません。更新または再インストールしてください。",
    errorCorrupt: "ローカル推論ランタイムのファイルが破損しています。再インストールしてください。",
    errorFallback: "ローカル推論ランタイムの操作に失敗しました。もう一度お試しください。",
    openSettingsAction: "AI 設定を開く",
    scrollToRuntimeAction: "ランタイムを表示",
    deletedToast: "ローカル推論ランタイムを削除し、ディスク容量を解放しました。",
  },
} as const;

const registeredInstances = new WeakSet<object>();

/** 把运行时专用文案注册到当前 i18n 实例（幂等；允许重复调用以覆盖宿主实例切换）。 */
export function registerLocalAiRuntimeTranslations(): void {
  const instance = ensureI18nInitialized();
  if (registeredInstances.has(instance)) {
    return;
  }
  for (const [locale, messages] of Object.entries(LOCAL_AI_RUNTIME_MESSAGES)) {
    instance.addResourceBundle(
      locale,
      "translation",
      { settings: { ai: { localRuntime: messages } } },
      true,
      true,
    );
  }
  registeredInstances.add(instance);
}

registerLocalAiRuntimeTranslations();
