import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "@md-editor/i18n";

export interface AssetPreviewInput {
  readonly name: string;
  readonly path: string;
}

export interface AssetPreviewProps {
  readonly asset: AssetPreviewInput;
  readonly resolveAssetSrc?: (path: string) => string;
  readonly onBack?: () => void;
}

export function AssetPreview({
  asset,
  resolveAssetSrc = (path) => path,
  onBack,
}: AssetPreviewProps) {
  const { t } = useTranslation();
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const assetUrl = useMemo(() => resolveAssetSrc(asset.path), [asset.path, resolveAssetSrc]);

  useEffect(() => {
    setFailedPath(null);
  }, [asset.path]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-[var(--theme-surface)]"
      data-testid="asset-preview"
    >
      <div className="flex min-h-[38px] items-center gap-2 border-b border-[var(--theme-border)] bg-[var(--theme-chrome)] px-3">
        {onBack ? (
          <button
            type="button"
            className="rounded px-2 py-1 text-[13px] text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-primary)]"
            onClick={onBack}
          >
            {t("editor.assetPreview.backToDoc")}
          </button>
        ) : null}
        <div
          className="min-w-0 flex-1 overflow-hidden text-[13px] font-medium leading-[1.35] text-ellipsis whitespace-nowrap text-[var(--theme-control-text)]"
          title={asset.path}
        >
          {asset.name}
        </div>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-7">
        {failedPath ? (
          <div className="grid max-w-[min(520px,100%)] gap-2 rounded border border-[rgba(227,15,46,0.18)] bg-[var(--theme-danger-bg)] px-4 py-3.5 text-[13px] leading-[1.45] text-[var(--theme-danger-text)]">
            <strong>{t("editor.assetPreview.imageLoadError")}</strong>
            <span className="[overflow-wrap:anywhere] font-mono text-[var(--theme-control-text)]">
              {failedPath}
            </span>
          </div>
        ) : (
          <img
            className="max-h-full max-w-full object-contain"
            src={assetUrl}
            alt={asset.name}
            onError={() => setFailedPath(asset.path)}
          />
        )}
      </div>
    </div>
  );
}
