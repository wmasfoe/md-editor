import { beforeEach, describe, expect, it, vi } from "vitest";

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(async () => undefined),
  render: vi.fn(async () => ({ svg: "<svg/>" })),
}));

vi.mock("mermaid", () => ({ default: mermaidMock }));

import { runMermaidOperation } from "../../src/mermaid/mermaid-loader.ts";

describe("mermaid dark theme wiring", () => {
  beforeEach(() => {
    mermaidMock.initialize.mockClear();
  });

  it("passes the dark edge-label background variable into mermaid.initialize", async () => {
    await runMermaidOperation(true, (mermaid) => mermaid.parse("flowchart LR\n A-->B"));

    expect(mermaidMock.initialize).toHaveBeenCalledTimes(1);
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        theme: "dark",
        themeVariables: { edgeLabelBackground: "#4a4a4a" },
      }),
    );
  });

  it("resets to the default theme without dark overrides for light renders", async () => {
    await runMermaidOperation(false, (mermaid) => mermaid.parse("flowchart LR\n A-->B"));

    const config = mermaidMock.initialize.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(config.theme).toBe("default");
    expect(config.themeVariables).toBeUndefined();
  });
});
