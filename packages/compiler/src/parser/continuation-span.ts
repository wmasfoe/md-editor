import {
  Lexer,
  Tokenizer,
  type Marked,
  type MarkedOptions,
  type Token,
  type TokensList,
} from "marked";

/** 某一行在原始视图中的精确起点；null 表示该行无可用来源（合成/不可逆转换）。 */
export type ContinuationLineOrigin = {
  readonly viewLine: number;
  readonly startCol: number;
} | null;

export interface TokenLocation {
  readonly raw: readonly ContinuationLineOrigin[];
  readonly text?: readonly ContinuationLineOrigin[];
}

interface LexFrame {
  readonly input: string;
  readonly lines: readonly string[];
  readonly lineStarts: readonly number[];
  readonly tokens: Token[];
  offset: number;
  lineOrigins: (ContinuationLineOrigin | null)[] | null;
  resolved: boolean;
}

interface TokenizerCall {
  readonly frame: LexFrame;
  readonly startLine: number;
  readonly startColumn: number;
  readonly children: LexFrame[];
}

/** marked 块级词法器在 blockTokens 中分发的全部块 tokenizer 方法。 */
const BLOCK_TOKENIZER_METHODS = [
  "space",
  "code",
  "fences",
  "heading",
  "hr",
  "blockquote",
  "list",
  "html",
  "def",
  "table",
  "lheading",
  "paragraph",
  "text",
] as const;

function computeLineStarts(input: string): number[] {
  const starts = [0];
  for (let index = 0; index < input.length; index += 1) {
    if (input[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function linePositionAt(frame: LexFrame, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, frame.input.length));
  let low = 0;
  let high = frame.lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const start = frame.lineStarts[mid]!;
    const nextStart = frame.lineStarts[mid + 1] ?? frame.input.length + 1;
    if (clamped < start) {
      high = mid - 1;
    } else if (clamped >= nextStart) {
      low = mid + 1;
    } else {
      return { line: mid, column: clamped - start };
    }
  }
  return { line: frame.lines.length - 1, column: 0 };
}

/**
 * 词法期间的源行位置追踪器。
 *
 * marked token 只带 raw/text 字符串、不带 offset，而且嵌套容器会剥掉前缀后重新
 * 词法化。这里包装 lexer：记录每个块 token 在所属 frame 输入中的起始 offset
 * （由 tokenizer 调用与 marked 相同的 raw.length 推进模型确定），并把每个容器
 * 子 frame 的行映射到父 frame 的源行/列。词法结束后再把位置映射固化到 token 上。
 */
class SpanTracker {
  readonly frames: LexFrame[] = [];
  readonly calls: TokenizerCall[] = [];
  readonly tokenCalls = new WeakMap<Token, TokenizerCall>();
  readonly rootInitialOrigins: readonly ContinuationLineOrigin[] | null;
  rootFrame: LexFrame | null = null;

  constructor(rootInitialOrigins: readonly ContinuationLineOrigin[] | null) {
    this.rootInitialOrigins = rootInitialOrigins;
  }

  openFrame(input: string, tokens: Token[], parentCall: TokenizerCall | null): LexFrame {
    const frame: LexFrame = {
      input,
      lines: input.split("\n"),
      lineStarts: computeLineStarts(input),
      tokens,
      offset: 0,
      lineOrigins: null,
      resolved: false,
    };
    if (parentCall) {
      parentCall.children.push(frame);
    } else {
      this.rootFrame = frame;
      frame.lineOrigins = frame.lines.map((_, index) => this.rootInitialOrigins?.[index] ?? null);
    }
    return frame;
  }

  beginCall(): TokenizerCall | null {
    const frame = this.frames.at(-1);
    if (!frame) return null;
    const active = this.calls.at(-1);
    // marked 在 blockquote/list 内部会直接递归 this.blockquote(...)/this.list(...)；
    // 这类内部调用不是 blockTokens 的独立 token 消费，交给最外层调用统一推进 offset。
    if (active && active.frame === frame) return null;
    const position = linePositionAt(frame, frame.offset);
    const call: TokenizerCall = {
      frame,
      startLine: position.line,
      startColumn: position.column,
      children: [],
    };
    this.calls.push(call);
    return call;
  }

  completeCall(call: TokenizerCall, token: Token): void {
    this.popCall(call);
    call.frame.offset += token.raw.length;
    this.tokenCalls.set(token, call);
  }

  cancelCall(call: TokenizerCall): void {
    this.popCall(call);
  }

  private popCall(call: TokenizerCall): void {
    if (this.calls.at(-1) === call) {
      this.calls.pop();
      return;
    }
    const index = this.calls.lastIndexOf(call);
    if (index >= 0) this.calls.splice(index, 1);
  }
}

class SpanLexer extends Lexer {
  private readonly tracker: SpanTracker;

  constructor(options: MarkedOptions, tracker: SpanTracker) {
    super(options);
    this.tracker = tracker;
  }

  override blockTokens(src: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[];
  override blockTokens(
    src: string,
    tokens?: TokensList,
    lastParagraphClipped?: boolean,
  ): TokensList;
  override blockTokens(src: string, tokens: Token[] = [], lastParagraphClipped?: boolean): Token[] {
    const call = this.tracker.calls.at(-1) ?? null;
    const frame = this.tracker.openFrame(src, tokens, call);
    this.tracker.frames.push(frame);
    try {
      return super.blockTokens(src, tokens, lastParagraphClipped);
    } finally {
      this.tracker.frames.pop();
    }
  }
}

function wrapBlockExtensions(
  extensions: MarkedOptions["extensions"],
  tracker: SpanTracker,
): MarkedOptions["extensions"] {
  if (!extensions?.block) return extensions;
  const block = extensions.block.map(
    (tokenizer) =>
      function (this: { lexer: Lexer }, src: string, tokens: TokensList | Token[]) {
        const call = tracker.beginCall();
        if (!call) return tokenizer.call(this, src, tokens);
        try {
          const token = tokenizer.call(this, src, tokens) as Token | undefined;
          if (token && typeof token.raw === "string") {
            tracker.completeCall(call, token);
          } else {
            tracker.cancelCall(call);
          }
          return token;
        } catch (error) {
          tracker.cancelCall(call);
          throw error;
        }
      },
  );
  return { ...extensions, block };
}

function installBlockTokenizerWrappers(
  baseTokenizer: NonNullable<MarkedOptions["tokenizer"]>,
  tracker: SpanTracker,
): () => void {
  const restores: (() => void)[] = [];
  const target = baseTokenizer as unknown as Record<string, unknown>;
  for (const name of BLOCK_TOKENIZER_METHODS) {
    const original = target[name];
    if (typeof original !== "function") continue;
    const method = original as (this: unknown, ...args: unknown[]) => Token | undefined;
    const ownDescriptor = Object.getOwnPropertyDescriptor(target, name);
    const wrapped = function (this: unknown, ...args: unknown[]): Token | undefined {
      const call = tracker.beginCall();
      if (!call) return method.apply(this, args);
      try {
        const token = method.apply(this, args) as Token | undefined;
        if (token && typeof token.raw === "string") {
          tracker.completeCall(call, token);
        } else {
          tracker.cancelCall(call);
        }
        return token;
      } catch (error) {
        tracker.cancelCall(call);
        throw error;
      }
    };
    Object.defineProperty(target, name, {
      value: wrapped,
      configurable: true,
      writable: true,
      enumerable: true,
    });
    restores.push(() => {
      if (ownDescriptor) {
        Object.defineProperty(target, name, ownDescriptor);
      } else {
        delete target[name];
      }
    });
  }
  return () => {
    for (let index = restores.length - 1; index >= 0; index -= 1) restores[index]!();
  };
}

function shiftOrigin(origin: ContinuationLineOrigin, offset: number): ContinuationLineOrigin {
  return origin ? { viewLine: origin.viewLine, startCol: origin.startCol + offset } : null;
}

function originForChildLine(
  parent: LexFrame,
  parentLineIndex: number,
  childLine: string,
): ContinuationLineOrigin {
  const base = parent.lineOrigins?.[parentLineIndex] ?? null;
  if (!base) return null;
  const parentLine = parent.lines[parentLineIndex];
  if (parentLine === undefined || !parentLine.endsWith(childLine)) return null;
  // 容器只剥掉行首前缀：用后缀关系得到偏移；若遇到不可逆展开（如 tab 展开）则不猜测。
  return shiftOrigin(base, parentLine.length - childLine.length);
}

function originsForRawAt(
  frame: LexFrame,
  raw: string,
  startLine: number,
  startColumn: number,
): (ContinuationLineOrigin | null)[] {
  const lines = raw.split("\n");
  const origins = lines.map(() => null as ContinuationLineOrigin | null);
  const sourceLineCount = raw.endsWith("\n") ? lines.length - 1 : lines.length;
  for (let index = 0; index < sourceLineCount; index += 1) {
    let origin = frame.lineOrigins?.[startLine + index] ?? null;
    if (index === 0 && origin && startColumn > 0) {
      origin = shiftOrigin(origin, startColumn);
    }
    origins[index] = origin;
  }
  return origins;
}

function resolveBlockquote(
  tracker: SpanTracker,
  call: TokenizerCall,
  token: Token,
  locations: WeakMap<Token, TokenLocation>,
): void {
  const frame = call.frame;
  let cursor = call.startLine;
  const textOrigins: ContinuationLineOrigin[] = [];
  for (const child of call.children) {
    child.lineOrigins = child.lines.map((childLine, index) =>
      originForChildLine(frame, cursor + index, childLine),
    );
    textOrigins.push(...child.lineOrigins);
    cursor += child.lines.length;
  }
  locations.set(token, {
    raw: originsForRawAt(frame, token.raw, call.startLine, call.startColumn),
    text: textOrigins,
  });
  for (const child of call.children) resolveFrame(tracker, child, locations);
}

function resolveList(
  tracker: SpanTracker,
  call: TokenizerCall,
  token: Token,
  locations: WeakMap<Token, TokenLocation>,
): void {
  const frame = call.frame;
  const list = token as { items: Token[] };
  locations.set(token, {
    raw: originsForRawAt(frame, token.raw, call.startLine, call.startColumn),
  });
  let cursor = call.startLine;
  for (let itemIndex = 0; itemIndex < list.items.length; itemIndex += 1) {
    const item = list.items[itemIndex] as Token & { text: string; task?: boolean };
    const childFrame = call.children[itemIndex];
    const rawLines = item.raw.split("\n");
    const trailingNewline = item.raw.endsWith("\n");
    const logicalCount = trailingNewline ? rawLines.length - 1 : rawLines.length;
    const rawOrigins = rawLines.map((_, index) => {
      if (index >= logicalCount) return null;
      let origin = frame.lineOrigins?.[cursor + index] ?? null;
      if (index === 0 && origin && call.startColumn > 0) {
        origin = shiftOrigin(origin, call.startColumn);
      }
      return origin;
    });
    let textOrigins: ContinuationLineOrigin[] | undefined;
    if (childFrame) {
      childFrame.lineOrigins = childFrame.lines.map((childLine, index) => {
        if (index >= logicalCount) return null;
        return originForChildLine(frame, cursor + index, childLine);
      });
      const finalTextLines = item.text.split("\n");
      const baseLines = childFrame.lines;
      if (finalTextLines.length === baseLines.length) {
        textOrigins = childFrame.lineOrigins.map((origin, index) => {
          const baseLine = baseLines[index] ?? "";
          const textLine = finalTextLines[index] ?? "";
          if (!origin) return null;
          if (textLine === baseLine) return origin;
          // 任务项标记在子 frame 词法化之后被 marked 剥掉，仅首行按后缀偏移修正。
          if (index === 0 && item.task && baseLine.endsWith(textLine)) {
            return shiftOrigin(origin, baseLine.length - textLine.length);
          }
          return null;
        });
      }
    }
    locations.set(item, textOrigins ? { raw: rawOrigins, text: textOrigins } : { raw: rawOrigins });
    cursor += logicalCount;
    if (childFrame) resolveFrame(tracker, childFrame, locations);
  }
}

function resolveDirective(
  tracker: SpanTracker,
  call: TokenizerCall,
  token: Token,
  locations: WeakMap<Token, TokenLocation>,
): void {
  const frame = call.frame;
  let cursor = call.startLine + 1;
  for (const child of call.children) {
    child.lineOrigins = child.lines.map((childLine, index) =>
      originForChildLine(frame, cursor + index, childLine),
    );
    cursor += child.lines.length;
    resolveFrame(tracker, child, locations);
  }
  locations.set(token, {
    raw: originsForRawAt(frame, token.raw, call.startLine, call.startColumn),
  });
}

function resolveFrame(
  tracker: SpanTracker,
  frame: LexFrame,
  locations: WeakMap<Token, TokenLocation>,
): void {
  if (frame.resolved) return;
  frame.resolved = true;
  for (const token of frame.tokens) {
    const call = tracker.tokenCalls.get(token);
    if (!call) continue;
    switch (token.type) {
      case "blockquote":
        resolveBlockquote(tracker, call, token, locations);
        break;
      case "list":
        resolveList(tracker, call, token, locations);
        break;
      case "directive_container":
        resolveDirective(tracker, call, token, locations);
        break;
      default:
        break;
    }
  }
}

/**
 * 以源位置追踪的 marked lexer 词法化 source，并把容器 token 的行映射记录到 locations。
 * 可同步重入调用（内部会临时包装 marked 默认 tokenizer 的方法并在结束后恢复）。
 */
export function lexWithTokenSpans(
  marked: Marked,
  source: string,
  origins: readonly ContinuationLineOrigin[],
  locations: WeakMap<Token, TokenLocation>,
): Token[] {
  const tracker = new SpanTracker(origins);
  const baseOptions = marked.defaults;
  const baseTokenizer = baseOptions.tokenizer ?? new Tokenizer(baseOptions);
  const restoreWrappers = installBlockTokenizerWrappers(baseTokenizer, tracker);
  const previousOptions = baseTokenizer.options;
  const previousLexer = baseTokenizer.lexer;
  const previousRules = baseTokenizer.rules;
  try {
    const options: MarkedOptions = {
      ...baseOptions,
      tokenizer: baseTokenizer,
      extensions: wrapBlockExtensions(baseOptions.extensions, tracker),
    };
    const lexer = new SpanLexer(options, tracker);
    const tokens = lexer.lex(source);
    if (tracker.rootFrame) resolveFrame(tracker, tracker.rootFrame, locations);
    return tokens;
  } finally {
    restoreWrappers();
    baseTokenizer.options = previousOptions;
    baseTokenizer.lexer = previousLexer;
    baseTokenizer.rules = previousRules;
  }
}
