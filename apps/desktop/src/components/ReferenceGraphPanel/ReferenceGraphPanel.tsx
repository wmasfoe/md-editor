import { ArrowTopRightOnSquareIcon, DocumentIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { GraphStates } from "./GraphStates";
import type { ReferenceGraphPanelProps } from "./types";

/** 打开正文的图标按钮：与「整行单击 = 展开关系」区分开的显式路径。 */
const openDocumentButtonClassName =
  "grid size-7 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-control-subtle)] transition-[background-color,color,transform] duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]";

/**
 * 关系面板容器与状态渲染（侧栏第三种模式的骨架）。
 *
 * 本文件只负责「状态 → 该显示什么」：状态区交给 `GraphStates`，`ready` 时渲染文档列表。
 * 画布、节点焦点与边列表（`GraphCanvas` / `GraphNode` / `GraphEdgeList`）与真实数据
 * （引用索引 → 视图模型）在后续 lane 接入，容器与状态语义保持不变。
 *
 * `ready` 但没有文档属于调用方的契约违约（`ready` 的定义就是「有可绘制的关系」）：
 * 这里降级为「暂无引用」，而不是留一个空白面板。
 */
export function ReferenceGraphPanel({
  status,
  documents,
  errors,
  onRetry,
  onSelectDocument,
  onOpenDocument,
}: ReferenceGraphPanelProps) {
  const { t } = useTranslation();

  if (status !== "ready" || documents.length === 0) {
    return (
      <GraphStates
        status={status === "ready" ? "empty" : status}
        errors={errors}
        onRetry={onRetry}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ul
        aria-label={t("graph.listAria")}
        className="m-0 flex min-h-0 list-none flex-col gap-0.5 overflow-y-auto p-2"
      >
        {documents.map((document) => (
          <li key={document.path} className="flex items-center gap-1">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-[13px] leading-5 text-[var(--theme-control-text)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
              title={document.path}
              onClick={() => onSelectDocument(document.path)}
              onDoubleClick={() => onOpenDocument(document.path)}
            >
              <DocumentIcon aria-hidden="true" />
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                {document.name}
              </span>
            </button>
            <button
              type="button"
              className={openDocumentButtonClassName}
              aria-label={t("graph.openDocumentAria", { name: document.name })}
              title={t("graph.openDocument")}
              onClick={() => onOpenDocument(document.path)}
            >
              <ArrowTopRightOnSquareIcon aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
