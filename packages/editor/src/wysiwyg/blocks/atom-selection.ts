import {
  EditorSelection,
  type StateEffect,
  Transaction,
  type EditorState,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { hasCurrentSourceFingerprint, isDefaultAtomRecord } from "./default-atom.ts";
import { clearWysiwygAtomSelectionEffect, selectWysiwygAtomEffect } from "../state/types.ts";
import { hasWysiwygProjectionFeature, wysiwygProjectionField } from "../state/projection-field.ts";
import {
  isBlockLandingLine,
  paragraphSeparators,
  separatorVerticalTarget,
} from "../editing/paragraph-separator.ts";
import { focusTableCellForRecord } from "../widgets/table/focus.ts";

type SelectableAtom = MarkdownRangeRecord;
type DeletableAtom = MarkdownRangeRecord & {
  readonly kind: "image" | "thematic-break" | "table" | "html";
};

export const deleteSelectedAtomBackward: StateCommand = guarded((target) =>
  deleteExactlySelectedAtoms(target, "delete.backward"),
);
export const deleteSelectedAtomForward: StateCommand = guarded((target) =>
  deleteExactlySelectedAtoms(target, "delete.forward"),
);
export const selectAtomBackward: StateCommand = guarded((target) =>
  moveAcrossAtoms(target, "backward"),
);
export const selectAtomForward: StateCommand = guarded((target) =>
  moveAcrossAtoms(target, "forward"),
);
export function moveAtomVertically(view: EditorView, direction: "backward" | "forward"): boolean {
  const projection = view.state.field(wysiwygProjectionField, false);
  if (
    view.composing ||
    !projection ||
    projection.mode !== "wysiwyg" ||
    projection.compositionGuardRanges.length > 0
  ) {
    return false;
  }

  const targets = view.state.selection.ranges.map((range) =>
    verticalMovementTarget(view, range, direction),
  );
  if (targets.some((target) => target === null)) {
    return false;
  }
  const resolved = targets as readonly VerticalMovementTarget[];
  if (resolved.every((target) => target.kind === "native")) {
    return false;
  }

  // 表格的可落点是单元格：不点亮「整表选中」装饰，聚焦首格后由单元格承担选中态。
  const effects: StateEffect<unknown>[] = [clearWysiwygAtomSelectionEffect.of(null)];
  effects.push(
    ...resolved
      .filter(
        (target): target is Extract<VerticalMovementTarget, { readonly kind: "select" }> =>
          target.kind === "select" && !isTableTarget(target),
      )
      .map((target) => selectWysiwygAtomEffect.of({ recordId: target.atom.id, extend: true })),
  );

  view.dispatch(
    view.state.update({
      selection: EditorSelection.create(
        resolved.map((target) => target.selection),
        view.state.selection.mainIndex,
      ),
      effects,
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
    }),
  );
  // 表格的可落点在单元格里（不是整表选区）：原子选中后直接进入首格（或上次编辑的格）。
  // 只做 DOM 聚焦（不额外派发事务），窄 view 适配器没有 DOM 时自然 no-op。
  if (view.state.selection.ranges.length === 1) {
    const table = resolved.find((target) => isTableTarget(target));
    if (table?.kind === "select") {
      focusTableCellForRecord(view, table.atom.id);
    }
  }
  return true;
}

/**
 * 整块原子选中态下的键入 = 替换整块 + **光标收敛**。
 *
 * 为什么必须显式接管：整行块级替换装饰开启了 `inclusiveStart: true`（消除上方幽灵空行，
 * 见 `block-replacement.ts`），CM6 因此把 widget 标记为 `TileFlag.IncStart`，并在 `resolveBlock`
 * 中把 DOM 选区锚点放进 **widget 内部**。当用户键入字符替换整块时，浏览器选区会顺着被替换掉的
 * widget DOM 回读成一个**覆盖刚键入文本的范围**，于是下一次键入把上一字符删掉（表现为“丢首字符”）。
 *
 * 这里直接派发事务（changes + 折叠光标）并返回 `true`，不再依赖 DOM 选区回读：
 * - 仅接管“选区恰好等于整块原子范围”的整行块级原子（表格 / HTML / MDX / 块级兜底原子）；
 * - 行内原子、普通文本选区、IME 组字与回显源码的原子一律交回 CodeMirror 原生路径。
 */
export const blockAtomTypingInputHandler = EditorView.inputHandler.of((view, from, to, insert) => {
  if (view.composing || insert === "" || insert.includes("\n")) {
    return false;
  }
  const { state } = view;
  const projection = state.field(wysiwygProjectionField, false);
  if (
    !projection ||
    projection.mode !== "wysiwyg" ||
    projection.compositionGuardRanges.length > 0
  ) {
    return false;
  }
  const main = state.selection.main;
  if (main.empty) {
    return false;
  }
  const atom = exactlySelectedAtom(state, main);
  if (!atom || !hasWholeLineBlockReplacement(state, atom)) {
    return false;
  }
  // 注意：不校验浏览器推导的 `from/to`。HTML / MDX widget 的 DOM 不可编辑时，
  // 浏览器会把变更位置推到 widget **之后**（甚至在块外），若据此退回原生路径，
  // 键入就会变成“在 HTML 块后追加文本”而不是替换整块。
  // “光标恰好选中整块原子”已是权威意图信号，替换范围一律以原子范围为准。

  view.dispatch(
    state.update({
      changes: { from: atom.fullRange.from, to: atom.fullRange.to, insert },
      selection: EditorSelection.cursor(atom.fullRange.from + insert.length),
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.type",
      scrollIntoView: true,
    }),
  );
  return true;
});

/** 该原子是否由整行块级替换装饰（`block: true`）渲染——只有这类原子需要光标收敛接管。 */
function hasWholeLineBlockReplacement(state: EditorState, atom: SelectableAtom): boolean {
  let found = false;
  state
    .field(wysiwygProjectionField)
    .layoutDecorations.between(atom.fullRange.from, atom.fullRange.to, (_from, _to, value) => {
      if (value.spec.wysiwygRecordId === atom.id && value.spec.block === true) {
        found = true;
      }
    });
  return found;
}

export const clearSelectedAtoms: StateCommand = guarded(({ state, dispatch }) => {
  const projection = state.field(wysiwygProjectionField, false);
  if (!projection || projection.selectedAtomIds.length === 0) {
    return false;
  }

  const selections = state.selection.ranges.map((range) => {
    const atom = exactlySelectedAtom(state, range);
    if (!atom) {
      return range;
    }
    return EditorSelection.cursor(
      range.head > range.anchor ? atom.fullRange.to : atom.fullRange.from,
    );
  });
  dispatch(
    state.update({
      selection: EditorSelection.create(selections, state.selection.mainIndex),
      effects: clearWysiwygAtomSelectionEffect.of(null),
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
    }),
  );
  return true;
});

export function selectWysiwygAtom(view: EditorView, recordId: string, extend = false): boolean {
  const atom = selectableAtomById(view.state, recordId);
  if (!atom) {
    return false;
  }
  const atomSelection = EditorSelection.range(atom.fullRange.from, atom.fullRange.to);
  const ranges = extend ? [...view.state.selection.ranges, atomSelection] : [atomSelection];
  view.dispatch({
    selection: EditorSelection.create(ranges, ranges.length - 1),
    effects: selectWysiwygAtomEffect.of({ recordId, extend }),
    annotations: Transaction.addToHistory.of(false),
    userEvent: "select.pointer",
  });
  view.focus();
  return true;
}

function deleteExactlySelectedAtoms(
  { state, dispatch }: Parameters<StateCommand>[0],
  userEvent: "delete.backward" | "delete.forward",
): boolean {
  const atoms = state.selection.ranges.map((range) => exactlySelectedAtom(state, range));
  if (atoms.some((atom) => atom === null || !isDeletableAtom(atom))) {
    return false;
  }

  const uniqueAtoms = deduplicateAtoms(atoms as readonly DeletableAtom[]);
  dispatch(
    state.update({
      changes: atomDeletionChanges(uniqueAtoms),
      effects: clearWysiwygAtomSelectionEffect.of(null),
      userEvent,
      // 轮1 architect WATCH（concern-3）：整原子删除改用同侪的显式注解惯例，
      // 不再依赖 change-protection 的恰好选区 carve-out（语义等价、惯例统一）。
      annotations: [authorizeWysiwygProtectedChange.of(true)],
    }),
  );
  return true;
}

function moveAcrossAtoms(
  { state, dispatch }: Parameters<StateCommand>[0],
  direction: "backward" | "forward",
): boolean {
  const targets = state.selection.ranges.map((range) => movementTarget(state, range, direction));
  if (targets.some((target) => target === null)) {
    return false;
  }

  const resolved = targets as readonly AtomMovementTarget[];
  const selectedAtoms = resolved.filter(
    (target): target is Extract<AtomMovementTarget, { readonly kind: "select" }> =>
      target.kind === "select",
  );
  const effects: StateEffect<unknown>[] = [clearWysiwygAtomSelectionEffect.of(null)];
  effects.push(
    ...selectedAtoms.map((target) =>
      selectWysiwygAtomEffect.of({ recordId: target.atom.id, extend: true }),
    ),
  );
  dispatch(
    state.update({
      selection: EditorSelection.create(
        resolved.map((target) => target.selection),
        state.selection.mainIndex,
      ),
      effects,
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
    }),
  );
  return true;
}

type AtomMovementTarget =
  | {
      readonly kind: "select";
      readonly atom: SelectableAtom;
      readonly selection: SelectionRange;
    }
  | { readonly kind: "exit"; readonly selection: SelectionRange };

type VerticalMovementTarget =
  | { readonly kind: "native"; readonly selection: SelectionRange }
  | { readonly kind: "navigate"; readonly selection: SelectionRange }
  | { readonly kind: "reveal-source"; readonly selection: SelectionRange }
  | {
      readonly kind: "select";
      readonly atom: SelectableAtom;
      readonly selection: SelectionRange;
    };

function quoteBoundaryMovementTarget(
  view: EditorView,
  range: SelectionRange,
  direction: "backward" | "forward",
): SelectionRange | null {
  if (!range.empty) {
    return null;
  }

  const doc = view.state.doc;
  const currentLine = doc.lineAt(range.head);
  const index = view.state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }

  // 场景 1：方向向后（ArrowUp 向上移动）
  if (direction === "backward") {
    // Move from the first Alert body line into its editable header source.
    const currentAlert = index.records.find(
      (record) =>
        record.alert &&
        currentLine.number === doc.lineAt(record.alert.headerLineRange.from).number + 1,
    );
    if (currentAlert?.alert) {
      const headerLine = doc.lineAt(currentAlert.alert.headerLineRange.from);
      const offset = Math.max(0, range.head - currentLine.from);
      return EditorSelection.cursor(
        Math.min(headerLine.to, headerLine.from + offset),
        undefined,
        undefined,
        range.goalColumn,
      );
    }

    // 场景 1B：当前处于引用块或 Alert 下方行，按 ArrowUp 必须精确移入上方引用块/Alert 内容区的最后一行
    if (currentLine.number > 1) {
      const prevLine = doc.line(currentLine.number - 1);
      const quoteAbove = index.records.find((r) => {
        if (r.kind !== "quote") {
          return false;
        }
        const safeTo =
          r.fullRange.to > r.fullRange.from &&
          doc.sliceString(r.fullRange.to - 1, r.fullRange.to) === "\n"
            ? r.fullRange.to - 1
            : r.fullRange.to;
        return (
          prevLine.from >= r.fullRange.from && prevLine.from <= safeTo && currentLine.from > safeTo
        );
      });

      if (quoteAbove) {
        const startLine = doc.lineAt(quoteAbove.fullRange.from);
        const safeTo =
          quoteAbove.fullRange.to > quoteAbove.fullRange.from &&
          doc.sliceString(quoteAbove.fullRange.to - 1, quoteAbove.fullRange.to) === "\n"
            ? quoteAbove.fullRange.to - 1
            : quoteAbove.fullRange.to;
        const endLine = doc.lineAt(safeTo);

        // 如果是 Alert 且只有 Header 行，定位到 startLine.from
        if (quoteAbove.alert && startLine.number === endLine.number) {
          return EditorSelection.cursor(startLine.from);
        }

        const match = /^(\s*> ?)/.exec(endLine.text);
        const prefixLen = match ? match[1].length : 0;
        const contentStart = endLine.from + prefixLen;
        const contentEnd = endLine.to;
        const colOffset = Math.max(0, range.head - currentLine.from);
        const targetPos = Math.max(contentStart, Math.min(contentEnd, contentStart + colOffset));
        return EditorSelection.cursor(targetPos, undefined, undefined, range.goalColumn);
      }
    }
  }

  // 场景 2：方向向前（ArrowDown 向下移动）
  if (direction === "forward") {
    const header = index.records.find(
      (record) => record.alert && currentLine.from === record.alert.headerLineRange.from,
    );
    if (header?.alert && currentLine.to + 1 < header.fullRange.to) {
      const moved = view.moveVertically(range, true);
      // Let native movement traverse wrapped visual rows within the header first.
      if (moved.head !== range.head && doc.lineAt(moved.head).number === currentLine.number)
        return null;
      const bodyLine = doc.line(currentLine.number + 1);
      const prefix = /^(\s*> ?)/.exec(bodyLine.text)?.[1].length ?? 0;
      const offset = Math.max(prefix, range.head - currentLine.from);
      return EditorSelection.cursor(
        Math.min(bodyLine.to, bodyLine.from + offset),
        undefined,
        undefined,
        range.goalColumn ?? moved.goalColumn,
      );
    }
    // Enter the header before proceeding to the body, including header-only Alerts.
    const alertBelow = index.records.find(
      (record) =>
        record.alert &&
        currentLine.number + 1 === doc.lineAt(record.alert.headerLineRange.from).number,
    );
    if (alertBelow?.alert) {
      const headerLine = doc.lineAt(alertBelow.alert.headerLineRange.from);
      const offset = Math.max(0, range.head - currentLine.from);
      return EditorSelection.cursor(
        Math.min(headerLine.to, headerLine.from + offset),
        undefined,
        undefined,
        range.goalColumn,
      );
    }
  }

  return null;
}

function movementTarget(
  state: EditorState,
  range: SelectionRange,
  direction: "backward" | "forward",
): AtomMovementTarget | null {
  const selected = exactlySelectedAtom(state, range);
  if (selected) {
    return {
      kind: "exit",
      selection: EditorSelection.cursor(
        direction === "forward" ? selected.fullRange.to : selected.fullRange.from,
      ),
    };
  }
  if (!range.empty) {
    return null;
  }

  const atoms = state
    .field(markdownRangeIndexField)
    .records.filter((record) => isSelectableAtom(record, state))
    .filter((atom) =>
      direction === "forward"
        ? atom.fullRange.from === range.head
        : atom.fullRange.to === range.head,
    );
  if (atoms.length !== 1) {
    return null;
  }
  const atom = atoms[0];
  if (isKeyboardRevealAtom(atom, state)) {
    return {
      kind: "exit",
      selection: revealedSourceCursor(atom, direction),
    };
  }
  return {
    kind: "select",
    atom,
    selection:
      direction === "forward"
        ? EditorSelection.range(atom.fullRange.from, atom.fullRange.to)
        : EditorSelection.range(atom.fullRange.to, atom.fullRange.from),
  };
}

/** 视觉移动的目标是否是「表格原子选中」（表格的真落点在单元格里）。 */
function isTableTarget(target: VerticalMovementTarget): boolean {
  return target.kind === "select" && target.atom.kind === "table";
}

function verticalMovementTarget(
  view: EditorView,
  range: SelectionRange,
  direction: "backward" | "forward",
): VerticalMovementTarget | null {
  const forward = direction === "forward";

  // 整块原子选中态：退出选中并把相邻的折叠分隔行一次跨过（落在相邻段落的边界上）。
  if (!range.empty) {
    const selected = exactlySelectedAtom(view.state, range);
    if (!selected) {
      return null;
    }
    const boundary = forward ? selected.fullRange.to : selected.fullRange.from;
    const collapsed = EditorSelection.cursor(boundary);
    const skip = separatorVerticalTarget(
      view.state,
      collapsed,
      view.moveVertically(collapsed, forward),
      direction,
    );
    return skip ? { kind: "navigate", selection: skip } : null;
  }

  // Quote / Alert boundary navigation also reveals editable header source.
  const quoteTarget = quoteBoundaryMovementTarget(view, range, direction);
  if (quoteTarget) {
    return { kind: "navigate", selection: quoteTarget };
  }

  const moved = view.moveVertically(range, forward);
  // 折叠行不在光标序列里：同方向继续原生移动，直到落在非折叠行上 —— 这等价于用户过去
  // 按的「第二次方向键」，因此块自身（表格 / 代码 / widget）的落点语义完全不变，
  // 只是少了一次停在不可见行上的按键。
  const separators = new Set(paragraphSeparators(view.state).map((entry) => entry.position));
  let landing = moved;
  while (separators.has(view.state.doc.lineAt(landing.head).from)) {
    const next = view.moveVertically(landing, forward);
    if (next.head === landing.head) {
      break;
    }
    landing = next;
  }
  const separatorTarget = separatorVerticalTarget(view.state, range, moved, direction);
  const anchor = separatorTarget ?? moved;
  const atoms = view.state
    .field(markdownRangeIndexField)
    .records.filter((record) => isKeyboardProjectedAtom(record, view.state))
    .filter((record) => verticalMoveHitsAtom(record, range, landing, direction));
  if (atoms.length !== 1) {
    if (!separatorTarget) {
      return { kind: "native", selection: moved };
    }
    // 落入整块专用块（代码 / 数学 / 指令 / MDX / Frontmatter）时用块自身的落点，
    // 普通正文行才用「段首 ↑ → 上一段末 / 段末 ↓ → 下一段首」的边界规则。
    if (
      isBlockLandingLine(view.state, separatorTarget.head) &&
      landing.head !== separatorTarget.head
    ) {
      return { kind: "navigate", selection: landing };
    }
    return { kind: "navigate", selection: separatorTarget };
  }

  const atom = atoms[0];
  // 目标列沿用原生落点（分隔行跳跃只改落点行，不改用户横向落点）。
  const goalColumn = landing.goalColumn ?? anchor.goalColumn;
  const atomAnchor = EditorSelection.cursor(anchor.head, anchor.assoc, undefined, goalColumn);
  if (!isKeyboardRevealAtom(atom, view.state)) {
    return {
      kind: "select",
      atom,
      selection: forward
        ? EditorSelection.range(atom.fullRange.from, atom.fullRange.to, goalColumn)
        : EditorSelection.range(atom.fullRange.to, atom.fullRange.from, goalColumn),
    };
  }
  return {
    kind: "reveal-source",
    // Native movement may skip the entire widget; its landing side is not the entry side.
    selection: revealedSourceCursor(atom, direction, atomAnchor),
  };
}

function revealedSourceCursor(
  atom: MarkdownRangeRecord,
  direction: "backward" | "forward",
  movement?: SelectionRange,
): SelectionRange {
  if (atom.kind === "image") {
    const minimum = atom.fullRange.from + 1;
    const maximum = atom.fullRange.to - 1;
    const preferred = direction === "forward" ? (atom.contentRange?.from ?? minimum) : maximum;
    const position = Math.max(minimum, Math.min(maximum, preferred));
    return EditorSelection.cursor(position, movement?.assoc, undefined, movement?.goalColumn);
  }
  // 块级源码：落点位于记录内部，让投影立即回显，不停在相邻合成行。
  const minimum = atom.fullRange.from + 1;
  const maximum = Math.max(minimum, atom.fullRange.to - 1);
  const position = direction === "forward" ? minimum : maximum;
  return EditorSelection.cursor(position, movement?.assoc, undefined, movement?.goalColumn);
}

function positionIsInside(record: MarkdownRangeRecord, position: number): boolean {
  return position > record.fullRange.from && position < record.fullRange.to;
}

/**
 * 判定一次纵向视觉移动是否"进入/跨过"某个投影 atom（表格/图片/分割线）。
 * 表格是整块 block widget：从上方一行向下移动时，CM6 的视觉落点可能
 * 直接落在 widget 之后（moved.head > fullRange.to），此时同样视为命中，
 * 保证 ArrowDown 与 ArrowUp 行为对称（进入即原子选中整表）。
 */
function verticalMoveHitsAtom(
  record: MarkdownRangeRecord,
  range: SelectionRange,
  moved: SelectionRange,
  direction: "backward" | "forward",
): boolean {
  if (positionIsInside(record, range.head)) {
    return false;
  }
  if (direction === "forward") {
    return range.head < record.fullRange.from && moved.head >= record.fullRange.from;
  }
  return range.head > record.fullRange.to && moved.head <= record.fullRange.to;
}

function exactlySelectedAtom(state: EditorState, range: SelectionRange): SelectableAtom | null {
  if (range.empty) {
    return null;
  }
  const atom = state
    .field(markdownRangeIndexField)
    .records.find(
      (record): record is SelectableAtom =>
        isSelectableAtom(record, state) &&
        record.fullRange.from === range.from &&
        record.fullRange.to === range.to,
    );
  return atom ?? null;
}

function selectableAtomById(state: EditorState, recordId: string): SelectableAtom | null {
  const record = state.field(markdownRangeIndexField).get(recordId);
  return record && isSelectableAtom(record, state) ? record : null;
}

function isSelectableAtom(record: MarkdownRangeRecord, state: EditorState): boolean {
  return (
    record.parserCoverage === "complete" &&
    ((record.editPolicy === "atom-delete" &&
      (record.kind === "image" || record.kind === "thematic-break")) ||
      (hasWysiwygProjectionFeature(state, "default-atoms") &&
        isDefaultAtomRecord(record) &&
        hasCurrentSourceFingerprint(record, state)) ||
      (hasWysiwygProjectionFeature(state, "tables") &&
        record.kind === "table" &&
        record.renderPolicy === "table-widget") ||
      (hasWysiwygProjectionFeature(state, "html") &&
        record.kind === "html" &&
        record.renderPolicy === "html-widget") ||
      (hasWysiwygProjectionFeature(state, "mdx") &&
        record.kind === "mdx-jsx" &&
        record.renderPolicy === "mdx-widget"))
  );
}

function isKeyboardRevealAtom(record: MarkdownRangeRecord, state: EditorState): boolean {
  if (record.renderPolicy === "directive-panel") return true;
  // HTML 与表格/图片一致：方向键只原子选中整块。源码由双击、编辑按钮或 Mod-Enter 进入。
  if (record.kind === "html") {
    return false;
  }
  // 表格始终显示网格并在单元格内编辑，Arrow 进入时原子选中整表（不回显源码）。
  return isSelectableAtom(record, state) && record.interactionPolicy === "reveal-source";
}

function isKeyboardProjectedAtom(record: MarkdownRangeRecord, state: EditorState): boolean {
  if (record.renderPolicy === "directive-panel") {
    // A whole-block plugin widget may be skipped by CM6's native visual movement
    // after boundary normalization. Reveal it through the same navigation owner.
    let projected = false;
    state
      .field(wysiwygProjectionField, false)
      ?.layoutDecorations.between(record.fullRange.from, record.fullRange.to, (from, to, value) => {
        if (
          from === record.fullRange.from &&
          to >= record.fullRange.to &&
          value.spec.block &&
          value.spec.widget
        )
          projected = true;
      });
    return projected;
  }
  if (!isSelectableAtom(record, state)) {
    return false;
  }
  if (record.kind === "image") {
    return hasWysiwygProjectionFeature(state, "images");
  }
  if (record.kind === "thematic-break") {
    return hasWysiwygProjectionFeature(state, "thematic-breaks");
  }
  if (record.kind === "table") {
    return hasWysiwygProjectionFeature(state, "tables");
  }
  if (record.kind === "html") {
    return hasWysiwygProjectionFeature(state, "html");
  }
  if (record.kind === "mdx-jsx") {
    return hasWysiwygProjectionFeature(state, "mdx");
  }
  return true;
}

function isDeletableAtom(record: SelectableAtom): record is DeletableAtom {
  return (
    (record.editPolicy === "atom-delete" &&
      (record.kind === "image" || record.kind === "thematic-break")) ||
    (record.kind === "table" &&
      record.renderPolicy === "table-widget" &&
      record.editPolicy === "structured") ||
    (record.kind === "html" && record.renderPolicy === "html-widget") ||
    (record.kind === "mdx-jsx" &&
      record.renderPolicy === "mdx-widget" &&
      record.editPolicy === "structured")
  );
}

function deduplicateAtoms(atoms: readonly DeletableAtom[]): readonly DeletableAtom[] {
  return [...new Map(atoms.map((atom) => [atom.id, atom])).values()];
}

function atomDeletionChanges(
  atoms: readonly DeletableAtom[],
): readonly { readonly from: number; readonly to: number }[] {
  const changes: { from: number; to: number }[] = [];
  for (const atom of atoms) {
    const change = { from: atom.fullRange.from, to: atom.fullRange.to };
    const index = changes.findIndex((existing) => existing.from < change.from);
    changes.splice(index === -1 ? changes.length : index, 0, change);
  }
  return changes;
}

function guarded(command: StateCommand): StateCommand {
  return (target) => {
    const projection = target.state.field(wysiwygProjectionField, false);
    if (!projection) {
      return command(target);
    }
    return projection.mode === "wysiwyg" && projection.compositionGuardRanges.length === 0
      ? command(target)
      : false;
  };
}
