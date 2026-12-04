import { describe, expect, it, vi } from "vitest";
import type { CodeMirrorEditorPorts, CjkTypographyPlan } from "@md-editor/editor";
import {
  cjkTypographyNoticeKey,
  confirmCjkTypographyPreview,
  isCjkTypographyPlanFresh,
  requestCjkTypographyPreview,
  type CjkTypographyDocumentState,
} from "../../../src/app/typography/cjk-typography";

function createPlan(overrides: Partial<CjkTypographyPlan> = {}): CjkTypographyPlan {
  const original = "中文English";
  return {
    documentGeneration: 3,
    contentRevision: 7,
    documentLength: 40,
    documentFingerprint: "deadbeef",
    target: { from: 10, to: 10 + original.length },
    original,
    updated: "中文 English",
    edits: [{ from: 12, to: 12, source: "", insert: " ", kind: "han-latin-space" }],
    spacingCount: 1,
    punctuationCount: 0,
    ...overrides,
  };
}

function createDocumentState(
  overrides: Partial<CjkTypographyDocumentState> = {},
): CjkTypographyDocumentState {
  return {
    documentGeneration: 3,
    contentRevision: 7,
    selection: { from: 10, to: 19, text: "中文English" },
    ...overrides,
  };
}

function createPorts(overrides: Partial<CodeMirrorEditorPorts>): CodeMirrorEditorPorts {
  return overrides as unknown as CodeMirrorEditorPorts;
}

const PLANNED_PORTS = createPorts({
  planCjkTypography: () => ({ status: "planned", plan: createPlan() }),
});

describe("requestCjkTypographyPreview", () => {
  it("reports a missing editor instead of pretending there is a plan", () => {
    expect(requestCjkTypographyPreview(null)).toEqual({
      kind: "notice",
      notice: "editor-unavailable",
    });
  });

  it("forwards every non-ready port status to a distinct host notice", () => {
    expect(
      requestCjkTypographyPreview(
        createPorts({ planCjkTypography: () => ({ status: "no-selection" }) }),
      ),
    ).toEqual({ kind: "notice", notice: "no-selection" });
    expect(
      requestCjkTypographyPreview(
        createPorts({ planCjkTypography: () => ({ status: "coverage-incomplete" }) }),
      ),
    ).toEqual({ kind: "notice", notice: "coverage-incomplete" });
    expect(
      requestCjkTypographyPreview(
        createPorts({ planCjkTypography: () => ({ status: "no-changes" }) }),
      ),
    ).toEqual({ kind: "notice", notice: "no-changes" });
    expect(
      requestCjkTypographyPreview(
        createPorts({ planCjkTypography: () => ({ status: "unavailable" }) }),
      ),
    ).toEqual({ kind: "notice", notice: "editor-unavailable" });
    expect(
      requestCjkTypographyPreview(
        createPorts({ planCjkTypography: () => ({ status: "composing" }) }),
      ),
    ).toEqual({ kind: "notice", notice: "composing" });
  });

  it("returns the editor plan so the dialog can render its diff", () => {
    expect(requestCjkTypographyPreview(PLANNED_PORTS)).toMatchObject({
      kind: "ready",
      plan: { original: "中文English", updated: "中文 English" },
    });
  });
});

describe("CJK typography preview freshness", () => {
  it("accepts an unchanged document and selection", () => {
    expect(isCjkTypographyPlanFresh(createPlan(), createDocumentState())).toBe(true);
  });

  it("rejects a preview whose document version moved on", () => {
    expect(
      isCjkTypographyPlanFresh(
        createPlan(),
        createDocumentState({ documentGeneration: 4, contentRevision: 8 }),
      ),
    ).toBe(false);
  });

  it("rejects a preview when the selection range changed", () => {
    expect(
      isCjkTypographyPlanFresh(
        createPlan(),
        createDocumentState({ selection: { from: 10, to: 18, text: "中文Englis" } }),
      ),
    ).toBe(false);
  });

  it("rejects a preview when the selected original text changed", () => {
    expect(
      isCjkTypographyPlanFresh(
        createPlan(),
        createDocumentState({ selection: { from: 10, to: 19, text: "中文Englisy" } }),
      ),
    ).toBe(false);
  });

  it("rejects a preview when the selection is no longer readable", () => {
    expect(isCjkTypographyPlanFresh(createPlan(), createDocumentState({ selection: null }))).toBe(
      false,
    );
  });
});

describe("confirmCjkTypographyPreview", () => {
  it("applies the approved plan exactly once through the editor port", () => {
    const plan = createPlan();
    const apply = vi.fn(() => ({ status: "applied" as const, appliedCount: plan.edits.length }));
    const ports = createPorts({ applyCjkTypographyPlan: apply });

    expect(confirmCjkTypographyPreview(ports, plan, createDocumentState())).toEqual({
      kind: "applied",
      appliedCount: 1,
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(plan);
  });

  it("refuses to apply a stale preview and never touches the document", () => {
    const apply = vi.fn(() => ({ status: "applied" as const, appliedCount: 1 }));
    const ports = createPorts({ applyCjkTypographyPlan: apply });

    expect(
      confirmCjkTypographyPreview(
        ports,
        createPlan(),
        createDocumentState({ documentGeneration: 9, contentRevision: 9 }),
      ),
    ).toEqual({ kind: "notice", notice: "stale" });
    expect(apply).not.toHaveBeenCalled();
  });

  it("surfaces the renderer's own stale rejection (state moved after the host check)", () => {
    const ports = createPorts({
      applyCjkTypographyPlan: () => ({ status: "stale", reason: "selection" }),
    });

    expect(confirmCjkTypographyPreview(ports, createPlan(), createDocumentState())).toEqual({
      kind: "notice",
      notice: "stale",
    });
  });

  it("reports a destroyed editor instead of a silent no-op", () => {
    const ports = createPorts({ applyCjkTypographyPlan: () => ({ status: "destroyed" }) });

    expect(confirmCjkTypographyPreview(ports, createPlan(), createDocumentState())).toEqual({
      kind: "notice",
      notice: "editor-unavailable",
    });
  });

  it("reports the composer instead of applying over an active IME composition", () => {
    const ports = createPorts({ applyCjkTypographyPlan: () => ({ status: "composing" }) });

    expect(confirmCjkTypographyPreview(ports, createPlan(), createDocumentState())).toEqual({
      kind: "notice",
      notice: "composing",
    });
  });

  it("never applies when the editor port disappeared", () => {
    expect(confirmCjkTypographyPreview(null, createPlan(), createDocumentState())).toEqual({
      kind: "notice",
      notice: "editor-unavailable",
    });
  });
});

describe("cjkTypographyNoticeKey", () => {
  it("maps every notice to its localized copy key", () => {
    // 提示名是短横线 id，i18n key 是驼峰 —— 映射必须唯一且齐全。
    expect(cjkTypographyNoticeKey("editor-unavailable")).toBe("cjkTypography.editorUnavailable");
    expect(cjkTypographyNoticeKey("no-selection")).toBe("cjkTypography.noSelection");
    expect(cjkTypographyNoticeKey("coverage-incomplete")).toBe("cjkTypography.coverageIncomplete");
    expect(cjkTypographyNoticeKey("no-changes")).toBe("cjkTypography.noChanges");
    expect(cjkTypographyNoticeKey("composing")).toBe("cjkTypography.composing");
    expect(cjkTypographyNoticeKey("stale")).toBe("cjkTypography.stale");
  });
});
