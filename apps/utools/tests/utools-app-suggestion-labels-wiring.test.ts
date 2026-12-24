/**
 * uTools 端建议标签接线守护：UtoolsApp 必须把 i18n 标签经 `suggestionLabels`
 * 传给 AppEditor，否则视口提示会静默回退到库内英文默认文案。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const utoolsAppSource = readFileSync(
  new URL("../src/components/UtoolsApp.tsx", import.meta.url),
  "utf8",
);

describe("uTools suggestion labels wiring", () => {
  it("passes localized suggestion labels into AppEditor", () => {
    expect(utoolsAppSource).toContain('from "@md-editor/i18n"');
    expect(utoolsAppSource).toContain("createUtoolsSuggestionLabels(t)");
    expect(utoolsAppSource).toContain("suggestionLabels={suggestionLabels}");
  });
});
