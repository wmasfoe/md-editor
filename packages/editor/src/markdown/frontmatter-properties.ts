import type { FrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import { isMap, isScalar, parseDocument, Scalar, visit, type Node } from "yaml";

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
  readonly style: Scalar.PLAIN | Scalar.QUOTE_SINGLE | Scalar.QUOTE_DOUBLE;
  readonly scalarType: "string" | "bigint" | "number" | "boolean" | "null";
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
  if (current.style === Scalar.QUOTE_SINGLE) {
    insert = "'" + input.replaceAll("'", "''") + "'";
  } else if (current.style === Scalar.QUOTE_DOUBLE) {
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

function readProperties(content: string, offset: number): readonly ParsedProperty[] {
  try {
    return collectProperties(content, offset);
  } catch (error) {
    // Documents with extreme YAML nesting can exceed the parser or visitor stack.
    if (error instanceof RangeError) return [];
    throw error;
  }
}

function collectProperties(content: string, offset: number): readonly ParsedProperty[] {
  // BigInts keep integers distinct from floats and let the user edit large integers verbatim.
  const yaml = parseDocument(content, {
    compat: "yaml-1.1",
    intAsBigInt: true,
    prettyErrors: false,
  });
  const root = yaml.contents;
  if (yaml.errors.length || !isMap(root) || root.flow || root.tag || root.anchor) return [];
  if (yaml.directives.yaml.explicit || yaml.directives.docStart || yaml.directives.docEnd)
    return [];
  if (hasUnresolvedAlias(root)) return [];

  const warningStarts = new Set(yaml.warnings.map((warning) => warning.pos[0]));
  const properties: ParsedProperty[] = [];
  for (const { key, value } of root.items) {
    // An alias, merge, or non-string key can make the top-level target ambiguous.
    if (!isScalar(key) || typeof key.value !== "string" || key.value === "<<") return [];
    if (!key.range || key.tag || key.anchor || warningStarts.has(key.range[0])) return [];
    if (!key.value.trim() || !isSingleLineText(key.value) || !isScalar(value) || !value.range) {
      continue;
    }
    const [from, to] = value.range;
    if (from === to || value.tag || value.anchor || warningStarts.has(from)) continue;

    const style = value.type;
    if (style !== Scalar.PLAIN && style !== Scalar.QUOTE_SINGLE && style !== Scalar.QUOTE_DOUBLE) {
      continue;
    }
    // Only implicit key/value pairs on the same physical line are editable.
    if (!/^[\t ]*:[\t ]*$/u.test(content.slice(key.range[1], from))) continue;
    const lineStart = content.lastIndexOf("\n", key.range[0] - 1) + 1;
    if (content.slice(lineStart, key.range[0]).trim() !== "") continue;

    const source = content.slice(from, to);
    const scalar = value.value;
    const scalarType = scalar === null ? "null" : typeof scalar;
    if (
      scalarType !== "string" &&
      scalarType !== "bigint" &&
      scalarType !== "number" &&
      scalarType !== "boolean" &&
      scalarType !== "null"
    ) {
      continue;
    }
    if (typeof scalar === "number" && !Number.isFinite(scalar)) continue;
    const input = typeof scalar === "string" ? scalar : source;
    if (!isSingleLineText(source) || !isSingleLineText(input)) continue;

    properties.push({
      property: {
        key: key.value,
        kind: scalarType === "bigint" ? "number" : scalarType,
        value: input,
        from: from + offset,
        to: to + offset,
        source,
      },
      style,
      scalarType,
    });
  }
  return properties;
}

function isSingleLineText(text: string): boolean {
  return !/[\p{Control}\p{Surrogate}\u2028\u2029\uFFFE\uFFFF]/u.test(text);
}

function hasUnresolvedAlias(root: Node): boolean {
  const anchors = new Set<string>();
  let unresolved = false;
  visit(root, {
    Value(_key, node) {
      if (node.anchor) anchors.add(node.anchor);
    },
    Alias(_key, node) {
      if (!anchors.has(node.source)) {
        unresolved = true;
        return visit.BREAK;
      }
    },
  });
  return unresolved;
}
