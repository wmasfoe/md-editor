import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveGrammarDismissal } from "../components/showcase-ai-samples";

describe("showcase grammar dismissal flow", () => {
  it("syncs the host grammar index to the remaining active item after rejection", () => {
    expect(resolveGrammarDismissal({ activeIndex: 1 }, 3)).toEqual({
      grammarIndex: 1,
      enterContinuation: false,
    });
    expect(resolveGrammarDismissal({ activeIndex: 2 }, 3)).toEqual({
      grammarIndex: 2,
      enterContinuation: false,
    });
    expect(resolveGrammarDismissal({}, 3)).toEqual({
      grammarIndex: 0,
      enterContinuation: false,
    });
  });

  it("marks all grammar items consumed and enters continuation when the queue clears", () => {
    expect(resolveGrammarDismissal(null, 3)).toEqual({
      grammarIndex: 3,
      enterContinuation: true,
    });
    expect(resolveGrammarDismissal(undefined, 3)).toEqual({
      grammarIndex: 3,
      enterContinuation: true,
    });
  });

  it("wires handleDismiss to sync grammarIndexRef and restore phase 2 on queue exhaustion", () => {
    const source = readFileSync(
      new URL("../components/ai-showcase-editor.tsx", import.meta.url),
      "utf8",
    );
    const start = source.indexOf("const handleDismiss = useCallback");
    const end = source.indexOf("const handleRetrigger = useCallback");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const dismissBlock = source.slice(start, end);
    expect(dismissBlock).toContain(
      "resolveGrammarDismissal(current, activeData.grammarItems.length)",
    );
    expect(dismissBlock).toContain("grammarIndexRef.current = dismissal.grammarIndex;");
    expect(dismissBlock).toContain("startPhase2(activePorts, false);");
    // 驳回只淘汰失效关联，绝不推进/清空到“已采纳”语义的 tracker。
    expect(dismissBlock).toContain("trackerRef.current.retain(");
    expect(dismissBlock).not.toContain("trackerRef.current.replace(");
    expect(dismissBlock).not.toContain("trackerRef.current.take(");
  });
});
