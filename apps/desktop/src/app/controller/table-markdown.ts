const MAX_TABLE_DIMENSION = 100;
const EMPTY_TABLE_CELL = "   ";

function validDimension(size: number): boolean {
  return Number.isInteger(size) && size >= 1 && size <= MAX_TABLE_DIMENSION;
}

function headerCell(label: string): string {
  if (label === "") return EMPTY_TABLE_CELL;
  // Header labels are Markdown source. Keep already escaped pipes intact and
  // add one backslash only when the full preceding run has even length.
  return label
    .trim()
    .replace(/[\r\n]+/gu, " ")
    .replace(/(?<!\\)(\\*)\|/gu, (match, slashes: string) =>
      slashes.length % 2 === 0 ? `\\${match}` : match,
    );
}

function row(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

/** Desktop table dimensions count the header as the first row. */
export function createTableMarkdown(
  columns: number,
  rows: number,
  headers?: readonly string[],
): string | null {
  if (!validDimension(columns) || !validDimension(rows)) return null;
  if (
    headers !== undefined &&
    (!Array.isArray(headers) ||
      headers.length > columns ||
      headers.some((label) => typeof label !== "string"))
  )
    return null;

  const header = row(
    Array.from({ length: columns }, (_, index) => headerCell(headers?.[index] ?? "")),
  );
  const delimiter = row(Array<string>(columns).fill("---"));
  const body = row(Array<string>(columns).fill(EMPTY_TABLE_CELL));
  return [header, delimiter, ...Array<string>(rows - 1).fill(body)].join("\n");
}
