import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { createMermaidGraphicalEditorRequest } from "@md-editor/syntax-plugins";

/** Map desktop command IDs to explicit plugin requests at the host boundary. */
export function dispatchDiagramCommand(
  id: string,
  ports: Pick<CodeMirrorEditorPorts, "openGraphicalCodeBlockEditor">,
): boolean {
  if (id === "insert.mermaid.flowchart" || id === "insert.mermaid.sequence") {
    const diagramType = id === "insert.mermaid.flowchart" ? "flowchart" : "sequence";
    return ports.openGraphicalCodeBlockEditor(createMermaidGraphicalEditorRequest(diagramType));
  }
  return false;
}
