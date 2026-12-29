import type { ComponentType } from "react";
import { useTranslation } from "@md-editor/i18n";
import { settingsSmallButtonClassName } from "@md-editor/app-ui/settings";
import { createLazySurface } from "../LazySurface";

export function createLazySettingsSurface<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
) {
  return createLazySurface(load, (retry) => <SettingsLoadFailure retry={retry} />, SettingsLoading);
}

function SettingsLoading() {
  const { t } = useTranslation();
  return <p role="status">{t("common.loading")}</p>;
}

function SettingsLoadFailure({ retry }: { readonly retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-3 px-3.5 py-3 text-[13px]">
      <p role="status" className="m-0">
        {t("common.loadFailed")}
      </p>
      <button
        type="button"
        className={settingsSmallButtonClassName}
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[role="tabpanel"]')?.focus();
          retry();
        }}
      >
        {t("common.retry")}
      </button>
    </div>
  );
}
