import { lintLanguageField } from "../../lint/markdown-lint-i18n.ts";
import { history } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { codeFolding } from "@codemirror/language";
import { search } from "@codemirror/search";
import {
  EditorState,
  type EditorSelection,
  type Compartment,
  type Extension,
} from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { createLintBaseExtensions, createRealtimeMarkdownLintExtension } from "../../lint/index.ts";
import { markdownLintEngineFacet } from "../../lint/engine.ts";
import { createEditorKeymapExtension } from "./default-keymap-policy.ts";
import { insertionHighlightExtension } from "./selection-replacement.ts";

import type { WysiwygDiagnostics } from "../../diagnostics.ts";
import { provideWysiwygDiagnostics } from "../../diagnostics.ts";
import {
  codeBlockTokenHighlighting,
  createMarkdownLanguageSupport,
} from "../../markdown/code-languages.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";
import {
  syntaxPluginHostPortsFacet,
  syntaxPluginTranslatorFacet,
  type SyntaxPluginHostPorts,
  type SyntaxPluginRegistry,
} from "@md-editor/plugin-sdk/syntax";
import {
  markdownRangeIndexField,
  mdxAutoModeFacet,
  mdxModeFacet,
  syntaxPluginRegistryFacet,
} from "../../markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../mode.ts";
import { normalizeLineEndings } from "@md-editor/shared";
import type { DocumentSnapshot } from "@md-editor/core";

import { syntaxPluginHostPortsCompartment } from "../../plugins/syntax-plugin-ports.ts";
import { trackEditorMessageTranslator } from "../../plugins/editor-messages.ts";
import { blockToolbarExtension } from "../../wysiwyg/blocks/block-toolbar.ts";
import { codeBlockSelectionExtension } from "../../wysiwyg/editing/code-block-selection.ts";
import { initialCodeBlockLineNumbersFacet } from "../../wysiwyg/projections/code-block-projection.ts";
import { initialInlineStyleMarkersFacet } from "../../wysiwyg/projections/inline-heading.ts";
import { createWysiwygProjectionExtensions } from "../../wysiwyg/index.ts";
import { footnotePreviewExtension } from "../../footnote-preview/view.ts";
import { mdxComponentRegistryFacet } from "../../wysiwyg/projections/mdx-projection.ts";

import { focusDimOpacityFacet, focusModeInitialFacet } from "../../wysiwyg/view/focus-mode.ts";
import { typewriterModeInitialFacet } from "../../wysiwyg/input/typewriter-mode.ts";
import { provideImagePreviewResolver } from "../../wysiwyg/view/image-resolver.ts";
import {
  linkInteractionExtension,
  openLinkTargetFacet,
} from "../../wysiwyg/view/link-interaction.ts";
import { createLiquidSearchPanel } from "../../wysiwyg/view/search-panel.ts";
import { suggestionExtension } from "../../wysiwyg/view/suggestion.ts";
import {
  suggestionLabelsFacet,
  type SuggestionLabels,
} from "../../wysiwyg/view/suggestion-model.ts";

import type { MarkdownLintEngine } from "../../lint/engine.ts";
import type { CodeMirrorRendererOptions, MdxModePolicy, ViewAxisState } from "../types.ts";
import { isolatedViewEditFacet, type IsolatedEditSpec } from "./isolated-edit-commit.ts";
import { mdxModeCompartment } from "./mdx-mode.ts";
import { documentEditPolicyExtension } from "./document-protocol.ts";
import {
  createPropertyHistoryKeymap,
  propertyEditRevisionField,
} from "../../wysiwyg/editing/property-editing.ts";
import { frontmatterPropertiesKeymap } from "../../wysiwyg/widgets/frontmatter-properties-widget.ts";
import { calloutPropertyExtension } from "../../wysiwyg/widgets/mdx-component-widget.ts";

/** Constructor-only extension assembly; no controller state is retained here. */
export interface RootExtensionContext {
  readonly runPropertyHistory: (direction: "undo" | "redo") => boolean;
  readonly language: () => string | undefined;
  readonly commitIsolatedEdit: (spec: IsolatedEditSpec) => boolean;
  readonly finishComposition: () => void;
  readonly editGraphicalCodeBlock: () => boolean;
  readonly formattingKeymapCompartment: Compartment;
  /**
   * 内置命令键位（图形编辑、源码/所见即所得切换）的 compartment。
   * 宿主改键（`setKeymaps`）时在这里 reconfigure，避免重建整个 state。
   */
  readonly editorKeymapCompartment: Compartment;
  readonly handleViewUpdate: (update: ViewUpdate) => void;
  readonly options: CodeMirrorRendererOptions;
  readonly startComposition: () => void;
  readonly syntaxRegistry: SyntaxPluginRegistry;
  readonly syntaxRegistryCompartment: Compartment;
  readonly wysiwygDiagnostics: WysiwygDiagnostics;
}
export function createRootExtensions(context: RootExtensionContext): readonly Extension[] {
  return Object.freeze([
    history(),
    lintLanguageField.init(context.language),
    createLintBaseExtensions(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    codeFolding(),
    search({ top: true, createPanel: createLiquidSearchPanel }),
    // 内置命令键位 + 搜索 + 准入后的 CM 默认键位 + 撤销重做；准入规则见 default-keymap-policy.ts。
    context.editorKeymapCompartment.of(
      createEditorKeymapExtension({
        editGraphicalCodeBlock: context.editGraphicalCodeBlock,
        // 源码/所见即所得切换：由桥接层实现（owner: "editor"），宿主无需自己绑。
        onToggleSourceMode: context.options.onToggleSourceMode,
      }),
    ),
    context.syntaxRegistryCompartment.of(syntaxPluginRegistryFacet.of(context.syntaxRegistry)),
    syntaxPluginTranslatorFacet.compute([syntaxPluginHostPortsFacet], (state) => {
      const ports = state.facet(syntaxPluginHostPortsFacet);
      return ports.translateEditorMessage?.bind(ports) ?? context.options.translateEditorMessage;
    }),
    trackEditorMessageTranslator(context.options.translateEditorMessage),
    codeBlockTokenHighlighting,
    provideWysiwygDiagnostics(context.wysiwygDiagnostics),
    context.options.resolveImagePreview
      ? provideImagePreviewResolver(context.options.resolveImagePreview)
      : [],
    editorModeField,
    markdownRangeIndexField,
    // 轮1 architect WATCH concern-8：renderer 选项 → facet 的宿主注入路径（通道端到端可行使）
    ...(context.options.focusDimOpacity === undefined
      ? []
      : [focusDimOpacityFacet.of(context.options.focusDimOpacity)]),
    mdxComponentRegistryFacet.of(context.options.mdxComponents ?? null),
    openLinkTargetFacet.of(context.options.openLinkTarget ?? null),
    footnotePreviewExtension(context.options.footnoteNavigationShortcut !== false),
    linkInteractionExtension,
    blockToolbarExtension,
    codeBlockSelectionExtension,
    insertionHighlightExtension,
    suggestionExtension,
    isolatedViewEditFacet.of(context.commitIsolatedEdit),
    propertyEditRevisionField,
    createPropertyHistoryKeymap(context.runPropertyHistory),
    frontmatterPropertiesKeymap,
    calloutPropertyExtension,
    createWysiwygProjectionExtensions(
      [
        "inline-styles",
        "headings",
        "blocks",
        "links",
        "images",
        "thematic-breaks",
        "default-atoms",
        "frontmatter",
        "tables",
        "html",
        "mdx",
        "directives",
      ],
      {
        writeClipboardText: context.options.writeClipboardText,
        formattingKeymapCompartment: context.formattingKeymapCompartment,
      },
    ),
    EditorView.updateListener.of((update) => context.handleViewUpdate(update)),
    EditorView.domEventObservers({
      compositionstart: () => context.startComposition(),
      compositionend: () => {
        // CM6 may schedule its final DOM mutation flush from compositionend.
        // Run after that microtask so the local core revision wins stale checks.
        queueMicrotask(() => queueMicrotask(() => context.finishComposition()));
      },
    }),
  ]);
}

export function createInitialEditorState(input: {
  readonly editSignal?: AbortSignal | undefined;
  readonly snapshot: DocumentSnapshot;
  readonly viewAxis: ViewAxisState;
  readonly selection: EditorSelection;
  readonly rootExtensions: readonly Extension[];
  readonly codeBlockLineNumbers: boolean;
  readonly inlineStyleMarkers: boolean;
  readonly modeCompartment: Compartment;
  readonly markdownLintCompartment: Compartment;
  /** 引擎 late-arrive 的 reconfigure 位。 */
  readonly markdownLintEngineCompartment: Compartment;
  /** 当前引擎（模式切换会重建 state，必须沿用运行期注入的那一个）。 */
  readonly markdownLintEngine: MarkdownLintEngine | undefined;
  readonly markdownLintEnabled: boolean;
  readonly markdownLanguageCompartment: Compartment;
  readonly syntaxRegistry: SyntaxPluginRegistry;
  readonly syntaxPluginHostPorts: SyntaxPluginHostPorts;
  readonly useNativeCodeLanguages: boolean;
  readonly wysiwygDiagnostics: WysiwygDiagnostics;
  readonly suggestionLabelsCompartment: Compartment;
  readonly suggestionLabels: SuggestionLabels | undefined;
  /**
   * 当前 MDX 模式的目标值。
   *
   * 配置槽**只在这里**挂载一次（不放进 `rootExtensions`）：`rootExtensions` 由控制器
   * 持有并跨多次重建复用，若两处都 `.of` 同一个 Compartment，CM6 会抛
   * "Duplicate use of compartment"。因此每次重建 state 时按当前目标值挂载即可，
   * 之后的重配走 `applyMdxMode` 的 `reconfigure`。
   */
  readonly mdxMode: MdxModePolicy;
}): EditorState {
  // 这些装配必须按**当前**值随每次 state 重建：rootExtensions 只在构造期创建一次，
  // 若把语法插件、语言支持或建议标签固化在那里，重建会悄悄回退到构造期快照。
  const pluginExtensions = input.syntaxRegistry.getMarkdownExtensions();
  const markdownExtensions = Object.freeze([...M1_MARKDOWN_EXTENSIONS, ...pluginExtensions]);
  const markdownLanguage = input.useNativeCodeLanguages
    ? createMarkdownLanguageSupport(
        { extensions: markdownExtensions, addKeymap: false },
        input.wysiwygDiagnostics,
      )
    : markdown({ extensions: markdownExtensions, addKeymap: false });
  return EditorState.create({
    doc: normalizeLineEndings(input.snapshot.markdown),
    selection: input.selection,
    extensions: [
      ...input.rootExtensions,
      documentEditPolicyExtension(input.editSignal),
      syntaxPluginHostPortsCompartment.of(
        syntaxPluginHostPortsFacet.of(input.syntaxPluginHostPorts),
      ),
      input.markdownLanguageCompartment.of(markdownLanguage),
      input.suggestionLabelsCompartment.of(suggestionLabelsFacet.of(input.suggestionLabels)),
      initialCodeBlockLineNumbersFacet.of(input.codeBlockLineNumbers),
      initialInlineStyleMarkersFacet.of(input.inlineStyleMarkers),
      input.modeCompartment.of(createModeExtensions(input.snapshot.mode)),
      input.markdownLintCompartment.of(
        createRealtimeMarkdownLintExtension(input.markdownLintEnabled),
      ),
      input.markdownLintEngineCompartment.of(markdownLintEngineFacet.of(input.markdownLintEngine)),
      mdxModeCompartment.of([
        mdxModeFacet.of(input.mdxMode === true),
        mdxAutoModeFacet.of(input.mdxMode === "auto"),
      ]),
      focusModeInitialFacet.of(input.viewAxis.focus),
      typewriterModeInitialFacet.of(input.viewAxis.typewriter),
    ],
  });
}
