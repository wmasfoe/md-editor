const core = { phase: "non-react", requires: ["@md-editor/core"] };
const saveContext = `import { executeDocumentSave, type DocumentState, type DocumentSavePort } from "@md-editor/core";
declare const document: DocumentState;
declare const save: DocumentSavePort;
`;

export const positiveCases = [
  {
    ...core,
    id: "save-explicit-destination-and-host-warning",
    source: `import {
  executeDocumentSave, type DocumentSaveExecution, type DocumentSavePort,
  type DocumentState, type SaveDestination, type SaveWarning,
} from "@md-editor/core";

export async function saveAs(document: DocumentState, save: DocumentSavePort) {
  const result: DocumentSaveExecution = await executeDocumentSave(document, save, { kind: "prompt" });
  return result.settlement;
}

export function saveCurrent(document: DocumentState, path: string, expectedVersion: string, code: string) {
  const destination: SaveDestination = { kind: "current-path", path, expectedVersion };
  const warning: SaveWarning = { code, message: "Host metadata unavailable" };
  const save: DocumentSavePort = () => ({
    status: "succeeded", commit: "committed-with-warning", filePath: path, warnings: [warning],
  });
  return executeDocumentSave(document, save, destination);
}
`,
    // 旧实现会把任何对象当作 forceDialog=true；必须在实际写入端核对目标与正文。
    runtimeSource: `import assert from "node:assert/strict";
import { createDocumentState, executeDocumentSave } from "@md-editor/core";

const path = "/draft.md";
const document = createDocumentState({ markdown: "first\\r\\n", savedMarkdown: "", filePath: path });
const current = { kind: "current-path", path, expectedVersion: "host-v1" };
const warning = { code: "host-metadata-unavailable", message: "Metadata unavailable" };
let submitted;
const pending = executeDocumentSave(document, checkpoint => {
  submitted = checkpoint;
  return { status: "succeeded", commit: "committed-with-warning", filePath: path, warnings: [warning] };
}, current);
assert.deepEqual(submitted.destination, current);
assert.equal(submitted.markdownLf, "first\\n");
document.applyEditorChange("second", { kind: "renderer", clientId: "host", sequence: 1 });
const execution = await pending;
assert.deepEqual(execution.checkpoint, submitted);
assert.deepEqual(execution.outcome.warnings, [warning]);
assert.equal(document.getSnapshot().savedMarkdown, "first\\n");
assert.equal(document.getSnapshot().isDirty, true);

const prompt = { kind: "prompt", suggestedPath: "/copy.md" };
const cancelled = await executeDocumentSave(document, checkpoint => {
  submitted = checkpoint;
  return { status: "cancelled", commit: "not-committed", phase: "dialog", reason: "dialog-cancelled" };
}, prompt);
assert.deepEqual(submitted.destination, prompt);
assert.equal(submitted.markdownLf, "second");
assert.equal(cancelled.outcome.status, "cancelled");
assert.equal(document.getSnapshot().filePath, path);
`,
  },
];

export const negativeCases = [
  {
    ...core,
    id: "save-requires-destination",
    source: saveContext + "executeDocumentSave(document, save);",
    expectedDiagnosticCodes: [2554],
    expectedMessageIncludes: "Expected 3 arguments, but got 2",
  },
  ...["true", "false", "undefined"].map((argument) => ({
    ...core,
    id: `save-rejects-${argument}`,
    source: saveContext + `executeDocumentSave(document, save, ${argument});`,
    expectedDiagnosticCodes: [2345],
    expectedMessageIncludes: "parameter of type 'SaveDestination'",
  })),
  {
    ...core,
    id: "save-current-path-requires-path",
    source: saveContext + 'executeDocumentSave(document, save, { kind: "current-path" });',
    expectedDiagnosticCodes: [2345],
    expectedMessageIncludes: "Property 'path' is missing",
  },
  {
    ...core,
    id: "save-warning-no-fixed-code",
    source: `import type { SaveWarning } from "@md-editor/core";
declare const warning: SaveWarning;
const code: "asset-directory-registration-failed" = warning.code;
`,
    expectedDiagnosticCodes: [2322],
    expectedMessageIncludes: "Type 'string' is not assignable",
  },
  {
    ...core,
    id: "save-warning-rejects-number",
    source: `import type { SaveWarning } from "@md-editor/core";
const code: SaveWarning["code"] = 42;
`,
    expectedDiagnosticCodes: [2322],
    expectedMessageIncludes: "Type 'number' is not assignable to type 'string'",
  },
];
