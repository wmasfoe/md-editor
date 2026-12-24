import { describe, expect, it, vi } from "vitest";
import { dispatchDiagramCommand } from "../../../src/app/controller/diagram-commands";

describe("desktop diagram commands", () => {
  it.each([
    ["insert.mermaid.flowchart", "flowchart"],
    ["insert.mermaid.sequence", "sequence"],
  ])("routes %s to the Mermaid provider", (command, diagramType) => {
    const open = vi.fn(() => true);
    const ports = { openGraphicalCodeBlockEditor: open };
    expect(dispatchDiagramCommand(command, ports)).toBe(true);
    expect(open).toHaveBeenCalledWith({
      providerId: "mermaid.graphical.default-layout",
      target: { kind: "create", diagramType, infoString: "mermaid" },
    });
  });

  it("returns the renderer's refusal for a registered diagram command", () => {
    const open = vi.fn(() => false);
    expect(
      dispatchDiagramCommand("insert.mermaid.flowchart", { openGraphicalCodeBlockEditor: open }),
    ).toBe(false);
    expect(open).toHaveBeenCalledOnce();
  });

  it("leaves unrelated commands to the caller", () => {
    const open = vi.fn(() => true);
    const ports = { openGraphicalCodeBlockEditor: open };
    expect(dispatchDiagramCommand("format.bold", ports)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
