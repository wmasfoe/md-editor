import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { MarkdownCommand } from "./contracts.ts";

// Native command names stay stable. Markdown syntax and history belong to the editor.
const FORMATTING_COMMANDS = {
  bold: "format.bold",
  italic: "format.italic",
  strikethrough: "format.strikethrough",
  inlineCode: "format.inlineCode",
  h1: "format.heading1",
  h2: "format.heading2",
  h3: "format.heading3",
  bulletList: "format.bulletList",
  orderedList: "format.orderedList",
  taskList: "format.taskList",
  quote: "format.blockquote",
  codeBlock: "format.codeBlock",
} satisfies Record<Exclude<MarkdownCommand, "undo" | "redo">, string>;

export function applyMobileFormatting(
  ports: Pick<CodeMirrorEditorPorts, "executeFormatting" | "undo" | "redo">,
  command: MarkdownCommand,
): boolean {
  if (command === "undo") return ports.undo();
  if (command === "redo") return ports.redo();
  const editorCommand = FORMATTING_COMMANDS[command];
  return typeof editorCommand === "string" && ports.executeFormatting(editorCommand);
}
