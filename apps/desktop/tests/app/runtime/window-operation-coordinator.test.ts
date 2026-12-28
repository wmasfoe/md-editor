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
});
