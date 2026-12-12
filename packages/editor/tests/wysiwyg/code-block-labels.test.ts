import { EditorState } from "@codemirror/state";
import { syntaxPluginHostPortsFacet } from "@md-editor/plugin-sdk/syntax";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CODE_BLOCK_LABELS,
  resolveCodeBlockLabels,
} from "../../src/wysiwyg/editing/code-block-commands.ts";

/**
 * 只读体检 #4：代码块工具条与复制播报的文案必须走宿主 translator，
 * 库自身只提供英文默认值（编辑器包不假设宿主语言）。
 */

function stateWithTranslator(
  translateEditorMessage?: (key: string, fallback: string) => string,
): EditorState {
  return EditorState.create({
    doc: "",
    extensions:
      translateEditorMessage === undefined
        ? []
        : [syntaxPluginHostPortsFacet.of({ translateEditorMessage })],
  });
}

/** 与 `packages/i18n/src/locales/zh.ts` 的 `editor.codeBlock.*` 一一对应。 */
const ZH: Record<string, string> = {
  "editor.codeBlock.toolbarAria": "代码块操作",
  "editor.codeBlock.languageAria": "代码语言",
  "editor.codeBlock.select": "选择",
  "editor.codeBlock.selectAria": "选择代码块正文",
  "editor.codeBlock.copy": "复制",
  "editor.codeBlock.copyAria": "复制代码块正文",
  "editor.codeBlock.copying": "复制中",
  "editor.codeBlock.copied": "已复制",
  "editor.codeBlock.copyFailed": "复制失败",
};

describe("resolveCodeBlockLabels", () => {
  it("宿主未注入 translator 时退回库默认英文（不渲染 undefined）", () => {
    expect(resolveCodeBlockLabels(stateWithTranslator())).toStrictEqual(DEFAULT_CODE_BLOCK_LABELS);
    for (const value of Object.values(DEFAULT_CODE_BLOCK_LABELS)) {
      expect(value).toBeTypeOf("string");
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it("注入中文 translator 后每个字段都取到中文文案，且逐个 key 命中", () => {
    const calls: string[] = [];
    const state = stateWithTranslator((key, fallback) => {
      calls.push(key);
      return ZH[key] ?? fallback;
    });

    const labels = resolveCodeBlockLabels(state);

    expect(labels).toStrictEqual({
      toolbarAria: "代码块操作",
      languageAria: "代码语言",
      select: "选择",
      selectAria: "选择代码块正文",
      copy: "复制",
      copyAria: "复制代码块正文",
      copying: "复制中",
      copied: "已复制",
      copyFailed: "复制失败",
    });
    // 每个字段都必须真正经过 translator：漏一个 key 就会再次出现中英混排。
    expect(calls.toSorted()).toStrictEqual(Object.keys(ZH).toSorted());
  });

  it("translator 未覆盖某个 key 时按 fallback 退回英文而非空串", () => {
    const labels = resolveCodeBlockLabels(
      stateWithTranslator((key, fallback) => (key === "editor.codeBlock.copy" ? "复制" : fallback)),
    );
    expect(labels.copy).toBe("复制");
    expect(labels.select).toBe(DEFAULT_CODE_BLOCK_LABELS.select);
    expect(labels.copied).toBe(DEFAULT_CODE_BLOCK_LABELS.copied);
  });
});
