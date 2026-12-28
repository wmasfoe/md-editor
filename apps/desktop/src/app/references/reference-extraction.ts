import { extractMarkdownReferences, type MarkdownReference } from "@md-editor/editor";
import { normalizeLineEndings } from "@md-editor/shared";

/** Identifies an occurrence even when edits move it to another line. */
export interface ReferenceOccurrence {
  readonly key: string;
  readonly ordinal: number;
  readonly count: number;
  readonly retryShape?: string;
  readonly retryShapeCount?: number;
  readonly retryTarget?: string;
}

export interface ReferenceExtraction {
  readonly references: readonly MarkdownReference[];
  readonly lines: readonly number[];
  readonly occurrences: readonly ReferenceOccurrence[];
}

/** Use UTF-16 length so CJK documents cross the same threshold in the editor and scanner. */
export const LARGE_REFERENCE_DOCUMENT_CHARS = 64 * 1024;

export function extractReferenceSource(
  markdown: string,
  extract = extractMarkdownReferences,
): ReferenceExtraction {
  const references = extract(markdown);
  const lines: number[] = [];
  const counts = new Map<string, number>();
  const shapes = new Map<string, number>();
  let line = 1;
  let cursor = 0;
  const positions = references.map((reference) => {
    const { from, to } = reference.sourceRange;
    while (cursor < from) {
      const code = markdown.charCodeAt(cursor);
      cursor += 1;
      if (code === 13 || (code === 10 && markdown.charCodeAt(cursor - 2) !== 13)) line += 1;
    }
    lines.push(line);
    // Keep raw ranges for disk edits. Only occurrence identity is independent of line endings.
    const key = JSON.stringify([
      reference.kind,
      normalizeLineEndings(reference.rawTarget),
      normalizeLineEndings(markdown.slice(from, to)),
    ]);
    const ordinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, ordinal);
    const range = reference.targetRange;
    const retryShape =
      range.from >= from && range.to <= to
        ? JSON.stringify([
            reference.kind,
            markdown.slice(from, range.from),
            markdown.slice(range.to, to),
          ])
        : undefined;
    if (retryShape !== undefined) shapes.set(retryShape, (shapes.get(retryShape) ?? 0) + 1);
    return {
      key,
      ordinal,
      ...(retryShape !== undefined
        ? { retryShape, retryTarget: markdown.slice(range.from, range.to) }
        : {}),
    };
  });
  const occurrences = positions.map((position) => ({
    ...position,
    count: counts.get(position.key)!,
    ...(position.retryShape !== undefined
      ? { retryShapeCount: shapes.get(position.retryShape) }
      : {}),
  }));
  return { references, lines, occurrences };
}

/** Store a digest rather than retaining indexed document bodies for a future retry. */
export function referenceRetryDigest(markdown: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return Promise.resolve(null);
  const bytes = new Uint16Array(markdown.length);
  for (let index = 0; index < markdown.length; index++) bytes[index] = markdown.charCodeAt(index);
  return subtle.digest("SHA-256", bytes).then(
    (buffer) =>
      Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    () => null,
  );
}
