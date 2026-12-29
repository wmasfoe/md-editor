import type { SyntaxNode } from "@lezer/common";
import { parser as yamlParser } from "@lezer/yaml";
import type { FrontmatterSourceRange } from "@md-editor/markdown-fidelity";

export interface FrontmatterProperty {
  readonly key: string;
  readonly kind: "string" | "number" | "boolean" | "null";
  readonly value: string;
  readonly from: number;
  readonly to: number;
  readonly source: string;
}

export type FrontmatterPropertyEdit =
  | { readonly status: "invalid" | "stale" | "unchanged" }
  | {
      readonly status: "change";
      readonly change: { readonly from: number; readonly to: number; readonly insert: string };
    };

interface ParsedProperty {
  readonly property: FrontmatterProperty;
  readonly style: "plain" | "single" | "double";
  readonly scalarType: ScalarType;
}

export function readFrontmatterProperties(
  frontmatter: FrontmatterSourceRange,
): readonly FrontmatterProperty[] {
  if (frontmatter.status !== "closed") return [];
  return readProperties(frontmatter.content, frontmatter.contentRange.from).map(
    ({ property }) => property,
  );
}

export function validateFrontmatterPropertyEdit(
  frontmatter: FrontmatterSourceRange,
  property: FrontmatterProperty,
  input: string,
): FrontmatterPropertyEdit {
  if (frontmatter.status !== "closed") return { status: "stale" };
  const offset = frontmatter.contentRange.from;
  const from = property.from - offset;
  const to = property.to - offset;
  const current = readProperties(frontmatter.content, offset).find(
    (item) =>
      item.property.key === property.key &&
      item.property.from === property.from &&
      item.property.to === property.to &&
      item.property.source === property.source,
  );
  if (!current) return { status: "stale" };
  if (input === current.property.value) return { status: "unchanged" };
  if (!isSingleLineText(input)) return { status: "invalid" };

  let insert = input;
  if (current.style === "single") {
    insert = "'" + input.replaceAll("'", "''") + "'";
  } else if (current.style === "double") {
    insert = JSON.stringify(input);
  }

  // Reparse in context so whitespace, comments, escapes and implicit types are validated by YAML.
  // Exact token bounds also rule out input that becomes extra source outside the scalar.
  const candidate = frontmatter.content.slice(0, from) + insert + frontmatter.content.slice(to);
  const next = readProperties(candidate, offset).find((item) => item.property.key === property.key);
  if (
    !next ||
    next.property.from !== property.from ||
    next.property.source !== insert ||
    next.property.value !== input ||
    next.style !== current.style ||
    next.scalarType !== current.scalarType
  ) {
    return { status: "invalid" };
  }
  return { status: "change", change: { from: property.from, to: property.to, insert } };
}

type ScalarType = "string" | "integer" | "float" | "boolean" | "null";
type PlainScalarType = ScalarType | "ambiguous" | "non-finite";
type MappingKey = string | bigint | number | boolean | null;

// YAML's printable source permits TAB, LF, CR and NEL, including inside comments.
const INVALID_YAML_SOURCE = /(?:(?![\t\n\r\u0085])\p{Control}|[\p{Surrogate}\uFFFE\uFFFF])/u;
const MAX_IMPLICIT_KEY_CHARACTERS = 1024;

function readProperties(rawContent: string, offset: number): readonly ParsedProperty[] {
  if (INVALID_YAML_SOURCE.test(rawContent)) return [];
  // A YAML stream may start with a byte-order mark. Keep offsets in the caller's original source.
  const bomLength = rawContent.startsWith("\uFEFF") ? 1 : 0;
  const content = rawContent.slice(bomLength);
  const stream = yamlParser.parse(content).topNode;
  const documents = stream.getChildren("Document");
  if (documents.length !== 1) return [];
  const root = documents[0].getChild("BlockMapping");
  if (!root || !inspectDocument(stream, content)) return [];

  const properties: ParsedProperty[] = [];
  const contentStart = offset + bomLength;
  for (const pair of root.getChildren("Pair")) {
    const keyNode = pair.getChild("Key");
    if (!keyNode) continue;
    const key = readKey(keyNode, content, true);
    const colon = keyNode.nextSibling;
    const scalar = colon?.nextSibling;
    if (
      typeof key !== "string" ||
      !key.trim() ||
      !isSingleLineText(key) ||
      colon?.name !== ":" ||
      !scalar ||
      !/^[\t ]*:[\t ]*$/u.test(content.slice(keyNode.to, scalar.from))
    ) {
      continue;
    }
    // An explicit mapping key starts with '?', even though Lezer keeps it outside the pair.
    const lineStart = lineStartAt(content, keyNode.from);
    if (content.slice(lineStart, keyNode.from).trim()) continue;

    const raw = content.slice(scalar.from, scalar.to);
    const source = scalar.name === "Literal" ? plainTokenSource(raw) : raw;
    if (!source || !isSingleLineText(source)) continue;
    const style =
      scalar.name === "Literal" ? "plain" : source.startsWith("'") ? "single" : "double";
    const scalarType = scalar.name === "Literal" ? plainScalarType(source) : "string";
    if (scalarType === "ambiguous" || scalarType === "non-finite") continue;
    let value = source;
    if (scalar.name !== "Literal") {
      if (scalar.name !== "QuotedLiteral") continue;
      const decoded = decodeQuotedScalar(source);
      if (decoded === null || !isSingleLineText(decoded)) continue;
      value = decoded;
    }
    properties.push({
      property: {
        key,
        kind: scalarType === "integer" || scalarType === "float" ? "number" : scalarType,
        value,
        from: contentStart + scalar.from,
        to: contentStart + scalar.from + source.length,
        source,
      },
      style,
      scalarType,
    });
  }
  return properties;
}

function inspectDocument(stream: SyntaxNode, content: string): boolean {
  // The Lezer grammar handles YAML structure. It intentionally leaves a few semantic
  // checks to applications, including aliases, duplicate keys, and quoted escapes.
  const anchors = new Set<string>();
  const tabIndents = new Set(
    Array.from(
      content.matchAll(/^ *\t[ \t]*(?=[^\r\n \t#])/gmu),
      (match) => match.index + match[0].length,
    ),
  );
  const cursor = stream.cursor();
  do {
    if (cursor.type.isError) return false;
    switch (cursor.name) {
      case "Directive":
      case "DirectiveEnd":
      case "DocEnd":
        return false;
      case "Anchor": {
        const name = content.slice(cursor.from + 1, cursor.to);
        if (!name) return false;
        anchors.add(name);
        break;
      }
      case "Alias":
        if (!anchors.has(content.slice(cursor.from + 1, cursor.to))) return false;
        break;
      case "Comment":
        if (cursor.from > 0 && !/[ \t\r\n]/u.test(content[cursor.from - 1])) return false;
        break;
      case "QuotedLiteral":
        if (
          decodeQuotedScalar(content.slice(cursor.from, cursor.to)) === null ||
          !hasValidFlowContinuation(cursor.node, content)
        ) {
          return false;
        }
        break;
      case "Literal":
        if (!hasValidPlainContinuation(cursor.node, content)) return false;
        break;
      case "Pair":
        if (
          cursor.node.parent?.name === "BlockMapping" &&
          (tabIndents.has(cursor.from) || !hasValidBlockPair(cursor.node, content))
        ) {
          return false;
        }
        break;
      case "-":
        // Tabs may separate tokens, but they cannot indent a block collection entry.
        if (tabIndents.has(cursor.from) && cursor.node.parent?.name === "BlockSequence")
          return false;
        break;
      case "Tagged":
        if (!hasValidTaggedTimestamp(cursor.node, content)) return false;
        break;
      case "BlockMapping": {
        const node = cursor.node;
        if (!hasUniqueKeys(node, content, node.parent?.name === "Document")) {
          return false;
        }
        break;
      }
      case "FlowMapping":
        if (!hasUniqueKeys(cursor.node, content, false)) return false;
        if (!hasValidFlowContinuation(cursor.node, content)) return false;
        break;
      case "FlowSequence":
        if (!hasValidFlowContinuation(cursor.node, content)) return false;
        break;
    }
  } while (cursor.next());
  return true;
}

function hasValidTaggedTimestamp(node: SyntaxNode, content: string): boolean {
  const tag = node.getChild("Tag");
  if (!tag) return false;
  const tagText = content.slice(tag.from, tag.to);
  if (tagText !== "!!timestamp" && tagText !== "!<tag:yaml.org,2002:timestamp>") return true;

  // Lezer recognizes the tag without validating its scalar. Verify the timestamp's shape.
  const value = tag.nextSibling;
  if (!value) return false;
  const source = content.slice(value.from, value.to);
  const decoded = value.name === "QuotedLiteral" ? decodeQuotedScalar(source) : source;
  return decoded !== null && YAML_TIMESTAMP.test(decoded);
}

function hasUniqueKeys(mapping: SyntaxNode, content: string, topLevel: boolean): boolean {
  const keys = new Set<MappingKey>();
  for (const pair of mapping.getChildren("Pair")) {
    const keyNode = pair.getChild("Key");
    if (keyNode && !hasValidKeyLength(pair, keyNode, content)) return false;
    const key = keyNode ? readKey(keyNode, content, topLevel) : topLevel ? undefined : null;
    // Alias and complex keys are outside the subset whose uniqueness we can prove.
    if (key === undefined || (topLevel && key === "<<")) return false;
    // Set equality also catches the float tag's equivalent NaN spellings.
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

function hasValidKeyLength(pair: SyntaxNode, key: SyntaxNode, content: string): boolean {
  if (previousNonComment(pair)?.name === "?") return true;
  const colon = pair.getChild(":");
  if (!colon) return true;
  // The limit counts Unicode characters before ':', including any separating whitespace.
  const length = colon.from - key.from;
  if (length <= MAX_IMPLICIT_KEY_CHARACTERS) return true;
  return (
    length <= MAX_IMPLICIT_KEY_CHARACTERS * 2 &&
    Array.from(content.slice(key.from, colon.from)).length <= MAX_IMPLICIT_KEY_CHARACTERS
  );
}

function readKey(keyNode: SyntaxNode, content: string, topLevel: boolean): MappingKey | undefined {
  const key = keyNode.firstChild;
  if (!key) return topLevel ? undefined : null;
  if (key.nextSibling) return undefined;
  const source = content.slice(key.from, key.to);
  if (/[\r\n]/u.test(source)) return undefined;
  if (key.name === "QuotedLiteral") return decodeQuotedScalar(source) ?? undefined;
  if (key.name !== "Literal") return undefined;
  if (topLevel) return plainScalarType(source) === "string" ? source : undefined;
  switch (coreScalarType(source)) {
    case "integer":
      return BigInt(source);
    case "float":
      return Number(source);
    case "boolean":
      return /^[Tt]/u.test(source);
    case "null":
      return null;
    case "non-finite":
      if (/^[-+]?\.inf$/iu.test(source)) return source.startsWith("-") ? -Infinity : Infinity;
      return /^\.nan$/iu.test(source) ? NaN : Number(source);
    default:
      return source;
  }
}

function hasValidBlockPair(pair: SyntaxNode, content: string): boolean {
  const previous = previousNonComment(pair);
  const question = previous?.name === "?" ? previous : null;
  const pairStart = question?.from ?? pair.from;
  const pairLine = lineStartAt(content, pairStart);
  const indent = pairStart - pairLine;
  const keyLine = lineStartAt(content, pair.from);
  if (question && keyLine !== pairLine && pair.from - keyLine <= indent) return false;

  const colon = pair.getChild(":");
  if (!colon) return question !== null;
  const colonLine = lineStartAt(content, colon.from);
  if (!question && colonLine !== pairLine) return false;

  let value = colon.nextSibling;
  while (value) {
    if (value.name === "Comment") {
      value = value.nextSibling;
      continue;
    }
    const valueStart =
      value.name === "BlockMapping" ? (value.firstChild?.from ?? value.from) : value.from;
    const valueLine = lineStartAt(content, valueStart);
    const blockSequence = value.name === "BlockSequence";
    // A block sequence can align with its containing key. Other multiline values must be indented.
    if (valueLine !== colonLine) {
      const indentation = content.slice(valueLine, valueStart).match(/^ */u)?.[0].length ?? 0;
      if (blockSequence ? indentation < indent : indentation <= indent) return false;
    } else if (blockSequence || value.name === "BlockMapping") {
      return false;
    }

    if (value.name !== "Tagged" && value.name !== "Anchored") break;
    value = value.firstChild?.nextSibling ?? null;
  }

  return true;
}

function previousNonComment(node: SyntaxNode): SyntaxNode | null {
  let previous = node.prevSibling;
  while (previous?.name === "Comment") previous = previous.prevSibling;
  return previous;
}

function blockValueIndicator(node: SyntaxNode): SyntaxNode | null {
  let owner = node.parent;
  while (owner?.name === "Tagged" || owner?.name === "Anchored") owner = owner.parent;
  if (owner?.name === "Pair" && owner.parent?.name === "BlockMapping") {
    const previous = previousNonComment(owner);
    return previous?.name === "?" ? previous : owner;
  }
  if (owner?.name === "Item" && owner.parent?.name === "BlockSequence") {
    return previousNonComment(owner);
  }
  return null;
}

function hasValidPlainContinuation(node: SyntaxNode, content: string): boolean {
  const source = content.slice(node.from, node.to);
  if (!source.includes("\n")) return true;
  const indicator = blockValueIndicator(node);
  if (!indicator) return true;
  const indent = indicator.from - lineStartAt(content, indicator.from);
  const lines = source.split(/\r?\n/u);
  // Lezer can fold a tab-indented block entry or a tab-separated comment into a plain token.
  return lines.every((line, index) => {
    if (/[ \t]#/u.test(line)) return false;
    if (index === 0 || !line.trim()) return true;
    const spaces = line.match(/^ */u)?.[0].length ?? 0;
    return spaces > indent && line[spaces] !== "\t";
  });
}

function hasValidFlowContinuation(node: SyntaxNode, content: string): boolean {
  // Nested flow nodes share the outer flow's block indentation and are checked with it.
  const indicator = blockValueIndicator(node);
  if (!indicator) return true;
  const indent = indicator.from - lineStartAt(content, indicator.from);
  let lineEnd = content.indexOf("\n", node.from);
  while (lineEnd >= 0 && lineEnd + 1 < node.to) {
    const lineStart = lineEnd + 1;
    let start = lineStart;
    while (content[start] === " ") start++;
    const spaces = start - lineStart;
    if (spaces <= indent) {
      while (content[start] === "\t" || content[start] === " ") start++;
      if (content[start] !== "\n" && content[start] !== "\r") {
        const token = node.resolve(start, 1);
        // Only actual comment and closing delimiter tokens can align with the parent.
        const closing = token.name === "]" || token.name === "}";
        if (token.name !== "Comment" && (!closing || spaces < indent)) return false;
      }
    }
    lineEnd = content.indexOf("\n", lineStart);
  }
  return true;
}

function lineStartAt(content: string, position: number): number {
  return content.lastIndexOf("\n", position - 1) + 1;
}

function plainTokenSource(raw: string): string {
  if (/[\r\n]/u.test(raw)) return raw;
  // Lezer includes a tab-separated inline comment in the plain token's range.
  const comment = raw.search(/[ \t]#/u);
  let to = comment < 0 ? raw.length : comment;
  while (to > 0 && (raw[to - 1] === " " || raw[to - 1] === "\t")) to--;
  return raw.slice(0, to);
}

function plainScalarType(source: string): PlainScalarType {
  const core = coreScalarType(source);
  // YAML 1.1 treats leading-zero integers as octal. A zero-padded digit from 0 to 7
  // has the same value in both schemas. Any other padded decimal can resolve differently.
  if (
    /^0o[0-7]+$/u.test(source) ||
    (/^[-+]?0\d+$/u.test(source) && !/^[-+]?0+[0-7]?$/u.test(source))
  )
    return "ambiguous";
  // PyYAML's YAML 1.1 resolver requires a decimal point and an explicit exponent sign.
  // It also accepts a leading decimal point only when the mantissa has no sign.
  if (core === "float" && !/^(?:[-+]?\d+\.\d*|\.\d+)(?:[eE][-+]\d+)?$/u.test(source)) {
    return "ambiguous";
  }
  if (core !== "string") return core;
  // Some YAML 1.1 readers resolve these plain tokens differently. Leave them in source.
  if (
    /^(?:[Yy]|[Nn]|[Yy]es|YES|[Nn]o|NO|[Oo]n|ON|[Oo]ff|OFF|<<)$/u.test(source) ||
    /^[-+]?(?:0b[01_]+|0x[\da-fA-F_]+)$/u.test(source) ||
    /^[-+]?(?:\d[\d_]*|\d[\d_]*\.[\d_]*|\.[\d_]*|(?:\d[\d_]*)?(?:\.[\d_]*)?[eE][-+]?\d+)$/u.test(
      source,
    ) ||
    /^[-+]?\d[\d_]*(?::[0-5]?\d)+(?:\.[\d_]*)?$/u.test(source) ||
    YAML_TIMESTAMP.test(source)
  ) {
    return "ambiguous";
  }
  return "string";
}

const YAML_TIMESTAMP =
  /^\d{4}-\d{1,2}-\d{1,2}(?:(?:[tT]|[ \t]+)\d{1,2}:\d{1,2}:\d{1,2}(?:\.\d+)?(?:[ \t]*(?:Z|[-+][012]?\d(?::\d{2})?))?)?$/u;

function coreScalarType(source: string): Exclude<PlainScalarType, "ambiguous"> {
  // Resolve YAML 1.2 core scalar types. Integers remain source text, even beyond JS precision.
  if (/^(?:~|null|Null|NULL)$/u.test(source)) return "null";
  if (/^(?:true|True|TRUE|false|False|FALSE)$/u.test(source)) return "boolean";
  if (/^(?:[-+]?\d+|0x[\da-fA-F]+|0o[0-7]+)$/u.test(source)) return "integer";
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/u.test(source)) {
    return Number.isFinite(Number(source)) ? "float" : "non-finite";
  }
  if (/^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/u.test(source)) return "non-finite";

  return "string";
}

const DOUBLE_QUOTE_ESCAPES = new Map([
  ["0", "\0"],
  ["a", "\x07"],
  ["b", "\b"],
  ["t", "\t"],
  ["\t", "\t"],
  ["n", "\n"],
  ["v", "\v"],
  ["f", "\f"],
  ["r", "\r"],
  ["e", "\x1b"],
  [" ", " "],
  ['"', '"'],
  ["/", "/"],
  ["\\", "\\"],
  ["N", "\u0085"],
  ["_", "\u00a0"],
  ["L", "\u2028"],
  ["P", "\u2029"],
  ["\n", ""],
  ["\r\n", ""],
]);

function decodeQuotedScalar(source: string): string | null {
  const quote = source[0];
  if (source.length < 2 || source.at(-1) !== quote) return null;
  const body = source.slice(1, -1);
  if (quote === "'") {
    return body.replaceAll("''", "").includes("'") ? null : body.replaceAll("''", "'");
  }
  if (quote !== '"') return null;

  let valid = true;
  const decoded = body.replace(
    /"|\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|\r\n|[\s\S]?)/gu,
    (_token, escape?: string) => {
      if (escape !== undefined) {
        const character = DOUBLE_QUOTE_ESCAPES.get(escape);
        if (character !== undefined) return character;
        if (escape.length > 2) {
          const codePoint = Number.parseInt(escape.slice(1), 16);
          if (codePoint <= 0x10ffff) return String.fromCodePoint(codePoint);
        }
      }
      valid = false;
      return "";
    },
  );
  return valid ? decoded : null;
}

function isSingleLineText(text: string): boolean {
  return !/[\p{Control}\p{Surrogate}\u2028\u2029\uFFFE\uFFFF]/u.test(text);
}
