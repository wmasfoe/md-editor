import { invoke, isTauri } from "@tauri-apps/api/core";
import { appVersion, type UpdateStatus } from "../settings/app-settings";

type ProgressReporter = (status: UpdateStatus) => void;

export interface UpdateCheckResult {
  readonly status: UpdateStatus;
  readonly checkFailed?: string;
}

export async function checkForInstallableUpdate(
  currentVersion = appVersion(),
): Promise<UpdateCheckResult> {
  const upToDate: UpdateStatus = { currentVersion, state: "up-to-date" };
  if (!isTauri()) return { status: upToDate };
  try {
    return { status: await invoke<UpdateStatus>("check_app_update") };
  } catch (error) {
    return { status: upToDate, checkFailed: formatUpdateError(error) };
  }
}

export async function downloadPendingUpdate(report: ProgressReporter): Promise<UpdateStatus> {
  try {
    const status = await invoke<UpdateStatus>("download_app_update");
    report(status);
    return status;
  } catch (error) {
    return { currentVersion: appVersion(), state: "error", error: formatUpdateError(error) };
  }
}

export async function installDownloadedUpdate(transaction?: string): Promise<UpdateStatus> {
  try {
    return await invoke<UpdateStatus>("install_app_update", { transaction });
  } catch (error) {
    return { currentVersion: appVersion(), state: "error", error: formatUpdateError(error) };
  }
}

export async function relaunchAfterUpdate(): Promise<void> {
  if (isTauri()) throw new Error("Restart requires an application exit transaction.");
}

function formatUpdateError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
