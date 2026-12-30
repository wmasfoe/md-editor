import { expect, test } from "@playwright/test";
import type * as LinkUpdateStoreModule from "../src/app/stores/link-update-store";
import type { LinkUpdateConnectInput } from "../src/app/stores/link-update-store";
import type { LinkUpdatePlan } from "../src/app/references/link-update-plan";
import type * as ReferenceExtractionModule from "../src/app/references/reference-extraction";
import type * as EditorRuntimeModule from "../src/app/runtime/editor-runtime";
import { openFullApp } from "./editor-e2e-helpers";

test("undo keeps a locked same-content document intact after the recorded path redirects", async ({
  page,
}) => {
  await openFullApp(page);
  const root = "/fixtures";
  const a = `${root}/a.md`;
  const b = `${root}/b.md`;
  const alias = `${root}/alias.md`;
  const before = "[destination](before.md)";
  const after = "[destination](after.md)";
  await page.evaluate(
    async (fixture) => {
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({ [fixture.a]: fixture.before, [fixture.b]: fixture.after });
      await app.openFixture(fixture.b);
    },
    { a, b, before, after },
  );
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "锁定编辑" }).click();
  await expect(page.locator(".cm-content")).toHaveAttribute("aria-readonly", "true");

  // Fail the first real lazy import and let the next apply request fetch it again.
  await page.route("**/src/app/stores/link-update-runtime.ts", (route) => route.abort(), {
    times: 1,
  });
  const result = await page.evaluate(
    async (fixture) => {
      const modulePath = "/src/app/stores/link-update-store.ts";
      const { connectLinkUpdate, useLinkUpdateStore } = (await import(
        modulePath
      )) as typeof LinkUpdateStoreModule;
      const extractingPath = "/src/app/references/reference-extraction.ts";
      const { extractReferenceSource } = (await import(
        extractingPath
      )) as typeof ReferenceExtractionModule;
      const runtimePath = "/src/app/runtime/editor-runtime.ts";
      const { documentEditLock } = (await import(runtimePath)) as typeof EditorRuntimeModule;
      const extract = extractReferenceSource(fixture.before);
      const edits: LinkUpdatePlan["edits"] = [
        {
          sourcePath: fixture.alias,
          kind: extract.references[0]!.kind,
          occurrence: extract.occurrences[0]!,
          targetRange: extract.references[0]!.targetRange,
          rawTarget: "before.md",
          newRawTarget: "after.md",
          oldAbsolute: `${fixture.root}/before.md`,
          newAbsolute: `${fixture.root}/after.md`,
          line: 1,
        },
      ];
      const disk = new Map([
        [fixture.a, { markdown: fixture.before, identity: "a-before" }],
        [fixture.b, { markdown: fixture.after, identity: "b-locked" }],
      ]);
      const requests: { path: string; sourcePath?: string; identity?: string }[] = [];
      const changed: string[] = [];
      const lockAtIndexRegistration: boolean[] = [];
      let redirected = false;
      const indexStore: LinkUpdateConnectInput["indexStore"] = {
        subscribe: () => () => {},
        getState: () => ({
          workspaceRoot: fixture.root,
          status: "ready",
          scanGeneration: 1,
          treeRevision: 1,
          scanTreeRevision: 1,
          documents: [],
          start: async () => {},
          waitForReadyAfter: async () => true,
        }),
      };
      connectLinkUpdate({
        indexStore,
        fileService: {} as LinkUpdateConnectInput["fileService"],
        getWorkspaceRoot: () => fixture.root,
        readClosedDocument: async (path) => {
          const canonical = path === fixture.alias ? fixture.a : path;
          const file = disk.get(canonical)!;
          return { path: canonical, ...file, version: file.markdown };
        },
        writeClosedDocuments: async ([edit]) => {
          const payload = edit!;
          requests.push({
            path: payload.path,
            sourcePath: payload.sourcePath,
            identity: payload.expectedIdentity,
          });
          const actual = redirected ? fixture.b : fixture.a;
          const file = disk.get(actual)!;
          if (
            actual !== payload.path ||
            file.identity !== payload.expectedIdentity ||
            file.markdown !== payload.expectedVersion
          ) {
            return {
              applied: [],
              failure: { path: payload.path, phase: "conflict", code: "target-changed" },
              rollback: null,
            };
          }
          const output = { markdown: payload.markdown, identity: "a-after" };
          disk.set(fixture.a, output);
          return {
            applied: [{ path: fixture.a, identity: output.identity, version: output.markdown }],
            failure: null,
            rollback: null,
          };
        },
        markDocumentsChanged: (paths) => {
          changed.push(...paths);
          lockAtIndexRegistration.push(
            documentEditLock.setLocked({ filePath: fixture.a, documentGeneration: 1 }, true),
          );
        },
      });
      useLinkUpdateStore.setState({
        mergedPlan: {
          mapping: {
            kind: "file",
            from: `${fixture.root}/before.md`,
            to: `${fixture.root}/after.md`,
          },
          documentCount: 1,
          edits,
        },
      });
      const plan = useLinkUpdateStore.getState().mergedPlan;
      const failedApply = await useLinkUpdateStore.getState().applyPlan();
      const keptPlan = useLinkUpdateStore.getState().mergedPlan === plan;
      const writesAfterFailure = requests.length;
      const { applyPlan } = useLinkUpdateStore.getState();
      const [applied, concurrentApply] = await Promise.all([applyPlan(), applyPlan()]);
      const canUndoBefore = useLinkUpdateStore.getState().canUndo;
      redirected = true;
      const undone = await useLinkUpdateStore.getState().undoLast();
      return {
        failedApply,
        keptPlan,
        writesAfterFailure,
        applied,
        concurrentApply,
        canUndoBefore,
        undone,
        requests,
        changed,
        lockAtIndexRegistration,
        canUndoAfter: useLinkUpdateStore.getState().canUndo,
        other: disk.get(fixture.b),
        locked: documentEditLock.fileSignal(fixture.b).aborted,
      };
    },
    { root, a, b, alias, before, after },
  );

  expect(result.failedApply).toBeNull();
  expect(result.keptPlan).toBe(true);
  expect(result.writesAfterFailure).toBe(0);
  expect(result.applied?.fixed).toBe(1);
  expect(result.concurrentApply).toBeNull();
  expect(result.canUndoBefore).toBe(true);
  expect(result.undone).toMatchObject({ restored: [], conflicts: [a], failed: [] });
  expect(result.canUndoAfter).toBe(false);
  expect(result.requests).toEqual([
    { path: a, sourcePath: alias, identity: "a-before" },
    { path: a, identity: "a-after" },
    { path: a, identity: "a-after" },
  ]);
  expect(result.changed).toEqual([a]);
  expect(result.lockAtIndexRegistration).toEqual([false]);
  expect(result.other).toEqual({ markdown: after, identity: "b-locked" });
  expect(result.locked).toBe(true);
});
