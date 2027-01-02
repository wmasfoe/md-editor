import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));

import { protectedDraftPaths, setDraftProtection } from "../../src/desktop/document-protection";

it("does not restore protection when a dirty registration responds after undo released it", async () => {
  const register = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  native.invoke.mockReturnValueOnce(register.promise).mockReturnValueOnce(release.promise);
  const id = "editor-instance";
  const dirty = setDraftProtection(id, "/fixture.md");
  expect(protectedDraftPaths()).toEqual(["/fixture.md"]);
  const clean = setDraftProtection(id, null);
  expect(native.invoke.mock.calls).toEqual([
    ["set_document_protection", { documentId: id, revision: 1, path: "/fixture.md" }],
    ["set_document_protection", { documentId: id, revision: 2, path: null }],
  ]);
  release.resolve();
  expect(await clean).toBe(true);
  register.resolve();
  expect(await dirty).toBe(false);
  expect(protectedDraftPaths()).toEqual([]);
});
