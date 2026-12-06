import {
  ArrowPathIcon,
  DocumentMagnifyingGlassIcon,
  ExclamationTriangleIcon,
  FolderOpenIcon,
} from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import type { ReferenceGraphError, ReferenceGraphStatus } from "./types";

export interface GraphStatesProps {
  /** `ready` 由面板主体渲染，不进入状态区。 */
  readonly status: Exclude<ReferenceGraphStatus, "ready">;
  readonly errors: readonly ReferenceGraphError[];
  readonly onRetry: () => void;
}

/** 状态区共用的图标/文字排版：16 px 线性图标 + 13 px 文本，只用主题令牌。 */
const stateIconClassName =
  "size-4 shrink-0 fill-none stroke-current stroke-[1.35] [stroke-linecap:round] [stroke-linejoin:round]";

function GraphStateMessage({
  Icon,
  title,
  hint,
}: {
  readonly Icon: typeof FolderOpenIcon;
  readonly title: string;
  readonly hint?: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
      <Icon
        aria-hidden="true"
        className={`${stateIconClassName} text-[var(--theme-control-subtle)]`}
      />
      <p className="m-0 text-[13px] leading-5 text-[var(--theme-title)]">{title}</p>
      {hint === undefined ? null : (
        <p className="m-0 text-[13px] leading-5 text-[var(--theme-control-subtle)]">{hint}</p>
      )}
    </div>
  );
}

/** 失败文件的展示名：路径末段，避免 220 px 侧栏被长路径撑出横向滚动。 */
function fileNameOf(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * 关系面板的状态区：无工作区 / 暂无引用 / 仍在扫描 / 读取失败。
 *
 * 状态必须靠**文字**说明（不只靠图标或颜色），失败状态给出唯一主操作「重试」。
 */
export function GraphStates({ status, errors, onRetry }: GraphStatesProps) {
  const { t } = useTranslation();

  switch (status) {
    case "no-workspace":
      return (
        <GraphStateMessage
          Icon={FolderOpenIcon}
          title={t("graph.noWorkspace")}
          hint={t("graph.noWorkspaceHint")}
        />
      );
    case "scanning":
      return (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center"
        >
          <ArrowPathIcon
            aria-hidden="true"
            className={`${stateIconClassName} animate-spin text-[var(--theme-control-subtle)] motion-reduce:animate-none`}
          />
          <p className="m-0 text-[13px] leading-5 text-[var(--theme-title)]">
            {t("graph.scanning")}
          </p>
        </div>
      );
    case "empty":
      return (
        <GraphStateMessage
          Icon={DocumentMagnifyingGlassIcon}
          title={t("graph.empty")}
          hint={t("graph.emptyHint")}
        />
      );
    case "error":
      return (
        <div role="alert" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3">
          <p className="m-0 flex items-center gap-1.5 text-[13px] font-medium leading-5 text-[var(--theme-title)]">
            <ExclamationTriangleIcon
              aria-hidden="true"
              className={`${stateIconClassName} text-[var(--theme-control-subtle)]`}
            />
            {t("graph.failedFiles")}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {errors.map((error) => (
              <li
                key={error.path}
                title={error.path}
                className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] leading-5 text-[var(--theme-control-subtle)]"
              >
                {fileNameOf(error.path)}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="inline-flex h-7 w-fit items-center gap-1.5 rounded-lg border border-[var(--theme-border)] bg-transparent px-2.5 text-[13px] leading-none text-[var(--theme-control-text)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] active:scale-95 motion-reduce:transition-none"
            onClick={onRetry}
          >
            <ArrowPathIcon aria-hidden="true" className={stateIconClassName} />
            {t("graph.retry")}
          </button>
        </div>
      );
  }
}
