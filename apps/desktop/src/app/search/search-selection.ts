/** Read text only after rejecting empty or oversized selections. Offsets are UTF-16. */
export function eligibleSearchSelection(
  anchor: number,
  head: number,
  readText: (from: number, to: number) => string,
): string | null {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  if (to - from < 1 || to - from > 128) return null;
  const text = readText(from, to);
  return /[\r\n\u2028\u2029]/u.test(text) || !text.trim() ? null : text;
}
