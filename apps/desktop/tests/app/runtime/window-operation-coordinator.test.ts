import { describe, expect, it } from "vitest";
import { createWindowOperationCoordinator } from "../../../src/app/runtime/window-operation-coordinator";

describe("window operation admission", () => {
  it("rejects stale sessions and reentry, then releases after a thrown commit", () => {
    let session = 2;
    const admission = createWindowOperationCoordinator(() => session);
    expect(admission.tryAcquireNavigationCommit(1)).toBeNull();
    expect(() => {
      const release = admission.tryAcquireNavigationCommit(2)!;
      try {
        expect(admission.tryAcquireNavigationCommit(2)).toBeNull();
        expect(admission.tryAcquireWrite(["/work/a.md"])).toBeNull();
        expect(admission.tryAcquireExclusive()).toBeNull();
        throw new Error("injected failure");
      } finally {
        release();
        release();
      }
    }).toThrow("injected failure");
    session++;
    expect(admission.tryAcquireNavigationCommit(2)).toBeNull();
    expect(admission.tryAcquireNavigationCommit(3)).toBeTypeOf("function");
  });

  it("excludes prompted saves and navigation in both directions and compares write targets by identity", () => {
    const admission = createWindowOperationCoordinator(() => 1);
    const release = admission.tryAcquireWrite(["C:/Notes/A.md"])!;
    expect(admission.tryAcquireWrite(["c:\\notes\\a.md"])).toBeNull();
    const independent = admission.tryAcquireWrite(["C:/Notes/B.md"])!;
    expect(independent).toBeTypeOf("function");
    expect(admission.tryAcquireExclusive()).toBeNull();
    expect(admission.tryAcquireNavigationCommit(1)).toBeNull();
    release();
    independent();
    const finishSave = admission.tryAcquireExclusive()!;
    expect(admission.tryAcquireWrite(["/work/a.md"])).toBeNull();
    expect(admission.tryAcquireSettlement()).toBeNull();
    finishSave();
    const settle = admission.tryAcquireSettlement()!;
    expect(admission.tryAcquireNavigationCommit(1)).toBeNull();
    expect(admission.tryAcquireExclusive()).toBeNull();
    settle();
    expect(admission.tryAcquireExclusive()).toBeTypeOf("function");
  });

  it("shares a save batch only within its generation and holds other writes until every receipt settles", async () => {
    const admission = createWindowOperationCoordinator(() => 1);
    const endWrite = admission.tryAcquireWrite(["/work/other.md"])!;
    expect(admission.tryAcquireSave(2)).toBeNull();
    endWrite();
    const first = admission.tryAcquireSave(2)!;
    const second = admission.tryAcquireSave(2)!;
    expect(second.batchId).toBe(first.batchId);
    expect(admission.tryAcquireSave(3)).toBeNull();
    expect(admission.tryAcquireWrite(["/work/other.md"])).toBeNull();
    expect(admission.tryAcquireNavigationCommit(1)).toBeNull();
    expect(admission.tryAcquireSettlement()).toBeNull();
    let idle = false;
    const whenIdle = admission.whenIdle().then(() => (idle = true));
    first.release();
    first.release();
    await Promise.resolve();
    expect(idle).toBe(false);
    expect(admission.isWriting("/work/other.md")).toBe(true);
    second.release();
    await whenIdle;
    const next = admission.tryAcquireSave(3)!;
    expect(next.batchId).not.toBe(first.batchId);
    next.release();
  });
});
