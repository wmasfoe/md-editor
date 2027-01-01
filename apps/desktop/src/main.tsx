import React from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import type { RuntimeFileService } from "@md-editor/file-system";
import {
  bootstrapDesktopPlatform,
  type DesktopPlatformInitializationError,
  type MainPlatformServices,
} from "./app/platform-bootstrap";
import { resolveDesktopWindowSurface } from "./desktop/window-labels";
import { bindDesktopSelectAllMenuAction } from "./desktop/menu-events";
import "./styles.css";

async function bootstrap(): Promise<void> {
  if (import.meta.env.MODE === "e2e") {
    const search = new URLSearchParams(window.location.search);
    if (search.get("surface") === "code-block-line-numbers") {
      const { installCodeBlockLineNumberHarness } =
        await import("./testing/code-block-line-number-harness");
      installCodeBlockLineNumberHarness(requireRootElement());
      return;
    }
    if (search.get("surface") === "codemirror-editor") {
      const { installCodeMirrorEditorHarness } =
        await import("./testing/codemirror-editor-harness");
      installCodeMirrorEditorHarness(
        requireRootElement(),
        search.get("strict") === "true",
        search.get("mdx") === "1",
      );
      return;
    }
  }

  const surface = resolveDesktopWindowSurface();
  const isE2e = import.meta.env.MODE === "e2e";
  bindDesktopSelectAllMenuAction();

  await bootstrapDesktopPlatform({
    surface,
    attachMainSaveRuntime: async () => {
      const { initializeEditorWindowRouting } = await import("./desktop/editor-window-routing");
      await initializeEditorWindowRouting();
      if (isE2e) {
        const { attachE2eSaveRuntime } = await import("./testing/e2e-platform");
        return attachE2eSaveRuntime();
      }
      const { attachSaveRuntime } = await import("./desktop/save-runtime");
      return attachSaveRuntime();
    },
    createMainFileService: async (registration) => {
      if (isE2e) {
        const { createE2eRuntimeFileService } = await import("./testing/e2e-platform");
        return createE2eRuntimeFileService(registration);
      }
      const { createDesktopRuntimeFileService } = await import("./desktop/file-service");
      return createDesktopRuntimeFileService(registration);
    },
    renderMain: renderMainSurface,
    renderSettings: renderSettingsSurface,
    renderAbout: renderAboutSurface,
    renderInitializationError,
  });
}

async function renderMainSurface(
  services: MainPlatformServices<RuntimeFileService>,
): Promise<void> {
  const { App } = await import("./app/App");
  const { attachMainWindowWorkspaceSession } = await import("./app/main-window-workspace");
  attachMainWindowWorkspaceSession();
  let testingCallbacks:
    | {
        readonly onDesktopActionsChange: NonNullable<
          React.ComponentProps<typeof App>["onDesktopActionsChange"]
        >;
        readonly onRendererPortsChange: NonNullable<
          React.ComponentProps<typeof App>["onRendererPortsChange"]
        >;
      }
    | undefined;
  if (import.meta.env.MODE === "e2e") {
    const { installEditorE2eBridge } = await import("./testing/e2e-bridge");
    testingCallbacks = installEditorE2eBridge(services.fileService);
  }
  createRoot(requireRootElement()).render(
    <React.StrictMode>
      <App
        fileService={services.fileService}
        onDesktopActionsChange={testingCallbacks?.onDesktopActionsChange}
        onRendererPortsChange={testingCallbacks?.onRendererPortsChange}
      />
    </React.StrictMode>,
  );
}

async function renderAboutSurface(): Promise<void> {
  const { AboutWindowApp } = await import("./app/AboutWindowApp");
  createRoot(requireRootElement()).render(
    <React.StrictMode>
      <AboutWindowApp />
    </React.StrictMode>,
  );
}

async function renderSettingsSurface(): Promise<void> {
  const { SettingsWindowApp } = await import("./app/SettingsWindowApp");
  createRoot(requireRootElement()).render(
    <React.StrictMode>
      <SettingsWindowApp />
    </React.StrictMode>,
  );
}

function renderInitializationError(error: DesktopPlatformInitializationError): void {
  console.error(error, error.cause);
  const installResultUnknown = error.cause === "update-install-result-unknown";
  createRoot(requireRootElement()).render(
    <main className="grid h-full place-items-center bg-[var(--theme-bg)] p-8 text-[var(--theme-text)]">
      <section className="max-w-[520px] text-center" role="alert">
        <h1 className="m-0 text-xl text-[var(--theme-title)]">
          {installResultUnknown ? "Update result unknown" : "平台初始化失败"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-[var(--theme-muted)]">
          {installResultUnknown
            ? "Inkpoint could not confirm whether the update completed. Your verified drafts are on disk, and you can quit safely."
            : error.message}
        </p>
        {installResultUnknown && (
          <button
            type="button"
            className="mt-3 h-8 rounded-lg border-0 bg-[var(--theme-primary-fill)] px-3 text-[13px] font-medium text-white hover:opacity-92 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)]"
            onClick={() => void invoke("request_app_quit").catch(console.error)}
          >
            Quit Inkpoint
          </button>
        )}
      </section>
    </main>,
  );
}

function requireRootElement(): HTMLElement {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("Desktop root element is missing.");
  }
  return root;
}

void bootstrap();
