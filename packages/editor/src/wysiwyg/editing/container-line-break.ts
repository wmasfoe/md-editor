/**
 * @file container-line-break.ts
 * @description WYSIWYG 引用 / 列表 / 任务项容器内的 Shift+Enter 硬换行：段末裸换行 + 待处理边界，
 * 续行首字落入时以解析器校验后补反斜杠；独立状态 / 过滤 / 历史反演不复用正文硬换行字段。
 */
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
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
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField, setEditorModeEffect } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";
import {
  buildContinuationPrefix,
  fragmentHasContainerHardBreak,
  hasAncestorName,
  resolveContainerOwner,
} from "./container-line-break-syntax.ts";
const LINE_BREAK = "\n";
export interface ContainerPendingHardBreak {
  readonly newline: number;
  readonly anchor: number;
  readonly signature: string;
  readonly prefix: string;
  readonly contextPrefix: string;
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
  readonly prefix: string;
  readonly contextPrefix: string;
}
const markContainerHardBreakEffect = StateEffect.define<readonly TrackedContainerHardBreak[]>({
  map: (marks, changes) =>
    marks.map((mark) => ({
      id: mark.id,
      position: changes.mapPos(mark.position, 1),
      anchor: changes.mapPos(mark.anchor, -1),
      signature: mark.signature,
      prefix: mark.prefix,
      contextPrefix: mark.contextPrefix,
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
          prefix: mark.prefix,
          contextPrefix: mark.contextPrefix,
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
  contextPrefix: string,
): { readonly fragment: string; readonly offset: number } | null {
  if (newline < 0 || newline >= doc.length) return null;
  if (doc.sliceString(newline, newline + 1) !== LINE_BREAK) return null;
  const anchorLine = doc.lineAt(anchor);
  if (newline <= anchorLine.from) return null;
  const continuation = doc.lineAt(newline + 1);
  if (continuation.from !== newline + 1) return null;
  const head = doc.sliceString(anchorLine.from, newline);
  const contextHeader = contextPrefix ? `${contextPrefix}\n` : "";
  return {
    fragment: `${contextHeader}${head}\\\n${continuation.text}`,
    offset: contextHeader.length + head.length,
  };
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
    boundary.contextPrefix,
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
  contextPrefix: string,
): boolean {
  if (doc.sliceString(position, position + 1) !== "\\") return false;
  if (position + 1 >= doc.length || doc.sliceString(position + 1, position + 2) !== LINE_BREAK) {
    return false;
  }
  const continuation = doc.lineAt(position + 2);
  if (continuation.from !== position + 2) return false;
  const contextHeader = contextPrefix ? `${contextPrefix}\n` : "";
  const fragment = doc.sliceString(anchorLineFrom, continuation.to);
  return fragmentHasContainerHardBreak(
    startState,
    `${contextHeader}${fragment}`,
    contextHeader.length + position - anchorLineFrom,
    signature,
  );
}
function collectInvalidContainerMarkers(
  transaction: Transaction,
  marks: readonly TrackedContainerHardBreak[],
) {
  const doc = transaction.newDoc;
  const ranges = changedRanges(transaction);
  const changes: PendingDocChange[] = [];
  const unmarked: symbol[] = [];
  const healedPositions: number[] = [];
  const pendingCandidates: Array<{
    readonly newline: number;
    readonly anchor: number;
    readonly mark: TrackedContainerHardBreak;
  }> = [];
  for (const mark of marks) {
    const position = transaction.changes.mapPos(mark.position, 1);
    const mappedEnd = transaction.changes.mapPos(mark.position + 1, -1);
    // 只处理原标记字节完整存活的情况（未被替换/删除）；追加 spec 的 changes 按原文档坐标解析，
    // 必须回写 mark.position，才能经用户改动映射后删到原反斜杠而不是误删其它字节。
    if (mappedEnd !== position + 1 || doc.sliceString(position, mappedEnd) !== "\\") continue;
    const window = markerWindow(doc, position);
    if (!ranges.some((range) => range.toB >= window.from && range.fromB <= window.to)) continue;
    const anchorLineFrom = doc.lineAt(transaction.changes.mapPos(mark.anchor, -1)).from;
    if (
      trackedMarkerStillValid(
        transaction.startState,
        doc,
        anchorLineFrom,
        position,
        mark.signature,
        mark.contextPrefix,
      )
    )
      continue;
    changes.push({ from: mark.position, to: mark.position + 1 });
    unmarked.push(mark.id);
    healedPositions.push(position);
    if (position + 1 < doc.length && doc.sliceString(position + 1, position + 2) === LINE_BREAK) {
      const continuation = doc.lineAt(position + 2);
      if (continuation.from === position + 2 && continuation.text === mark.prefix) {
        pendingCandidates.push({
          newline: position,
          anchor: anchorLineFrom,
          mark,
        });
      }
    }
  }
  let restoredPending: ContainerPendingHardBreak | null = null;
  if (pendingCandidates.length === 1) {
    const candidate = pendingCandidates[0]!;
    const deletedBefore = (position: number): number =>
      healedPositions.filter((marker) => marker < position).length;
    restoredPending = {
      newline: candidate.newline - deletedBefore(candidate.newline),
      anchor: candidate.anchor - deletedBefore(candidate.anchor),
      signature: candidate.mark.signature,
      prefix: candidate.mark.prefix,
      contextPrefix: candidate.mark.contextPrefix,
    };
  }
  return { changes, unmarked, restoredPending, healedPositions };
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
    const healed =
      !composing && marks.length > 0 ? collectInvalidContainerMarkers(transaction, marks) : null;
    const healedPositions = healed?.healedPositions ?? [];
    // 结果 effect 的值不做隐式坐标映射：同一事务额外删除的标记字节会让后续位置前移，
    // 需按 healedPositions 修正到最终文档坐标（与 prose-hard-break 的 deletedBefore 同口径）。
    const deletedBefore = (position: number): number =>
      healedPositions.filter((marker) => marker < position).length;
    const finalPosition = (position: number): number => position - deletedBefore(position);
    if (boundary && !composing) {
      if (pendingBoundaryCanCommit(transaction, boundary)) {
        changes.push({ from: boundary.newline, insert: "\\" });
        effects.push(
          markContainerHardBreakEffect.of([
            {
              id: Symbol("container-hard-break"),
              position: finalPosition(transaction.changes.mapPos(boundary.newline, -1)),
              anchor: finalPosition(transaction.changes.mapPos(boundary.anchor, -1)),
              signature: boundary.signature,
              prefix: boundary.prefix,
              contextPrefix: boundary.contextPrefix,
            },
          ]),
          clearContainerPendingHardBreakEffect.of(null),
        );
      } else {
        effects.push(clearContainerPendingHardBreakEffect.of(null));
      }
    }
    if (healed) {
      changes.push(...healed.changes);
      if (healed.unmarked.length > 0)
        effects.push(unmarkContainerHardBreakEffect.of(healed.unmarked));
      if (!boundary && healed.restoredPending) {
        effects.push(beginContainerPendingHardBreakEffect.of(healed.restoredPending));
      }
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
export function containerTaskHardBreakMarkerBefore(
  state: EditorState,
  position: number,
): SourceRange | null {
  if (position <= 0 || state.sliceDoc(position - 1, position) !== "\\") return null;
  return (
    containerTaskHardBreakMarkerRanges(state, position - 2, position).find(
      (range) => range.to === position,
    ) ?? null
  );
}
function hiddenContainerHardBreakBefore(state: EditorState, position: number): SourceRange | null {
  if (position <= 0 || state.sliceDoc(position - 1, position) !== "\\") return null;
  const taskMarker = containerTaskHardBreakMarkerBefore(state, position);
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
  const marker = containerTaskHardBreakMarkerBefore(view.state, from);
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
  const proposed = pendingCommitFragment(
    state.doc,
    boundary.newline,
    boundary.anchor,
    boundary.contextPrefix,
  );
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
            prefix: boundary.prefix,
            contextPrefix: boundary.contextPrefix,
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
  const line = state.doc.lineAt(caret);
  if (caret === target.owner.to || caret === line.to) {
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
          contextPrefix: target.contextPrefix,
        }),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
        scrollIntoView: true,
      }),
    );
    return true;
  }
  const anchorLineFrom = state.doc.lineAt(target.anchor).from;
  const contextHeader = target.contextPrefix ? `${target.contextPrefix}\n` : "";
  const head = state.doc.sliceString(anchorLineFrom, caret);
  const tail = state.doc.sliceString(caret, target.owner.to);
  if (
    fragmentHasContainerHardBreak(
      state,
      `${contextHeader}${head}\\\n${prefix}${tail}`,
      contextHeader.length + head.length,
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
            prefix,
            contextPrefix: target.contextPrefix,
          },
        ]),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
        scrollIntoView: true,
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
      scrollIntoView: true,
    }),
  );
  return true;
}
interface ContainerContinuationCancellation {
  readonly from: number;
  readonly to: number;
  readonly clearPending?: boolean;
  readonly markId?: symbol;
}
function canDeleteContainerContinuationBackward(view: EditorView, state: EditorState): boolean {
  if (view.composing) return false;
  if (state.field(editorModeField, false) === "source") return false;
  const projection = state.field(wysiwygProjectionField, false);
  if (projection && projection.compositionGuardRanges.length > 0) return false;
  if (state.selection.ranges.length !== 1) return false;
  return state.selection.main.empty;
}
function pendingContinuationCancellationAt(
  state: EditorState,
  caret: number,
): ContainerContinuationCancellation | null {
  const boundary = pendingContainerHardBreak(state);
  if (!boundary || boundary.prefix.length === 0) return null;
  if (!containerPendingStillShaped(state, boundary)) return null;
  const end = boundary.newline + 1 + boundary.prefix.length;
  if (caret !== end) return null;
  return { from: boundary.newline, to: end, clearPending: true };
}
function trackedContinuationCancellationAt(
  state: EditorState,
  caret: number,
): ContainerContinuationCancellation | null {
  const doc = state.doc;
  for (const mark of trackedContainerHardBreaks(state)) {
    if (mark.prefix.length === 0) continue;
    const end = mark.position + 2 + mark.prefix.length;
    if (caret !== end) continue;
    if (doc.lineAt(mark.anchor).from !== mark.anchor) continue;
    if (doc.sliceString(mark.position, mark.position + 1) !== "\\") continue;
    if (doc.sliceString(mark.position + 1, mark.position + 2) !== LINE_BREAK) continue;
    const continuation = doc.lineAt(mark.position + 2);
    if (continuation.from !== mark.position + 2) continue;
    if (doc.sliceString(mark.position + 2, end) !== mark.prefix) continue;
    if (
      !trackedMarkerStillValid(
        state,
        doc,
        mark.anchor,
        mark.position,
        mark.signature,
        mark.contextPrefix,
      )
    )
      continue;
    return { from: mark.position, to: end, markId: mark.id };
  }
  return null;
}
export function deleteContainerContinuationBackward(view: EditorView): boolean {
  const { state } = view;
  if (!canDeleteContainerContinuationBackward(view, state)) return false;
  const caret = state.selection.main.head;
  const cancellation =
    pendingContinuationCancellationAt(state, caret) ??
    trackedContinuationCancellationAt(state, caret);
  if (!cancellation) return false;
  const effects: StateEffect<unknown>[] = [];
  if (cancellation.clearPending) {
    effects.push(clearContainerPendingHardBreakEffect.of(null));
  }
  if (cancellation.markId !== undefined) {
    effects.push(unmarkContainerHardBreakEffect.of([cancellation.markId]));
  }
  view.dispatch(
    state.update({
      changes: { from: cancellation.from, to: cancellation.to, insert: "" },
      selection: EditorSelection.cursor(cancellation.from),
      effects,
      annotations: [
        Transaction.addToHistory.of(true),
        authorizeWysiwygProtectedChange.of(true),
        isolateHistory.of("full"),
      ],
      userEvent: "delete.backward",
      scrollIntoView: true,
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
