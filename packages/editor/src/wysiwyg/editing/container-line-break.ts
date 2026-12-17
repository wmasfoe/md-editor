/**
 * @file container-line-break.ts
 * @description WYSIWYG 引用 / 列表 / 任务项容器内的 Shift+Enter 硬换行：段末裸换行 + 待处理边界，
 * 续行首字落入时以解析器校验后补反斜杠；独立状态 / 过滤 / 历史反演不复用正文硬换行字段。
 */
import { invertedEffects } from "@codemirror/commands";
import { ensureSyntaxTree, language, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField, setEditorModeEffect } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";
const LINE_BREAK = "\n";
type ContainerKind = "quote" | "list-item" | "task";
function containerKind(node: SyntaxNode): ContainerKind | null {
  if (node.name === "Blockquote") return "quote";
  if (node.name === "ListItem") return "list-item";
  if (node.name === "Task") return "task";
  return null;
}
function directChild(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) return child;
  }
  return null;
}
function hasAncestorName(node: SyntaxNode, name: string): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current.name === name) return true;
  }
  return false;
}
/** Markdown 列宽：制表符按 4 列停靠展开。 */
function columnsAt(lineText: string, offset: number): number {
  let columns = 0;
  const limit = Math.max(0, Math.min(offset, lineText.length));
  for (let index = 0; index < limit; index += 1) {
    columns += lineText[index] === "\t" ? 4 - (columns % 4) : 1;
  }
  return columns;
}
/** 解析用语法树：读已推进的快照，没有时退回 `syntaxTree`（与正文硬换行同口径）。 */
function analysisTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
}
interface ContainerOwner {
  readonly owner: SyntaxNode;
  /** 由外到内的容器节点（含 Task 自身）。 */
  readonly containers: readonly SyntaxNode[];
  readonly signature: string;
  /** 最内层容器起始行的行首偏移：校验片段解析上下文起点。 */
  readonly anchor: number;
  readonly contentStart: number;
}
function buildOwnerChain(
  owner: SyntaxNode,
): Omit<ContainerOwner, "anchor" | "contentStart"> | null {
  const innerToOuter: SyntaxNode[] = owner.name === "Task" ? [owner] : [];
  let reachedDocument = false;
  for (let ancestor = owner.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.name === "Document") {
      reachedDocument = true;
      break;
    }
    if (containerKind(ancestor)) {
      innerToOuter.push(ancestor);
      continue;
    }
    if (
      ancestor.name === "Paragraph" ||
      ancestor.name === "BulletList" ||
      ancestor.name === "OrderedList"
    ) {
      continue;
    }
    return null;
  }
  if (!reachedDocument || innerToOuter.length === 0) return null;
  const containers = innerToOuter.toReversed();
  const signatures = containers.map((node) => containerKind(node)!);
  if (!signatures.some((kind) => kind === "quote" || kind === "list-item")) return null;
  return { owner, containers, signature: signatures.join("/") };
}
function horizontalSpaceEnd(state: EditorState, from: number, lineTo: number): number {
  let end = from;
  while (end < lineTo) {
    const char = state.sliceDoc(end, end + 1);
    if (char !== " " && char !== "\t") break;
    end += 1;
  }
  return end;
}
function resolveContainerOwner(state: EditorState, caret: number): ContainerOwner | null {
  const tree = analysisTree(state);
  const line = state.doc.lineAt(Math.max(0, Math.min(caret, state.doc.length)));
  const candidates: SyntaxNode[] = [];
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (
        (node.name === "Paragraph" || node.name === "Task") &&
        node.from <= caret &&
        caret <= node.to
      ) {
        candidates.push(node.node);
      }
    },
  });
  candidates.sort((left, right) => left.to - left.from - (right.to - right.from));
  for (const owner of candidates) {
    const chain = buildOwnerChain(owner);
    if (!chain) continue;
    let contentStart = owner.from;
    if (owner.name === "Task") {
      const taskMarker = directChild(owner, "TaskMarker");
      if (!taskMarker) continue;
      const markerLine = state.doc.lineAt(taskMarker.to);
      contentStart = horizontalSpaceEnd(state, taskMarker.to, markerLine.to);
      if (caret < contentStart || caret > owner.to) continue;
      if (state.sliceDoc(contentStart, owner.to).trim().length === 0) continue;
    } else {
      if (caret < owner.from || caret > owner.to) continue;
      if (state.sliceDoc(owner.from, owner.to).trim().length === 0) continue;
    }
    const innermost = chain.containers[chain.containers.length - 1];
    const anchor = state.doc.lineAt(innermost.from).from;
    return { ...chain, anchor, contentStart };
  }
  return null;
}
/**
 * 按实际容器路径生成续行前缀：
 * - 引用层保留 `>` 标记（含至多一个水平分隔空白）；
 * - 列表 / 任务层把 marker 及其后水平空白替换为同列宽的空格（任务不复制复选框）。
 */
function buildContinuationPrefix(
  state: EditorState,
  containers: readonly SyntaxNode[],
): string | null {
  let prefix = "";
  let columns = 0;
  for (const node of containers) {
    const kind = containerKind(node);
    if (!kind) return null;
    const markerName =
      kind === "quote" ? "QuoteMark" : kind === "list-item" ? "ListMark" : "TaskMarker";
    const marker = directChild(node, markerName);
    if (!marker) return null;
    const line = state.doc.lineAt(marker.from);
    const markerOffset = marker.from - line.from;
    const markerColumn = columnsAt(line.text, markerOffset);
    if (markerColumn > columns) {
      prefix += " ".repeat(markerColumn - columns);
      columns = markerColumn;
    }
    if (kind === "quote") {
      const markerText = state.sliceDoc(marker.from, marker.to);
      const following = state.sliceDoc(marker.to, marker.to + 1);
      const token =
        following === " " || following === "\t" ? `${markerText}${following}` : markerText;
      prefix += token;
      columns = columnsAt(line.text, markerOffset + token.length);
      continue;
    }
    const targetColumn = columnsAt(
      line.text,
      horizontalSpaceEnd(state, marker.to, line.to) - line.from,
    );
    if (targetColumn < columns) return null;
    if (targetColumn > columns) {
      prefix += " ".repeat(targetColumn - columns);
      columns = targetColumn;
    }
  }
  return prefix.length > 0 ? prefix : null;
}
function containerSignatureOfNode(node: SyntaxNode): string | null {
  const kinds: ContainerKind[] = [];
  for (let current = node.parent; current; current = current.parent) {
    const kind = containerKind(current);
    if (kind) {
      kinds.push(kind);
      continue;
    }
    if (
      current.name === "Paragraph" ||
      current.name === "BulletList" ||
      current.name === "OrderedList" ||
      current.name === "Document"
    ) {
      continue;
    }
    return null;
  }
  return kinds.toReversed().join("/");
}
function fragmentHasContainerHardBreak(
  state: EditorState,
  fragment: string,
  backslashOffset: number,
  expectedSignature: string,
): boolean {
  const parser = state.facet(language)?.parser;
  if (!parser) return false;
  let found = false;
  parser.parse(fragment).iterate({
    enter(node) {
      if (found || node.name !== "HardBreak") return;
      if (node.from !== backslashOffset || node.to !== backslashOffset + 2) return;
      if (fragment.slice(node.from, node.from + 1) !== "\\") return;
      if (containerSignatureOfNode(node.node) === expectedSignature) found = true;
    },
  });
  return found;
}
export interface ContainerPendingHardBreak {
  readonly newline: number;
  readonly anchor: number;
  readonly signature: string;
  readonly prefix: string;
}
const beginContainerPendingHardBreakEffect = StateEffect.define<ContainerPendingHardBreak>();
const clearContainerPendingHardBreakEffect = StateEffect.define<null>();
function containerPendingStillShaped(
  state: EditorState,
  boundary: ContainerPendingHardBreak,
): boolean {
  if (state.field(editorModeField, false) === "source") return false;
  if (boundary.newline < 0 || boundary.newline >= state.doc.length) return false;
  if (state.doc.sliceString(boundary.newline, boundary.newline + 1) !== LINE_BREAK) return false;
  if (boundary.anchor < 0 || boundary.anchor > boundary.newline) return false;
  if (state.doc.lineAt(boundary.anchor).from !== boundary.anchor) return false;
  const continuation = state.doc.lineAt(boundary.newline + 1);
  return continuation.from === boundary.newline + 1 && continuation.text === boundary.prefix;
}
export const containerPendingHardBreakField = StateField.define<ContainerPendingHardBreak | null>({
  create() {
    return null;
  },
  update(boundary, transaction) {
    let next = boundary;
    let replaced = false;
    for (const effect of transaction.effects) {
      if (effect.is(clearContainerPendingHardBreakEffect)) {
        next = null;
        replaced = true;
      } else if (effect.is(beginContainerPendingHardBreakEffect)) {
        next = effect.value;
        replaced = true;
      }
    }
    if (!replaced && next && transaction.docChanged) {
      next = {
        ...next,
        newline: transaction.changes.mapPos(next.newline, -1),
        anchor: transaction.changes.mapPos(next.anchor, -1),
      };
    }
    if (
      next &&
      replaced &&
      (transaction.isUserEvent("undo") || transaction.isUserEvent("redo")) &&
      !containerPendingStillShaped(transaction.state, next)
    ) {
      next = null;
    }
    if (!next) return null;
    if (transaction.state.field(editorModeField, false) === "source") return null;
    if (next.newline < 0 || next.newline >= transaction.state.doc.length) return null;
    return transaction.state.doc.sliceString(next.newline, next.newline + 1) === LINE_BREAK
      ? next
      : null;
  },
});
export function pendingContainerHardBreak(state: EditorState): ContainerPendingHardBreak | null {
  return state.field(containerPendingHardBreakField, false) ?? null;
}
export interface TrackedContainerHardBreak {
  readonly id: symbol;
  readonly position: number;
  readonly anchor: number;
  readonly signature: string;
}
const markContainerHardBreakEffect = StateEffect.define<readonly TrackedContainerHardBreak[]>({
  map: (marks, changes) =>
    marks.map((mark) => ({
      id: mark.id,
      position: changes.mapPos(mark.position, 1),
      anchor: changes.mapPos(mark.anchor, -1),
      signature: mark.signature,
    })),
});
const unmarkContainerHardBreakEffect = StateEffect.define<readonly symbol[]>();
export const containerTrackedHardBreakField = StateField.define<
  readonly TrackedContainerHardBreak[]
>({
  create() {
    return [];
  },
  update(marks, transaction) {
    const removed = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(unmarkContainerHardBreakEffect)) {
        for (const id of effect.value) removed.add(id);
      }
    }
    const state = transaction.state;
    const isBackslash = (mark: TrackedContainerHardBreak): boolean =>
      state.sliceDoc(mark.position, mark.position + 1) === "\\";
    const mapped = transaction.docChanged
      ? marks.map((mark) => ({
          id: mark.id,
          position: transaction.changes.mapPos(mark.position, 1),
          anchor: transaction.changes.mapPos(mark.anchor, -1),
          signature: mark.signature,
        }))
      : marks;
    let next = mapped.filter((mark) => !removed.has(mark.id) && isBackslash(mark));
    let changed = next.length !== marks.length || next.some((mark, index) => mark !== marks[index]);
    for (const effect of transaction.effects) {
      if (!effect.is(markContainerHardBreakEffect)) continue;
      for (const mark of effect.value) {
        if (next.some((item) => item.id === mark.id) || !isBackslash(mark)) continue;
        next = [...next, mark];
        changed = true;
      }
    }
    return changed ? next : marks;
  },
});
export function trackedContainerHardBreaks(
  state: EditorState,
): readonly TrackedContainerHardBreak[] {
  return state.field(containerTrackedHardBreakField, false) ?? [];
}
export const containerHardBreakInvertedEffects: Extension = invertedEffects.of((transaction) => {
  if (transaction.effects.some((effect) => effect.is(setEditorModeEffect))) return [];
  const inverse: StateEffect<unknown>[] = [];
  const before = transaction.startState.field(containerTrackedHardBreakField, false) ?? [];
  const pendingBefore = transaction.startState.field(containerPendingHardBreakField, false) ?? null;
  for (const effect of transaction.effects) {
    if (effect.is(markContainerHardBreakEffect)) {
      inverse.push(unmarkContainerHardBreakEffect.of(effect.value.map((mark) => mark.id)));
    } else if (effect.is(unmarkContainerHardBreakEffect)) {
      const byId = new Map(before.map((mark) => [mark.id, mark] as const));
      const restored = effect.value
        .map((id) => byId.get(id))
        .filter((mark): mark is TrackedContainerHardBreak => mark !== undefined);
      if (restored.length > 0) inverse.push(markContainerHardBreakEffect.of(restored));
    } else if (effect.is(beginContainerPendingHardBreakEffect)) {
      inverse.push(clearContainerPendingHardBreakEffect.of(null));
    } else if (effect.is(clearContainerPendingHardBreakEffect) && pendingBefore) {
      inverse.push(beginContainerPendingHardBreakEffect.of(pendingBefore));
    }
  }
  return inverse;
});
interface PendingDocChange {
  readonly from: number;
  readonly to?: number;
  readonly insert?: string;
}
function changedRanges(transaction: Transaction) {
  const ranges: Array<{ fromA: number; toA: number; fromB: number; toB: number }> = [];
  transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    ranges.push({ fromA, toA, fromB, toB });
  });
  return ranges;
}
function isOnLineFrom(doc: Text, position: number, lineFrom: number): boolean {
  return position >= 0 && position <= doc.length && doc.lineAt(position).from === lineFrom;
}
function pendingCommitFragment(
  doc: Text,
  newline: number,
  anchor: number,
): { readonly fragment: string; readonly offset: number } | null {
  if (newline < 0 || newline >= doc.length) return null;
  if (doc.sliceString(newline, newline + 1) !== LINE_BREAK) return null;
  const anchorLine = doc.lineAt(anchor);
  if (newline <= anchorLine.from) return null;
  const continuation = doc.lineAt(newline + 1);
  if (continuation.from !== newline + 1) return null;
  const head = doc.sliceString(anchorLine.from, newline);
  return { fragment: `${head}\\\n${continuation.text}`, offset: head.length };
}
function pendingBoundaryCanCommit(
  transaction: Transaction,
  boundary: ContainerPendingHardBreak,
): boolean {
  if (transaction.startState.selection.ranges.length !== 1) return false;
  const ranges = changedRanges(transaction);
  if (ranges.length !== 1) return false;
  const [{ fromA }] = ranges;
  if (fromA <= boundary.newline) return false;
  if (!isOnLineFrom(transaction.startState.doc, fromA, boundary.newline + 1)) return false;
  const proposed = pendingCommitFragment(
    transaction.newDoc,
    transaction.changes.mapPos(boundary.newline, -1),
    transaction.changes.mapPos(boundary.anchor, -1),
  );
  return (
    proposed !== null &&
    fragmentHasContainerHardBreak(
      transaction.startState,
      proposed.fragment,
      proposed.offset,
      boundary.signature,
    )
  );
}
function markerWindow(doc: Text, position: number): { from: number; to: number } {
  const previous = doc.lineAt(position);
  const hasLineBreak =
    position + 1 < doc.length && doc.sliceString(position + 1, position + 2) === LINE_BREAK;
  if (!hasLineBreak) return { from: previous.from, to: previous.to };
  return { from: previous.from, to: doc.lineAt(position + 2).to };
}
function trackedMarkerStillValid(
  startState: EditorState,
  doc: Text,
  anchorLineFrom: number,
  position: number,
  signature: string,
): boolean {
  if (doc.sliceString(position, position + 1) !== "\\") return false;
  if (position + 1 >= doc.length || doc.sliceString(position + 1, position + 2) !== LINE_BREAK) {
    return false;
  }
  const continuation = doc.lineAt(position + 2);
  if (continuation.from !== position + 2) return false;
  const fragment = doc.sliceString(anchorLineFrom, continuation.to);
  return fragmentHasContainerHardBreak(startState, fragment, position - anchorLineFrom, signature);
}
function collectInvalidContainerMarkers(
  transaction: Transaction,
  marks: readonly TrackedContainerHardBreak[],
) {
  const doc = transaction.newDoc;
  const ranges = changedRanges(transaction);
  const changes: PendingDocChange[] = [];
  const unmarked: symbol[] = [];
  for (const mark of marks) {
    const position = transaction.changes.mapPos(mark.position, 1);
    if (doc.sliceString(position, position + 1) !== "\\") continue;
    const window = markerWindow(doc, position);
    if (!ranges.some((range) => range.toB >= window.from && range.fromB <= window.to)) continue;
    const anchorLineFrom = doc.lineAt(transaction.changes.mapPos(mark.anchor, -1)).from;
    if (
      trackedMarkerStillValid(transaction.startState, doc, anchorLineFrom, position, mark.signature)
    )
      continue;
    changes.push({ from: position, to: position + 1 });
    unmarked.push(mark.id);
  }
  return { changes, unmarked };
}
export const containerHardBreakTransactionFilter: Extension = EditorState.transactionFilter.of(
  (transaction) => {
    if (!transaction.docChanged) return transaction;
    const state = transaction.startState;
    if (state.field(editorModeField, false) === "source") return transaction;
    const boundary = pendingContainerHardBreak(state);
    const marks = trackedContainerHardBreaks(state);
    if (!boundary && marks.length === 0) return transaction;
    const composing =
      (state.field(wysiwygProjectionField, false)?.compositionGuardRanges.length ?? 0) > 0;
    const effects: StateEffect<unknown>[] = [];
    const changes: PendingDocChange[] = [];
    if (boundary && !composing) {
      if (pendingBoundaryCanCommit(transaction, boundary)) {
        changes.push({ from: boundary.newline, insert: "\\" });
        effects.push(
          markContainerHardBreakEffect.of([
            {
              id: Symbol("container-hard-break"),
              position: boundary.newline,
              anchor: transaction.changes.mapPos(boundary.anchor, -1),
              signature: boundary.signature,
            },
          ]),
          clearContainerPendingHardBreakEffect.of(null),
        );
      } else {
        effects.push(clearContainerPendingHardBreakEffect.of(null));
      }
    }
    if (!composing && marks.length > 0) {
      const healed = collectInvalidContainerMarkers(transaction, marks);
      changes.push(...healed.changes);
      if (healed.unmarked.length > 0)
        effects.push(unmarkContainerHardBreakEffect.of(healed.unmarked));
    }
    if (changes.length === 0 && effects.length === 0) return transaction;
    return [
      transaction,
      { changes: changes.toSorted((left, right) => right.from - left.from), effects },
    ];
  },
);
export const containerHardBreakModeExtender: Extension = EditorState.transactionExtender.of(
  (transaction) => {
    if (!transaction.startState.field(containerPendingHardBreakField, false)) return null;
    const toSource = transaction.effects.some(
      (effect) => effect.is(setEditorModeEffect) && effect.value === "source",
    );
    return toSource ? { effects: clearContainerPendingHardBreakEffect.of(null) } : null;
  },
);
export function containerTaskHardBreakMarkerRanges(
  state: EditorState,
  from: number,
  to: number,
): readonly SourceRange[] {
  if (state.field(editorModeField, false) === "source") return [];
  const start = Math.max(0, Math.min(from, state.doc.length));
  const end = Math.max(0, Math.min(to, state.doc.length));
  if (start >= end) return [];
  const ranges: SourceRange[] = [];
  syntaxTree(state).iterate({
    from: start,
    to: end,
    enter(node) {
      if (node.name !== "HardBreak" || node.to !== node.from + 2) return;
      if (state.sliceDoc(node.from, node.from + 1) !== "\\") return;
      if (!hasAncestorName(node.node, "Task") || hasAncestorName(node.node, "Paragraph")) return;
      ranges.push({ from: node.from, to: node.from + 1 });
    },
  });
  return ranges;
}
function visibleTaskMarkerRanges(view: EditorView): readonly SourceRange[] {
  const ranges: SourceRange[] = [];
  const seen = new Set<number>();
  for (const visible of view.visibleRanges) {
    for (const range of containerTaskHardBreakMarkerRanges(view.state, visible.from, visible.to)) {
      if (seen.has(range.from)) continue;
      seen.add(range.from);
      ranges.push(range);
    }
  }
  return ranges;
}
function buildTaskMarkerDecorations(ranges: readonly SourceRange[]): DecorationSet {
  if (ranges.length === 0) return Decoration.none;
  return Decoration.set(
    ranges.map((range) => Decoration.replace({}).range(range.from, range.to)),
    true,
  );
}
class ContainerTaskHardBreakPresentation {
  decorations: DecorationSet;
  atoms: DecorationSet;
  constructor(view: EditorView) {
    const decorations = buildTaskMarkerDecorations(visibleTaskMarkerRanges(view));
    this.decorations = decorations;
    this.atoms = decorations;
  }
  update(update: ViewUpdate): void {
    if (update.view.composing) {
      this.decorations = this.decorations.map(update.changes);
      this.atoms = this.decorations;
      return;
    }
    const modeChanged =
      update.startState.field(editorModeField, false) !==
      update.state.field(editorModeField, false);
    const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
    if (!update.docChanged && !update.viewportChanged && !modeChanged && !treeChanged) return;
    const decorations = buildTaskMarkerDecorations(visibleTaskMarkerRanges(update.view));
    this.decorations = decorations;
    this.atoms = decorations;
  }
}
const containerTaskHardBreakPresentationPlugin: Extension = ViewPlugin.fromClass(
  ContainerTaskHardBreakPresentation,
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atoms ?? Decoration.none),
  },
);
function taskHardBreakMarkerBefore(state: EditorState, position: number): SourceRange | null {
  if (position <= 0 || state.sliceDoc(position - 1, position) !== "\\") return null;
  return (
    containerTaskHardBreakMarkerRanges(state, position - 2, position).find(
      (range) => range.to === position,
    ) ?? null
  );
}
function hiddenContainerHardBreakBefore(state: EditorState, position: number): SourceRange | null {
  if (position <= 0 || state.sliceDoc(position - 1, position) !== "\\") return null;
  const taskMarker = taskHardBreakMarkerBefore(state, position);
  if (taskMarker) return taskMarker;
  let marker: SourceRange | null = null;
  syntaxTree(state).iterate({
    from: Math.max(0, position - 2),
    to: position,
    enter(node) {
      if (marker || node.name !== "HardBreak" || node.to !== node.from + 2) return;
      if (node.from !== position - 1) return;
      if (state.sliceDoc(node.from, node.from + 1) !== "\\") return;
      if (hasAncestorName(node.node, "Paragraph") || hasAncestorName(node.node, "Task")) {
        marker = { from: node.from, to: node.from + 1 };
      }
    },
  });
  return marker;
}
export function handleContainerHardBreakTyping(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  if (view.composing || text === "" || text.includes(LINE_BREAK) || from !== to) return false;
  const marker = taskHardBreakMarkerBefore(view.state, from);
  if (!marker) return false;
  const { state } = view;
  view.dispatch(
    state.update({
      changes: { from: marker.from, insert: text },
      selection: EditorSelection.cursor(marker.from + text.length),
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.type",
    }),
  );
  return true;
}
const containerTaskHardBreakTypingHandler: Extension = EditorView.inputHandler.of(
  handleContainerHardBreakTyping,
);
function commitContainerPending(view: EditorView, userEvent: string): boolean {
  const { state } = view;
  if (state.field(editorModeField, false) === "source") return false;
  const boundary = pendingContainerHardBreak(state);
  if (!boundary) return false;
  const proposed = pendingCommitFragment(state.doc, boundary.newline, boundary.anchor);
  const fits =
    proposed !== null &&
    fragmentHasContainerHardBreak(state, proposed.fragment, proposed.offset, boundary.signature);
  if (!fits) {
    view.dispatch(
      state.update({
        effects: clearContainerPendingHardBreakEffect.of(null),
        annotations: [Transaction.addToHistory.of(false)],
        userEvent,
      }),
    );
    return false;
  }
  view.dispatch(
    state.update({
      changes: { from: boundary.newline, insert: "\\" },
      effects: [
        markContainerHardBreakEffect.of([
          {
            id: Symbol("container-hard-break"),
            position: boundary.newline,
            anchor: state.doc.lineAt(boundary.anchor).from,
            signature: boundary.signature,
          },
        ]),
        clearContainerPendingHardBreakEffect.of(null),
      ],
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent,
    }),
  );
  return true;
}
class ContainerHardBreakCompositionCommit {
  #scheduled = false;
  update(update: ViewUpdate): void {
    const before = update.startState.field(wysiwygProjectionField, false);
    const after = update.state.field(wysiwygProjectionField, false);
    if ((before?.compositionGuardRanges.length ?? 0) === 0) return;
    if ((after?.compositionGuardRanges.length ?? 0) > 0) return;
    if (!pendingContainerHardBreak(update.state) || this.#scheduled) return;
    this.#scheduled = true;
    const view = update.view;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (!view.dom.isConnected) return;
      commitContainerPending(view, "input.type.compose");
    });
  }
}
const containerHardBreakCompositionCommitPlugin: Extension = ViewPlugin.fromClass(
  ContainerHardBreakCompositionCommit,
);
export function insertContainerHardBreak(view: EditorView): boolean {
  if (view.composing) return false;
  const { state } = view;
  if (state.field(editorModeField, false) === "source") return false;
  const projection = state.field(wysiwygProjectionField, false);
  if (projection && projection.compositionGuardRanges.length > 0) return false;
  if (state.selection.ranges.length !== 1) return false;
  const main = state.selection.main;
  if (!main.empty) return false;
  const hiddenMarker = hiddenContainerHardBreakBefore(state, main.head);
  const caret = hiddenMarker ? hiddenMarker.from : main.head;
  const target = resolveContainerOwner(state, caret);
  if (!target) return false;
  const prefix = buildContinuationPrefix(state, target.containers);
  if (!prefix) return false;
  if (caret === target.owner.to) {
    const insert = `${LINE_BREAK}${prefix}`;
    view.dispatch(
      state.update({
        changes: { from: caret, insert },
        selection: EditorSelection.cursor(caret + insert.length),
        effects: beginContainerPendingHardBreakEffect.of({
          newline: caret,
          anchor: target.anchor,
          signature: target.signature,
          prefix,
        }),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    return true;
  }
  const anchorLineFrom = state.doc.lineAt(target.anchor).from;
  const head = state.doc.sliceString(anchorLineFrom, caret);
  const tail = state.doc.sliceString(caret, target.owner.to);
  if (
    fragmentHasContainerHardBreak(
      state,
      `${head}\\\n${prefix}${tail}`,
      head.length,
      target.signature,
    )
  ) {
    view.dispatch(
      state.update({
        changes: { from: caret, insert: `\\${LINE_BREAK}${prefix}` },
        selection: EditorSelection.cursor(caret + 2 + prefix.length),
        effects: markContainerHardBreakEffect.of([
          {
            id: Symbol("container-hard-break"),
            position: caret,
            anchor: anchorLineFrom,
            signature: target.signature,
          },
        ]),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    return true;
  }
  // 保守回退：裸换行 + 容器前缀，不写悬空反斜杠。
  view.dispatch(
    state.update({
      changes: { from: caret, insert: `${LINE_BREAK}${prefix}` },
      selection: EditorSelection.cursor(caret + 1 + prefix.length),
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.type",
    }),
  );
  return true;
}
export const containerLineBreakExtension: Extension = [
  containerPendingHardBreakField,
  containerTrackedHardBreakField,
  containerHardBreakInvertedEffects,
  containerHardBreakModeExtender,
  containerHardBreakTransactionFilter,
  containerTaskHardBreakPresentationPlugin,
  containerTaskHardBreakTypingHandler,
  containerHardBreakCompositionCommitPlugin,
];
