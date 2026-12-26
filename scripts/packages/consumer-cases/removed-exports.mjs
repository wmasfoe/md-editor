// 每个旧名字独立编译。只接受缺少该成员（含 TS 给出相似名称建议），不能把
// 模块解析失败、纯类型用作值或其他名字的诊断当作移除成功。
function removedExports(entry, { types = [], values = [], phase = "non-react" }) {
  return [...types, ...values].map((exportName) => ({
    id: `removed-${entry}-${exportName}`,
    phase,
    // 只按包根筛选，整个子入口丢失时必须报模块解析失败，不能静默跳过。
    requires: [entry.split("/", 2).join("/")],
    source: `import ${types.includes(exportName) ? "type " : ""}{ ${exportName} } from "${entry}";\n`,
    expectedDiagnosticCodes: [2305, 2724],
    expectedMessageIncludes: exportName,
    ...(values.includes(exportName) ? { runtimeImport: { entry, exportName } } : {}),
  }));
}

export const negativeCases = [
  ...removedExports("@md-editor/core", {
    values: [
      "parseMarkdownFixture",
      "roundTripMarkdownFixture",
      "serializeMarkdownDocument",
      "normalizeMarkdownForComparison",
    ],
    types: ["MarkdownBlockType", "MarkdownBlock", "MarkdownDocument", "MarkdownRoundTripResult"],
  }),
  ...removedExports("@md-editor/editor", {
    types: [
      "InsertBlockInput",
      "InjectEditorStylesOptions",
      "StyleElementPort",
      "StyleInjectionPort",
      "CodeBlockLanguageLoadObserver",
      "MarkdownLintDiagnostic",
      "MediaViewerContent",
      "MediaViewerHandle",
      "MediaViewerZoomPan",
      "MediaViewerOptions",
    ],
  }),
  ...removedExports("@md-editor/editor/internals", {
    types: [
      "DocumentSnapshot",
      "DocumentStateEvent",
      "EditorMode",
      "ModePortResult",
      "ModeReceipt",
      "ModeRequest",
      "RendererExternalEditReceipt",
      "RendererSyncResult",
    ],
  }),
  ...removedExports("@md-editor/editor/react/testing", {
    phase: "react",
    types: ["CodeMirrorEditorTestingProbe"],
    values: ["installCodeBlockLineNumberGeometryFixture"],
  }),
];
