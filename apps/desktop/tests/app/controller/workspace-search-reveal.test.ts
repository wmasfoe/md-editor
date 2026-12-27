import { describe, expect, it, vi } from "vitest";
import {
  revealSearchMember,
  type RevealTreeMemberResult,
} from "../../../src/app/controller/workspace-search-reveal";

describe("explicitly revealing a search member", () => {
  it("forwards the exact deep tree path and workspace session", async () => {
    const reveal = vi.fn(async () => "revealed" as const);
    const onFailure = vi.fn();
    const signal = new AbortController().signal;
    await revealSearchMember({
      workspaceSession: 7,
      path: "/root/a/b/c.md",
      signal,
      reveal,
      onFailure,
      isCurrent: () => true,
    });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledWith({
      workspaceSession: 7,
      path: "/root/a/b/c.md",
      signal,
    });
    expect(onFailure).not.toHaveBeenCalled();
  });
  it.each(["missing", "stale"] as const)(
    "reports %s only while the intent remains current",
    async (result) => {
      const onFailure = vi.fn();
      await revealSearchMember({
        workspaceSession: 7,
        path: "/root/a.md",
        signal: new AbortController().signal,
        reveal: async () => result,
        onFailure,
        isCurrent: () => true,
      });
      expect(onFailure).toHaveBeenCalledTimes(1);
      expect(onFailure).toHaveBeenCalledWith(result);
    },
  );
  it.each(["cancel", "switch root", "transfer focus"])(
    "ignores a late response after %s",
    async (change) => {
      let resolve!: (result: RevealTreeMemberResult) => void;
      let current = true;
      const controller = new AbortController();
      const onFailure = vi.fn();
      const pending = revealSearchMember({
        workspaceSession: 7,
        path: "/root/a.md",
        signal: controller.signal,
        reveal: () =>
          new Promise((done) => {
            resolve = done;
          }),
        onFailure,
        isCurrent: () => current,
      });
      if (change === "cancel") controller.abort();
      else current = false;
      resolve("missing");
      await pending;
      expect(onFailure).not.toHaveBeenCalled();
    },
  );
});
