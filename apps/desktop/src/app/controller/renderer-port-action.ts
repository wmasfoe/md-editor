/**
 * @file renderer-port-action.ts
 * @description 通过渲染器端口执行一个块操作：端口不可用时静默 no-op，执行失败时提示。
 */

import type { EditorRendererPortsAccess } from "@md-editor/app-ui";

type AvailablePorts = Extract<EditorRendererPortsAccess, { status: "available" }>["ports"];

export function runRendererPortAction(
  access: EditorRendererPortsAccess,
  run: (ports: AvailablePorts) => boolean,
  failureMessage: string,
  notify: (message: string) => void,
): void {
  if (access.status !== "available") return;
  if (!run(access.ports)) notify(failureMessage);
}
