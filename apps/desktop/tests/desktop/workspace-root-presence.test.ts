import { invoke, isTauri } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import { isAuthorizedWorkspaceRootMissing } from "../../src/desktop/workspace-root-presence";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

it("accepts only explicit native missing status for the expected authorized root", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke)
    .mockResolvedValueOnce("unknown")
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce("present")
    .mockResolvedValueOnce("missing");
  const root = "/workspace";
  for (let i = 0; i < 3; i++) expect(await isAuthorizedWorkspaceRootMissing(root)).toBe(false);
  expect(await isAuthorizedWorkspaceRootMissing(root)).toBe(true);
  expect(invoke).toHaveBeenCalledWith("inspect_workspace_root_presence", { expectedRoot: root });
});
