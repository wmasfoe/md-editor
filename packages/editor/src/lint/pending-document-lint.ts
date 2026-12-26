import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

interface LintView {
  readonly state: EditorState;
  readonly editorView?: EditorView;
}

// 宿主从适配器发起检查，面板和快捷键直接操作 EditorView。两条路径必须共享请求身份。
const pending = new WeakMap<LintView, { includesMarkdown: boolean }>();

export function cancelDocumentLint(view: LintView, scope: "all" | "markdown"): void {
  const key = view.editorView ?? view;
  if (scope === "all" || pending.get(key)?.includesMarkdown) pending.delete(key);
}

export function beginDocumentLint(view: LintView, includesMarkdown: boolean) {
  const key = view.editorView ?? view;
  const request = { includesMarkdown };
  const doc = view.state.doc;
  pending.set(key, request);

  return {
    assertCurrent() {
      // 选区事务也会创建新 state，但不会替换文档文本对象。
      if (pending.get(key) !== request || view.state.doc !== doc) {
        throw new DOMException("Document lint cancelled", "AbortError");
      }
    },
    finish() {
      // 旧请求的 finally 不能清掉后发请求。
      if (pending.get(key) === request) pending.delete(key);
    },
  };
}
