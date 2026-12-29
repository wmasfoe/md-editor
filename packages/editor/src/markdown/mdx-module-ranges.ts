import type { Parser } from "@lezer/common";

const MODULE_START = /^[ \t]*(?:(?:import|export)(?=[\s{*]|\/[*/])|import(?=['"]))/u;
const MODULE_LINE = new RegExp(MODULE_START.source, "mu");

export function hasMdxModuleStart(source: string, acrossLines = false): boolean {
  return (acrossLines ? MODULE_LINE : MODULE_START).test(source);
}

function inspectModulePrefix(
  parser: Parser,
  source: string,
  recoverBoundary = true,
): number | null {
  let to = 0;
  for (let node = parser.parse(source).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === "LineComment" || node.name === "BlockComment") {
      if (to) to = node.to;
      continue;
    }
    if (node.name !== "ImportDeclaration" && node.name !== "ExportDeclaration") break;
    let hasError = false;
    let boundary = -1;
    node.cursor().iterate((child) => {
      if (child.type.isError) hasError = true;
      // JavaScript can consume an adjacent Markdown Callout as a comparison. The
      // grammar gives us the operator position without searching literals or comments.
      if (
        recoverBoundary &&
        boundary < 0 &&
        child.name === "CompareOp" &&
        /^<Callout(?=[\s/>])/u.test(source.slice(child.from)) &&
        /[;\n\r][ \t]*$/u.test(source.slice(0, child.from))
      ) {
        boundary = child.from;
      }
    });
    if (boundary >= 0) {
      const prefix = source.slice(0, boundary);
      const end = inspectModulePrefix(parser, prefix, false);
      // Confirm the exact prefix makes a complete declaration before trusting the split.
      if (end !== null && prefix.slice(end).trim() === "") return end;
    }
    if (hasError) return null;
    to = node.to;
  }
  return to || null;
}

/** Resolve module declarations using the installed JSX grammar without evaluating their contents. */
export function findMdxModuleEnd(
  parser: Parser,
  source: string,
  from: number,
  paragraphEnd: number,
): number {
  // A multiline declaration can span provisional Markdown blocks. Parse the suffix
  // if the paragraph alone does not contain a complete declaration.
  const end =
    inspectModulePrefix(parser, source.slice(from, paragraphEnd)) ??
    inspectModulePrefix(parser, source.slice(from));
  return end === null ? source.length : from + end;
}
