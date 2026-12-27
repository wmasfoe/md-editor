import { EditorView } from "@codemirror/view";
import { runtime } from "../runtime/editor-runtime";

export interface SearchViewport {
  readonly anchor: number;
  readonly head: number;
  readonly top: number;
  readonly firstVisible: number;
  readonly offset: number | null;
  readonly width: number;
  readonly line: number;
  readonly visibleLine: number;
  readonly mode: string;
}

export function currentSearchEditorView(): EditorView | null {
  const editor = document.querySelector<HTMLElement>("[data-desktop-editor-root] .cm-editor");
  return editor ? EditorView.findFromDOM(editor) : null;
}

/** Capture numeric viewport state only; never retain the editor view or selected text. */
export function captureSearchViewport(): SearchViewport | null {
  const view = currentSearchEditorView();
  if (!view || view.composing || view.state.selection.ranges.length !== 1) return null;
  const { anchor, head } = view.state.selection.main;
  const scrollRect = view.scrollDOM.getBoundingClientRect();
  const contentLeft = view.contentDOM.getBoundingClientRect().left;
  const firstVisible =
    view.posAtCoords({
      x: Math.max(scrollRect.left + 4, contentLeft + 4),
      y: scrollRect.top + 4,
    }) ?? view.viewport.from;
  const rect = view.coordsAtPos(firstVisible);
  return {
    anchor,
    head,
    firstVisible,
    top: view.scrollDOM.scrollTop,
    offset: rect ? rect.top - scrollRect.top : null,
    width: view.scrollDOM.clientWidth,
    line: view.state.doc.lineAt(head).number,
    visibleLine: view.state.doc.lineAt(firstVisible).number,
    mode: runtime.document.getSnapshot().mode,
  };
}

/** Stop delayed correction as soon as the reader interacts with the viewport. */
export function restoreSearchViewport(
  saved: SearchViewport,
  isCurrent: () => boolean,
  onReady: (anchor: number, head: number) => boolean,
  onFallback: (line: number) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (success: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timeout);
      window.removeEventListener("wheel", cancel, true);
      window.removeEventListener("touchstart", cancel, true);
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("compositionstart", cancel, true);
      resolve(success);
    };
    const cancel = () => finish(false);
    const timeout = window.setTimeout(cancel, 2000);
    window.addEventListener("wheel", cancel, { capture: true, passive: true });
    window.addEventListener("touchstart", cancel, { capture: true, passive: true });
    window.addEventListener("pointerdown", cancel, { capture: true, passive: true });
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("compositionstart", cancel, true);
    let remaining = 30;
    const tick = () => {
      if (done) return;
      if (!isCurrent()) {
        finish(false);
        return;
      }
      const view = currentSearchEditorView();
      if (!view || !view.dom.isConnected || view.scrollDOM.clientHeight === 0) {
        if (--remaining > 0) requestAnimationFrame(tick);
        else finish(false);
        return;
      }
      if (!onReady(saved.anchor, saved.head)) {
        finish(false);
        return;
      }
      view.requestMeasure({
        read: () => {
          if (done || !isCurrent()) return null;
          if (
            view.scrollDOM.clientWidth === saved.width &&
            runtime.document.getSnapshot().mode === saved.mode
          )
            return saved.top;
          if (saved.offset === null) return null;
          const coords = view.coordsAtPos(Math.min(saved.firstVisible, view.state.doc.length));
          return coords
            ? view.scrollDOM.scrollTop +
                coords.top -
                view.scrollDOM.getBoundingClientRect().top -
                saved.offset
            : null;
        },
        write: (top) => {
          if (done || !isCurrent()) {
            finish(false);
            return;
          }
          if (top === null) onFallback(saved.visibleLine);
          else view.scrollDOM.scrollTop = top;
          finish(true);
        },
      });
    };
    requestAnimationFrame(tick);
  });
}
