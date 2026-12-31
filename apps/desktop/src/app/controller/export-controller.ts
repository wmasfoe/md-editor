import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ColorSchemeOverrides, EditorUiActionsContextValue } from "@md-editor/app-ui";
import { compileThemeCss, resolveCodeFontStack, resolveProseFontStack } from "@md-editor/app-ui";
import { validateMarkdownRelativeLinks } from "@md-editor/file-system";
import type { DocumentState } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import type { LinkDiagnosticItem } from "@md-editor/editor";
import { resolvePreviewImageSrc } from "../../lib/markdown-preview";
import { useFileTreeStore } from "../stores/file-tree-store";
import { type AppSettings, resolveThemeColorScheme } from "../settings";
import { embedKaTeXExportAssets, KATEX_EXPORT_STYLE_ID } from "./export-katex-assets";

export interface ExportDocumentStylingOptions {
  readonly proseFontFamily?: string;
  readonly codeFontFamily?: string;
  readonly fontSize?: number;
  readonly themeCss?: string;
  readonly isDark?: boolean;
}

export interface ExportPdfOptions extends ExportDocumentStylingOptions {
  readonly pageSize?: "A4" | "Letter";
  readonly orientation?: "portrait" | "landscape";
  readonly margin?: string;
}

/**
 * 从全局设置中提取导出排版样式（字体、字号、主题变量与色彩方案）
 */
export function resolveExportStyling(settings: AppSettings): ExportDocumentStylingOptions {
  const scheme = resolveThemeColorScheme(settings.theme.mode);
  const themeScheme = scheme === "dark" ? settings.theme.dark : settings.theme.light;
  const themeCss = compileThemeCss({
    baseTheme: themeScheme.builtinTheme,
    colorScheme: scheme === "dark" ? "dark" : "light",
    customCssText: (themeScheme as { readonly customCss?: string }).customCss,
    lightOverrides: settings.theme.light as unknown as ColorSchemeOverrides,
    darkOverrides: settings.theme.dark as unknown as ColorSchemeOverrides,
  });
  const rawProseFont = resolveProseFontStack(settings.editor.proseFontFamily);
  const rawCodeFont = resolveCodeFontStack(settings.editor.codeFontFamily);
  // 未显式选择覆盖字体时保持 undefined，完整继承主题自身的默认字体（如 Kami 衬线或宣纸文楷）
  const proseFontFamily = rawProseFont || undefined;
  const codeFontFamily = rawCodeFont || undefined;
  const fontSize = settings.editor.wysiwygFontSize || 16;
  const isDark = scheme === "dark";

  return {
    proseFontFamily,
    codeFontFamily,
    fontSize,
    themeCss,
    isDark,
  };
}

/**
 * 尝试动态加载 syntax-plugins 的 Mermaid 矢量渲染器
 */
async function resolveMermaidRenderer(
  isDark = false,
): Promise<((code: string) => Promise<{ svg: string; error?: string } | null>) | undefined> {
  try {
    const { renderMermaidSvg } = await import("@md-editor/syntax-plugins");
    return (code: string) => renderMermaidSvg(code, isDark);
  } catch {
    return undefined;
  }
}

/**
 * 将指定相对图片路径转为 Base64 Data URL
 */
async function resolveImageAsBase64(
  documentPath: string | null,
  src: string,
): Promise<string | null> {
  if (src.startsWith("data:") || src.startsWith("http://") || src.startsWith("https://")) {
    return src;
  }

  try {
    const resolvedUrl = resolvePreviewImageSrc(documentPath, src);
    const response = await fetch(resolvedUrl);
    if (!response.ok) return null;
    const blob = await response.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.addEventListener("loadend", () => {
        resolve(typeof reader.result === "string" ? reader.result : null);
      });
      reader.addEventListener("error", () => resolve(null));
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * 复制语义富文本 HTML 到系统剪贴板（兼容各类富文本编辑器与邮件客户端）
 */
export async function copyDocumentAsHtml(
  markdown: string,
  styling: ExportDocumentStylingOptions = {},
): Promise<boolean> {
  const { exportDocumentHtml } = await import("@md-editor/compiler");
  const mermaidRenderer = await resolveMermaidRenderer(styling.isDark ?? false);
  const result = await exportDocumentHtml(markdown, {
    renderMermaidSvg: mermaidRenderer,
    proseFontFamily: styling.proseFontFamily,
    codeFontFamily: styling.codeFontFamily,
    fontSize: styling.fontSize,
    isDark: styling.isDark ?? false,
    customCss: styling.themeCss,
  });
  const fragment = result.standaloneHtml;
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    try {
      if (typeof ClipboardItem !== "undefined") {
        const textBlob = new Blob([markdown], { type: "text/plain" });
        const htmlBlob = new Blob([fragment], { type: "text/html" });
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": textBlob,
            "text/html": htmlBlob,
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(fragment);
      }
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 导出单一独立 HTML 文件（内联样式、公式、Mermaid 矢量图与图片资源）
 */
export async function exportDocumentAsHtml(
  documentPath: string | null,
  markdown: string,
  styling: ExportDocumentStylingOptions = {},
): Promise<{ success: boolean; filePath?: string; message?: string }> {
  try {
    const { exportDocumentHtml } = await import("@md-editor/compiler");
    const mermaidRenderer = await resolveMermaidRenderer(styling.isDark ?? false);
    const exportResult = await exportDocumentHtml(markdown, {
      resolveImageDataUrl: (src: string) => resolveImageAsBase64(documentPath, src),
      renderMermaidSvg: mermaidRenderer,
      proseFontFamily: styling.proseFontFamily,
      codeFontFamily: styling.codeFontFamily,
      fontSize: styling.fontSize,
      isDark: styling.isDark ?? false,
      customCss: styling.themeCss,
    });

    const baseName = documentPath
      ? (documentPath
          .split(/[/\\]/)
          .pop()
          ?.replace(/\.[^/.]+$/, "") ?? "document")
      : exportResult.title || "document";
    const defaultFilename = `${baseName}.html`;

    if (isTauri()) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const selected = await save({
        defaultPath: defaultFilename,
        filters: [{ name: "HTML 文档", extensions: ["html", "htm"] }],
        title: "导出 HTML 文档",
      });

      if (!selected || typeof selected !== "string") {
        return { success: false, message: "已取消导出" };
      }

      const dirIndex = Math.max(selected.lastIndexOf("/"), selected.lastIndexOf("\\"));
      const directory = dirIndex >= 0 ? selected.slice(0, dirIndex) : "";
      const fileName = dirIndex >= 0 ? selected.slice(dirIndex + 1) : selected;

      await invoke("write_exported_files", {
        directory,
        files: {
          [fileName]: await embedKaTeXExportAssets(exportResult.standaloneHtml),
        },
      });

      return { success: true, filePath: selected };
    }

    // Web 浏览器环境直接下载单个独立的 HTML 文件
    if (typeof document !== "undefined") {
      const html = await embedKaTeXExportAssets(exportResult.standaloneHtml);
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = defaultFilename;
      link.click();
      URL.revokeObjectURL(url);
    }
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, message };
  }
}

/**
 * 导出 PDF 文档（调起原生保存对话框并完成精确矢量排版落盘）
 */
export async function exportDocumentAsPdf(
  documentPath: string | null,
  markdown: string,
  options: ExportPdfOptions = {},
): Promise<{ success: boolean; filePath?: string; message?: string }> {
  try {
    const pageSize = options.pageSize ?? "A4";
    const orientation = options.orientation ?? "portrait";
    const margin = options.margin ?? "15mm 20mm";

    const printPageCss = `@page { size: ${pageSize} ${orientation}; margin: ${margin}; }`;
    const { exportDocumentHtml } = await import("@md-editor/compiler");
    const mermaidRenderer = await resolveMermaidRenderer(options.isDark ?? false);
    const exportResult = await exportDocumentHtml(markdown, {
      printPageCss,
      resolveImageDataUrl: (src: string) => resolveImageAsBase64(documentPath, src),
      renderMermaidSvg: mermaidRenderer,
      proseFontFamily: options.proseFontFamily,
      codeFontFamily: options.codeFontFamily,
      fontSize: options.fontSize,
      isDark: options.isDark ?? false,
      customCss: options.themeCss,
    });

    const baseName = documentPath
      ? (documentPath
          .split(/[/\\]/)
          .pop()
          ?.replace(/\.[^/.]+$/, "") ?? "document")
      : exportResult.title || "document";
    const defaultFilename = `${baseName}.pdf`;

    if (isTauri()) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const selected = await save({
        defaultPath: defaultFilename,
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
        title: "导出 PDF 文档",
      });

      if (!selected || typeof selected !== "string") {
        return { success: false, message: "已取消导出" };
      }

      const html = await embedKaTeXExportAssets(exportResult.standaloneHtml);
      try {
        await invoke("export_html_to_pdf", {
          html,
          outputPath: selected,
          pageSize,
          orientation,
        });

        return { success: true, filePath: selected };
      } catch (backendError) {
        // 若底层直接落盘遇到系统环境阻碍，平滑降级调起系统打印/另存为 PDF 窗口，保障用户随时可用
        const printOk = await triggerPrintFallback(html);
        if (printOk) {
          return {
            success: true,
            filePath: undefined,
            message: "已调起系统打印面板（可选择“另存为 PDF”）",
          };
        }
        throw backendError;
      }
    }

    // Web 浏览器环境通过 iframe 调起浏览器打印（支持“另存为 PDF”）
    const ok = await triggerPrintFallback(
      await embedKaTeXExportAssets(exportResult.standaloneHtml),
    );
    return { success: ok };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, message };
  }
}

async function triggerPrintFallback(html: string): Promise<boolean> {
  if (typeof document === "undefined") return false;
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "100%";
  iframe.style.height = "100%";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.style.zIndex = "-1";
  iframe.srcdoc = html;

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const loaded = new Promise<void>((resolve, reject) => {
      iframe.addEventListener("load", () => resolve(), { once: true });
      timeout = setTimeout(() => reject(new Error("Print document fonts timed out")), 10_000);
    });
    document.body.appendChild(iframe);
    await loaded;

    const printWindow = iframe.contentWindow;
    if (typeof printWindow?.print !== "function") return false;

    if (html.includes(`<style id="${KATEX_EXPORT_STYLE_ID}">`)) {
      const fonts = iframe.contentDocument?.fonts;
      if (!fonts) throw new Error("Missing font support in print document");
      const katexFaces = [...fonts].filter(({ family }) => family.startsWith("KaTeX_"));
      if (!katexFaces.length) throw new Error("Missing KaTeX fonts in print document");
      // A font that failed to load still allows document.fonts.ready to resolve.
      await new Promise<void>((resolve, reject) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => reject(new Error("KaTeX print fonts timed out")), 10_000);
        Promise.all(katexFaces.map((face) => face.load()))
          .then(() => fonts.ready)
          .then(() => resolve(), reject);
      });
    }

    printWindow.focus();
    printWindow.print();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return true;
  } finally {
    clearTimeout(timeout);
    document.body.removeChild(iframe);
  }
}

async function probeLinkTargets(
  workspaceRoot: string | null,
  targets: readonly { readonly path: string; readonly includeHeadings: boolean }[],
): Promise<
  Readonly<
    Record<
      string,
      {
        readonly exists: boolean;
        readonly headingLines: string | null;
        readonly accessError?: boolean;
      }
    >
  >
> {
  if (isTauri()) {
    return invoke("inspect_markdown_link_targets", { targets, workspaceRoot });
  }
  return Object.fromEntries(
    targets.map(({ path }) => [path, { exists: true, headingLines: null }]),
  );
}

/**
 * 执行文档本地链接检查与 MarkdownLint 诊断，并投影至 CodeMirror 编辑器
 */
export async function checkDocumentLinksAndLint({
  document,
  getRendererPorts,
  enableMarkdownLint,
  isActive,
  showToast,
}: {
  document: DocumentState;
  getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  enableMarkdownLint: boolean;
  isActive: () => boolean;
  showToast?: (message: string) => void;
}): Promise<boolean> {
  const snapshot = document.getSnapshot();
  const documentPath = snapshot.filePath;
  if (!documentPath && !enableMarkdownLint) return false;

  const access = getRendererPorts();
  // 支持快照校验的端口在销毁、不同步或组合输入期间返回 null。
  if (access.status !== "available" || access.ports.getDocumentMetrics?.(snapshot) === null) {
    showToast?.(t("toasts.editorNotReady"));
    return false;
  }

  const isCurrent = () => {
    if (!isActive()) return false;
    const current = document.getSnapshot();
    const renderer = getRendererPorts();
    return (
      renderer.status === "available" &&
      renderer.ports === access.ports &&
      current.documentGeneration === snapshot.documentGeneration &&
      current.contentRevision === snapshot.contentRevision &&
      current.filePath === documentPath &&
      renderer.ports.getDocumentMetrics?.(current) !== null
    );
  };

  const validateLinks = async (text: string): Promise<readonly LinkDiagnosticItem[]> => {
    if (!documentPath) return [];
    const workspaceRoot = useFileTreeStore.getState().folder?.rootPath ?? null;
    const items = await validateMarkdownRelativeLinks(text, {
      documentPath,
      workspaceRoot,
      probeTargets: (targets) => probeLinkTargets(workspaceRoot, targets),
    });
    // 宿主可能已经切换路径或卸载，不能将旧目标交回仍存活的编辑器。
    if (!isCurrent()) throw new DOMException("Link check cancelled", "AbortError");
    return items.map((d) => ({
      from: d.from,
      to: d.to,
      target: d.rawTarget,
      message: d.message,
      severity: d.kind === "missing" || d.kind === "anchor-missing" ? "error" : "warning",
    }));
  };

  let diagnostics;
  try {
    diagnostics = await access.ports.runDocumentLint({
      enableMarkdownLint,
      enableLinkCheck: Boolean(documentPath),
      validateLinks,
    });
  } catch (error) {
    if (
      !isCurrent() ||
      (typeof error === "object" &&
        error !== null &&
        "name" in error &&
        error.name === "AbortError")
    )
      return false;
    console.warn("Document link check failed", error);
    showToast?.(t("settings.updates.status.error"));
    return false;
  }

  if (!isCurrent()) return false;
  if (diagnostics.length === 0) {
    showToast?.(t(documentPath ? "toasts.checkLinksPassed" : "toasts.lintPassed"));
  } else {
    showToast?.(
      t("toasts.checkLinksFound", {
        errors: diagnostics.filter((d) => d.severity === "error").length,
        warnings: diagnostics.filter((d) => d.severity === "warning").length,
      }),
    );
  }
  return true;
}
