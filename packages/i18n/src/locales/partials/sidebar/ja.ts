/**
 * `sidebar` 域文案（ja）。
 *
 * 四语言 locale 文件受体量硬阈值约束（单文件 >1200 行即 `lint:structure` 失败），
 * 因此侧栏与工作区搜索这一整域文案拆到独立模块，由 `locales/ja.ts` 以 spread 合回
 * `sidebar`。键集合、字面量类型与 `TranslationSchema` 推断完全不变，
 * 新增文案请直接改本文件。
 */
export const sidebarJa = {
  files: "ファイル",
  outline: "アウトライン",
  fileTreeAria: "ファイルツリー",
  outlineAria: "目次アウトライン",
  closeSidebar: "サイドバーを閉じる",
  showSidebar: "サイドバーを表示",
  withShortcut: "{{label}}（{{shortcut}}）",
  collapsedAnnouncement: "サイドバーを閉じました。ウィンドウ左端から開けます。",
  switchToOutline: "アウトラインに切り替え",
  switchToFiles: "ファイル一覧に切り替え",
  searchFiles: "ファイルを検索",
  closeFileSearch: "ファイル検索を閉じる",
  searchFilesPlaceholder: "ファイルを検索...",
  searchFilesAria: "開いているフォルダー内のファイルを検索",
  workspaceSearch: "ワークスペースを検索",
  workspaceMatchCase: "大文字と小文字を区別",
  workspaceFileNames: "ファイル名",
  workspaceContents: "本文",
  workspaceCounts: "{{files}} ファイル · {{matches}} 件",
  workspaceShowMore: "残り {{count}} 件を表示",
  workspaceSearching: "検索中…",
  workspaceNoResults: "結果はありません",
  workspaceQueryTooLong: "検索語が長すぎます",
  workspaceFailed: "検索に失敗しました",
  workspaceMatchLabel: "{{name}}、{{line}} 行、{{snippet}}",
  workspaceReadFailures: "{{count}} ファイルの読み込みに失敗しました",
  workspaceSkipped: "{{count}} ファイルをスキップ",
  workspaceLimit: "結果の上限に達しました",
  workspaceUntitled: "無題の文書",
  workspaceReturnLine: "{{name}} の {{line}} 行目に戻る",
  workspaceReturnFile: "{{name}} に戻る",
  workspaceOriginUnavailable: "元の文書に戻れません",
  workspaceRevealInTree: "ファイルツリーに表示",
  workspaceRenameBusy: "ファイル操作中です。もう一度お試しください",
  workspaceTargetStale: "検索結果が無効です。選び直してください",
  workspaceTargetTooLarge:
    "ファイルが検索の読み取り上限を超えています。ファイルツリーから開いてください",
  workspaceNoFolder: "フォルダーが開かれていません",
  workspaceOpenFolder: "フォルダーを開く…",
  workspaceFindDocument: "現在の文書を検索",
  matchCount: "一致件数",
  resizeSidebarAria: "サイドバーの幅を調整",
  editorAria: "Markdown エディタ",
  newFile: "新規ファイル",
  newFolder: "新規フォルダ",
  refresh: "再スキャンして更新",
  openFolder: "ローカルフォルダを開く",
  openFile: "単一ファイルを開く",
  newDraft: "新規下書きを作成",
  noFolderOpened: "ローカルフォルダが開かれていません",
  noFolderOpenedDesc:
    "ブラウザのネイティブファイルシステムを通じてローカルの Markdown ドキュメントを直接管理します。クラウドアップロード不要で完全安全です。",
  newFileNamePlaceholder: "新しいファイル名 (.md)",
  newFolderNamePlaceholder: "新しいフォルダ名",
} as const;
