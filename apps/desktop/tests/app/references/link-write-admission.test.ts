import { expect, it } from "vitest";
import { createLinkWriteAdmission } from "../../../src/app/references/link-write-admission";
import { createDocumentEditLock } from "../../../src/app/runtime/document-edit-lock";

it("checks a late canonical alias against the request epoch without rejecting unrelated changes", () => {
  const lock = createDocumentEditLock();
  const admission = createLinkWriteAdmission(lock, ["/ws/alias.md"]);
  const unrelated = { filePath: "/ws/unrelated.md", documentGeneration: 1 };
  const target = { filePath: "/real/target.md", documentGeneration: 1 };
  function lockCycle(snapshot: typeof target) {
    expect(lock.setLocked(snapshot, true)).toBe(true);
    expect(lock.setLocked(snapshot, false)).toBe(true);
  }
  try {
    lockCycle(unrelated);
    const original = admission.forSource("/ws/alias.md")!;
    expect(lock.isCurrentWrite({ path: "/ws/alias.md", signal: original })).toBe(true);
    expect(admission.resolve("/ws/alias.md", target.filePath).changed).toBe(false);
    lockCycle(target);
    expect(admission.resolve("/ws/alias.md", target.filePath)).toMatchObject({ changed: true });
    expect(original.aborted).toBe(false);
  } finally {
    admission.release();
  }
});
