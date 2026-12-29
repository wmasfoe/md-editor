import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const documentActionsSource = readFileSync(
  new URL("../src/app/controller/useDocumentActionsController.ts", import.meta.url),
  "utf8",
);
const desktopControllerSource = readFileSync(
  new URL("../src/app/controller/useDesktopEditorController.ts", import.meta.url),
  "utf8",
);
const linkNavigationSource = readFileSync(
  new URL("../src/app/controller/use-wysiwyg-link-navigation.ts", import.meta.url),
  "utf8",
);
const desktopEditorSource = readFileSync(
  new URL("../src/components/DesktopCodeMirrorEditor.tsx", import.meta.url),
  "utf8",
);
const runtimeSource = readFileSync(
  new URL("../src/app/runtime/editor-runtime.ts", import.meta.url),
  "utf8",
);
const windowGuardsSource = readFileSync(
  new URL("../src/app/events/window-guards.ts", import.meta.url),
  "utf8",
);
const settingsPageSource = readFileSync(
  new URL("../src/components/SettingsDialog.tsx", import.meta.url),
  "utf8",
);
const documentStoreSource = readFileSync(
  new URL("../src/app/document-store.ts", import.meta.url),
  "utf8",
);
const documentUiStoreSource = readFileSync(
  new URL("../src/app/stores/document-ui-store.ts", import.meta.url),
  "utf8",
);

describe("desktop document controller boundaries", () => {
  it("routes open, recent, tree, folder, and linked Markdown through guarded replacement", () => {
    const part = (start: string, end: string) => {
      const from = documentActionsSource.indexOf(start);
      return documentActionsSource.slice(from, documentActionsSource.indexOf(end, from));
    };
    const open = part("const openDocument =", "const openRecentFile =");
    expect(open).toContain("navigateWorkspace(");
    expect(open).toContain("fileService.openDocument()");
    const recent = part("const openRecentFile =", "const openRecentDocument =");
    expect(recent).toContain("navigateWorkspace(");
    expect(recent).toContain("fileService.openDocumentAtPath(filePath)");
    expect(recent).toContain("sourcePath: filePath");
    const folder = part("const openFolder =", "const openWorkspaceDocumentAtPath =");
    expect(folder).toContain("navigateWorkspace(");
    expect(folder).toContain("fileService.openDocumentAtPath(candidatePath)");
    expect(folder).toContain("sourcePath = candidatePath");
    const tree = part("const openDocumentFromTree =", "  return {");
    expect(tree).toContain("openWorkspaceDocumentAtPath(filePath)");
    expect(desktopControllerSource).toContain("useWysiwygLinkNavigation({");
    expect(linkNavigationSource).toContain("openWorkspaceDocumentAtPath(linked.path, { intent })");
    expect(documentActionsSource).toContain("applicationWorkspaceOperations.commitNavigation");
    const commit = part("const committed = commitNavigation", "if (committed)");
    expect(commit).toMatch(
      /commitNavigation\(\s*\(\) =>\s*canLand\(\) &&\s*commitWorkspaceNavigation\(/u,
    );
    expect(commit).toContain("if (!loaded.document) return startBlankDocument()");
    expect(commit).toContain("replaceDocument(loaded.document)");
    expect(commit).toContain('result.status === "applied" || result.status === "noop"');
    expect(documentActionsSource).toContain("onOpenedSource?.(loaded.sourcePath");
    expect(documentActionsSource).toMatch(
      /if \(!document \|\| windowOperations\.isSaving\(\)\) \{[\s\S]{0,120}return undefined;\s*\}[\s\S]{0,120}runtime\.document\.replaceDocument/u,
    );
  });

  it("keeps same-document programmatic edits renderer-first and removes revision side channels", () => {
    const externalEditBlock = documentActionsSource.slice(
      documentActionsSource.indexOf("const applyProgrammaticMarkdown"),
      documentActionsSource.indexOf("const switchMode"),
    );
    expect(externalEditBlock).toContain("access.ports.applyExternalEdit({");
    expect(externalEditBlock).not.toContain("replaceDocument(");
    expect(externalEditBlock).not.toContain("updateMarkdown(");

    const controllerGraph = `${documentActionsSource}\n${desktopControllerSource}`;
    for (const retiredSideChannel of [
      "setEditorRevision",
      "editorRevision",
      "documentRevision",
      "markSaved(",
      "updateSavedBaseline(",
      "runtime.document.setMode(",
    ]) {
      expect(controllerGraph).not.toContain(retiredSideChannel);
    }
  });

  it("activates core formatting/search features and keeps image paste/drop out of controller", () => {
    expect(runtimeSource).toContain("createMarkdownFormattingFeature");
    expect(runtimeSource).toContain("createEditorSearchFeature");
    expect(runtimeSource).toContain("createHostCommandsFeature");
    expect(desktopControllerSource).not.toContain("dispatchEditorFormattingCommand");
    expect(desktopControllerSource).not.toContain('id.startsWith("format.")');
    expect(desktopControllerSource).not.toContain('id.startsWith("insert.mermaid.")');
    expect(desktopControllerSource).not.toContain("bindPasteImageListener");
    expect(desktopControllerSource).not.toContain("bindDropImageListener");
  });

  it("routes close and update relaunch paths through persistence-aware discard protection", () => {
    expect(windowGuardsSource.match(/isDiscardProtectionRequired\(/gu)).toHaveLength(2);
    expect(desktopControllerSource).toContain("if (!isDiscardProtectionRequired(current))");
    expect(settingsPageSource).not.toContain("relaunchUpdate");
    // 设置页的「安装并重启」必须回到编辑器控制器（内嵌页走 onApplyUpdate，独立窗口走 apply 命令），
    // 由它统一做未保存文档确认。
    expect(settingsPageSource).toContain("ctrl.installUpdate(onApplyUpdate)");
  });

  it("does not expose snapshot-only document mutation helpers from production stores", () => {
    const storeGraph = `${documentStoreSource}\n${documentUiStoreSource}`;
    for (const retiredMutation of [
      "updateDocumentMarkdown",
      "markDocumentSaved",
      "updateDocumentSavedBaseline",
      "setDocumentMode",
      "commitMarkdown",
      "runtime.document.updateMarkdown(",
      "runtime.document.markSaved(",
      "runtime.document.updateSavedBaseline(",
      "runtime.document.setMode(",
    ]) {
      expect(storeGraph).not.toContain(retiredMutation);
    }
  });

  it("invokes flushPendingEdits before mode switch, document save, and command dispatch", () => {
    // switchMode must flush pending edits inside try block
    expect(documentActionsSource).toMatch(
      /const switchMode = useCallback\([\s\S]{0,400}access\.ports\.flushPendingEdits\?\.[\s\S]{0,100}switchEditorModeSafely/u,
    );

    // Admission precedes widget flushing, and the flushed draft enters the save checkpoint.
    const save = documentActionsSource.slice(
      documentActionsSource.indexOf("const runSave = useCallback"),
      documentActionsSource.indexOf("const ensureDiscardAllowed"),
    );
    expect(save).toMatch(
      /if \(!admission\)[\s\S]+access\.ports\.flushPendingEdits\?\.[\s\S]+executeDocumentSave/u,
    );

    // dispatchCommand must flush pending edits before dispatching runtime commands
    expect(desktopControllerSource).toMatch(
      /const dispatchCommand = useCallback\([\s\S]{0,250}access\.ports\.flushPendingEdits\?\.[\s\S]{0,120}runtime\.commands\.dispatch/u,
    );
  });

  it("commandActions 的依赖表包含 settings 与 snapshot（宿主命令处理器不能拿旧值）", () => {
    // 行为用例证明不了这件事：控制器里其余依赖每次渲染都会变，useMemo 无论如何都会重算。
    // 所以直接盯依赖表本身 —— 少一项就意味着某个处理器会拿旧设置/旧快照跑。
    const slice = desktopControllerSource.slice(
      desktopControllerSource.indexOf("const commandActions = useMemo"),
      desktopControllerSource.indexOf("const getCommandContext = useCallback"),
    );
    expect(slice, "commandActions 的 useMemo 片段没找到").not.toBe("");
    const deps = slice.slice(slice.lastIndexOf("\n    ["));
    for (const dependency of ["settings", "snapshot", "showToast", "getRendererPorts"]) {
      expect(deps, `commandActions 依赖表缺少 ${dependency}`).toContain(`${dependency},`);
    }
  });

  it("guards mode switch against concurrent re-entrancy and aborts in-flight AI continuation", () => {
    const switchModeSlice = documentActionsSource.slice(
      documentActionsSource.indexOf("const switchMode = useCallback"),
      documentActionsSource.indexOf("const replaceDocument = useCallback"),
    );

    // Re-entrancy guard
    expect(switchModeSlice).toContain("if (isSwitchingModeRef.current)");
    expect(switchModeSlice).toContain("isSwitchingModeRef.current = true;");
    expect(switchModeSlice).toContain("isSwitchingModeRef.current = false;");

    // Active AI continuation abort on mode transition
    expect(desktopEditorSource).toMatch(
      /if \(event\.transition\.kind === "mode"\) \{[\s\S]{0,300}abortControllerRef\.current\.abort\(\);/u,
    );
  });
});
