import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => tauri);

import {
  checkWorkspacePathsExist,
  savePastedImage,
  setWorkspacePathsExistOverride,
} from "../../src/desktop/file-adapter";

describe("desktop image IPC", () => {
  beforeEach(() => tauri.invoke.mockReset());

  it("sends image bytes as a raw body and URL-safe Unicode metadata in headers", async () => {
    const bytes = new Uint8Array([0, 255, 12]);
    tauri.invoke.mockResolvedValue({ markdownPath: "./文档-assets/image.png" });
    await savePastedImage({
      context: {
        documentPath: "/notes/设计.md",
        defaultAssetsDir: "./文档-assets",
        preferredName: "图像",
      },
      mimeType: "image/png",
      bytes,
    });

    expect(tauri.invoke).toHaveBeenCalledOnce();
    const [command, body, options] = tauri.invoke.mock.calls[0];
    expect(command).toBe("save_pasted_image");
    expect(body).toBe(bytes);
    const encoded = options.headers["x-image-metadata"] as string;
    expect(decodeURIComponent(encoded)).toEqual(
      JSON.stringify({
        documentPath: "/notes/设计.md",
        defaultAssetsDir: "./文档-assets",
        preferredName: "图像",
        mimeType: "image/png",
      }),
    );
  });
});

describe("desktop workspace path existence", () => {
  beforeEach(() => {
    tauri.invoke.mockReset();
    tauri.isTauri.mockReturnValue(true);
  });

  it("native runtime forwards one batched command and keeps the input length", async () => {
    tauri.invoke.mockResolvedValue([true, false, true]);

    const paths = ["/ws/a.md", "/ws/missing.pdf", "/ws/assets"];
    await expect(checkWorkspacePathsExist("/ws", paths)).resolves.toEqual([true, false, true]);

    expect(tauri.invoke).toHaveBeenCalledOnce();
    expect(tauri.invoke).toHaveBeenCalledWith("check_workspace_paths_exist", {
      rootPath: "/ws",
      paths: [...paths],
    });
  });

  it("browser runtime answers false for every path and ignores late e2e overrides", async () => {
    tauri.isTauri.mockReturnValue(false);
    setWorkspacePathsExistOverride(async (_rootPath, paths) => paths.map(() => true));

    await expect(checkWorkspacePathsExist("/ws", ["/ws/a.md", "/ws/b.md"])).resolves.toEqual([
      false,
      false,
    ]);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
