// Browser module loaded by Vite only. The Web tree currently has no directory
// rename input, so exercise the session boundary without pretending it was a UI action.
import { createDocumentState } from "@md-editor/core";
import { WebFileSystem } from "../src/lib/web-file-system";
import { WebDocumentSession } from "../src/lib/web-document-session";

export async function moveParent() {
  const doc = createDocumentState({ markdown: "" });
  const session = new WebDocumentSession(doc, new WebFileSystem());
  if (!(await session.open({ kind: "folder" }))) throw new Error("Folder did not open");
  doc.applyEditorChange("Edited child", { kind: "renderer", clientId: "race", sequence: 1 });
  const errors: string[] = [];
  try {
    await session.rename("/Root/sub", "moved");
    await session.save();
  } catch (error) {
    errors.push(String(error));
  }
  const { markdown, filePath, isDirty } = doc.getSnapshot();
  return { markdown, filePath, isDirty, errors };
}
