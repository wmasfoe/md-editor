import type { TranslationSchema } from "../../zh";

export const linksRepairJa: TranslationSchema["linksRepair"] = {
  lockedResult: "ロック中の {{documents}} 件の文書にある {{edits}} 件のリンクをスキップしました。",
  alreadyCompliant: "{{count}} 件のリンクはすでに正しいリンク先を指しています。",
  retryLocked: "再試行するリンク修復を表示",
  retryTitle: "再試行するリンク修復",
  removalEntry: "再試行リストから削除…",
  removalTitle: "再試行リストから削除",
  removalDescription:
    "通知だけを削除します。本文、ディスク上のファイル、取り消し履歴は維持されます。",
  removeSelected: "{{count}} 件を削除",
  removedCount: "再試行リストから {{count}} 件を削除しました。",
  removalChanged: "一部の項目が変更されました。選択し直してください。",
  closeRetry: "閉じる",
  repairSelected: "選択したリンクを修復",
  retryStatus: {
    compliant: "すでにリンク先を参照",
    edited: "変更済み",
    unverified: "リンク先または参照を確認できません",
    locked: "元の文書はロック中",
    temporary: "一時的に確認できません",
  },
  undoRecent: "直前のリンク修復を取り消す",
  undoFailed: "{{documents}} 件の文書でリンク修復を取り消せませんでした。再試行してください。",
  title: "更新が必要なリンク",
  description:
    "リンク先のファイルが移動または名前変更されました。書き換えるアドレスを選んでまとめて適用します。いつでも元に戻せますし、ファイルの位置は戻りません。",
  toast: "{{documents}} 個のドキュメントで {{edits}} 件のリンクを修復できます",
  action: "リンクを確認して修復",
  empty: "安全に修正できるリンクはありません",
  groupCount: "{{total}} 件",
  line: "{{line}} 行目",
  selectedCount: "{{total}} 件中 {{selected}} 件を選択",
  apply: "適用",
  cancel: "キャンセル",
  applied: "{{fixed}} 件のリンクを修正しました",
  undo: "元に戻す",
  result:
    "{{fixed}} 件を修正しました。{{dropped}} 件は無効または手動で変更済み、{{stale}} 件は開いている文書が変更されたため未適用です",
  undoDirtyDraft:
    "{{documents}} 件の文書に未保存の変更があります。保存するか閉じてから再試行してください。",
  undoRemaining: "残りは {{batches}} バッチです。直近のバッチは {{documents}} 件です。",
  undoConflict: "{{conflicts}} 件の文書は変更されているため元に戻していません",
  unrecoveredDiskChanges:
    "{{documents}} 件の文書に未復元のディスク変更が残っている可能性があります。前回の選択は凍結されたため、再確認してください。",
  reconfirmUnrecovered:
    "一部の文書に未復元のディスク変更が残っている可能性があるため、前回の選択を再利用できません。文書を確認して再確認してください。",
  unrecoveredFrozen: "未復元のディスク変更が残っている可能性があります。前回の選択は凍結されました",
  indexUnavailable: "参照インデックスの更新に失敗したため、リンク修復を 1 件計算できませんでした",
  indexTooSlow: "参照インデックスの更新が遅すぎるため、リンク修復をまだ計算できていません",
  retry: "再試行",
};
