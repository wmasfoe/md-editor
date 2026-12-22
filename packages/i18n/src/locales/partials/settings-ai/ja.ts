/**
 * `settings.ai` 域文案（ja）。
 *
 * 四语言 locale 文件已接近体量硬阈值（单文件 >1200 行即 `lint:structure` 失败），
 * 因此 AI 设置这一整域文案拆到独立模块，由 `locales/ja.ts` 以 spread 合回
 * `settings.ai`。键集合、字面量类型与 `TranslationSchema` 推断完全不变，
 * 新增文案请直接改本文件。
 */
export const settingsAiJa = {
  title: "AI 設定",
  desc: "AI サービスと機能を設定します。API キーはローカルの設定ファイルに保存されます。",
  enable: "AI アシスタントを有効にする",
  provider: "プロバイダー",
  protocol: "プロトコル仕様",
  protocolOpenAi: "OpenAI プロトコル (ChatGPT / 互換)",
  protocolAnthropic: "Anthropic プロトコル (Claude)",
  protocolGoogle: "Google プロトコル (Gemini)",
  protocolLocal: "ローカルモデル (オフライン)",
  presets: "クイックプリセット",
  testConnection: "接続テスト",
  testingConnection: "テスト中...",
  customBaseUrlHint: "カスタム Base URL に対応し、DeepSeek、Ollama、リバースプロキシ等に接続可能",
  providerOpenAi: "OpenAI 互換",
  providerDeepSeek: "DeepSeek",
  providerLocal: "ローカルモデル",
  baseUrl: "エンドポイント (Base URL)",
  model: "モデル名 (Model)",
  apiKey: "API キー",
  apiKeyPlaceholder: "sk-...",
  featureEditing: "文法・句読点の校正",
  featureContinuation: "AI 続きの生成",
  featureBackgroundProcessing: "バックグラウンドの AI 提案と文書コンテキスト",
  backgroundProcessingDesc:
    "有効にすると、提案と現在の文書のコンテキストが自動生成されます。リモートサービスを使用する場合、現在の文書の一部または全部が送信されることがあります。無効にしても、手動の校正と続きの生成は使用できます。",
  localModelTitle: "ローカルモデル管理",
  localModelDesc: "インターネット接続や API キーを必要とせず、端末上で直接モデルを実行します。",
  downloadModel: "ローカルモデルをダウンロード",
  deleteModel: "ローカルモデルを削除",
  modelDownloaded: "ダウンロード済み・利用可能",
  modelNotDownloaded: "未ダウンロード",
  modelDownloading: "ダウンロード中: {{progress}}%",
  hardwareSpecs: "ハードウェア仕様に応じて最適なモデルティアを自動検出",
  recommendedBadge: "★おすすめ",
  recommendedTier: "⚡️ おすすめ: {{tier}}",
  comingSoon: "近日公開",
  hasUpdate: "アップデートあり",
  newVersion: "新バージョン: {{version}}",
  enabled: "有効",
  disabled: "無効",
  modelActive: "✓ 現在このモデルが有効です",
  modelReady: "準備完了",
  memoryRequirement: "{{gb}}GB 以上のメモリ",
  privacyNotice:
    "ローカルモデルと推論処理はすべてお使いの PC 上で完結し、文書内容が外部サーバーに送信されることはありません。完全オフライン環境で安心してご利用いただけます。",
  retryDownload: "ダウンロードを再試行",
  updateModel: "モデルを更新",
  updatingModel: "モデルを更新中...",
  cancelUpdate: "更新をキャンセル",
  cancelDownload: "ダウンロードをキャンセル",
  verifying: "検証中...",
  verifyingUpdate: "新バージョンを検証中...",
  checkingUpdates: "確認中...",
  checkUpdates: "更新を確認",
  enginesTitle: "AI エンジン",
  enginesDesc:
    "クラウドまたはローカルエンジンを必要に応じて有効化すると、執筆とオフライン解析が自動で振り分けられます。",
  cloudTitle: "クラウド AI",
  cloudDesc:
    "インラインでの文章補完、文法・表現の修正。各種プロトコルとカスタムエンドポイントに対応。",
  localTitle: "ローカル AI",
  localDesc:
    "オフラインでの文体プロファイル作成と文書の要約抽出。単独で有効化した場合は補完や校正も担います。",
  localFirstInstallHint: "初回の有効化時にローカル推論ランタイムを自動でダウンロードします",
  capabilitiesTitle: "執筆機能",
  hybridModeNotice:
    "ハイブリッド: 補完と文法修正はクラウド、文体プロファイルと文書の要約抽出はローカルが処理します",
  localPrivacyNotice:
    "ローカル推論と文書の要約抽出はすべてオフラインで、この端末内のみで実行されます",
  modelSelectHeader: "モデルを選択",
  modelInUse: "使用中",
  modelSwitch: "切り替え",
  runtimeReadyInline: "ローカルランタイム {{version}} · 準備完了",
  runtimeAutoDownloading: "ローカル推論ランタイムを自動ダウンロード中…",
  runtimeManage: "管理",
  localDataSaved: "ローカルにランタイムまたはモデルデータを保存済み（約 {{size}}）",
  localDataSavedUnknownSize: "ローカルにランタイム、モデル、文体プロファイルのデータを保存済み",
  clearLocalData: "ローカルデータを削除",
  clearLocalDataConfirmTitle: "ローカル AI データを削除しますか？",
  clearLocalDataConfirmDesc:
    "ダウンロード済みのローカル推論ランタイム、モデルファイル、ローカルの文体プロファイル（約 {{size}}）を削除します。再度利用する場合は再ダウンロードが必要です。",
  clearLocalDataConfirmDescUnknown:
    "ダウンロード済みのローカル推論ランタイム、モデルファイル、ローカルの文体プロファイルを削除します。再度利用する場合は再ダウンロードが必要です。",
  clearLocalDataConfirmAction: "削除する",
  clearLocalDataDone: "ローカル AI データを削除しました",
  styleEntryTitle: "執筆スタイル",
  styleSummary: "{{samples}} 件の文書から学習 · {{rules}} 件の設定が有効",
  manageStyle: "設定を管理",
  featureAutoSuggest: "入力停止時の自動提案",
  autoSuggestHybridDesc:
    "入力が止まると自動でクラウドへ校正・補完の提案をリクエストします（ローカルでの文書の要約抽出は自動で有効になります）。",
  autoSuggestCloudDesc:
    "入力が止まると自動でクラウドへ提案と文書コンテキストの要約抽出をリクエストします。",
  autoSuggestLocalDesc:
    "入力が止まるとローカルモデルで自動的に提案します。すべてオフラインで処理されます。",
  destinationChangeTitle: "バックグラウンドのリクエストをクラウドへ送信しますか？",
  destinationChangeDesc:
    "保存後、入力停止時の自動提案や文書の要約抽出は現在設定されているクラウドエンドポイント（{{origin}}）へ送信されます。自動送信を望まない場合は、バックグラウンドの自動提案を一時停止できます。",
  destinationChangeAllow: "許可して保存",
  destinationChangePause: "自動提案を一時停止して保存",
} as const;
