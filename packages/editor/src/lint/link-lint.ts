import { getActiveLintLocale } from "./markdown-lint-i18n.ts";
import type { EditorState } from "@codemirror/state";
import type { Diagnostic } from "@codemirror/lint";
import { createDiagnosticDomNode } from "./diagnostic-dom.ts";
import type { LinkLintOptions } from "./types.ts";

export const LINK_DIAGNOSTIC_SOURCE = "链接检查";

/**
 * 将外部传入的链接检查结果投影为 CM6 Diagnostic
 * @internal
 */
export async function runLinkValidation(
  state: EditorState,
  options: LinkLintOptions,
): Promise<Diagnostic[]> {
  const text = state.doc.toString();
  if (!text.trim() || !options.validateLinks) {
    return [];
  }

  // 校验失败或取消要交由调用方处理，空数组只表示本次没有诊断。
  const items = await options.validateLinks(text);
  const diagnostics: Diagnostic[] = [];

  for (const item of items) {
    let from: number;
    let to: number;

    if (typeof item.from === "number" && typeof item.to === "number") {
      from = Math.max(0, Math.min(item.from, state.doc.length));
      to = Math.max(from, Math.min(item.to, state.doc.length));
    } else if (typeof item.line === "number" && item.line > 0 && item.line <= state.doc.lines) {
      const line = state.doc.line(item.line);
      from = Math.min(line.from + Math.max(0, (item.col ?? 1) - 1), line.to);
      to = Math.min(from + Math.max(1, item.target?.length ?? 1), line.to);
    } else {
      continue;
    }

    const severity = item.severity ?? "error";
    diagnostics.push({
      from,
      to,
      severity,
      source: LINK_DIAGNOSTIC_SOURCE,
      message: `[链接检查] ${item.message}`,
      renderMessage: () =>
        createDiagnosticDomNode({
          locale: getActiveLintLocale(state),
          ruleCode: "Link",
          ruleAlias: "local-link",
          description: item.message,
          detail: item.target ? `目标: ${item.target}` : undefined,
          severity,
        }) as unknown as Node,
    });
  }

  return diagnostics;
}
