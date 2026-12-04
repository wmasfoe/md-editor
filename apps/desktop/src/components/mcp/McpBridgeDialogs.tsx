/**
 * @file McpBridgeDialogs.tsx
 * @description 把 MCP 桥的仲裁者接到两个对话框上（主窗口唯一挂载点）。
 *
 * 决定一律通过 `mcpDialogBroker.decide` 回传：宿主（`desktop-host.ts`）负责复核与落地，
 * UI 不直接改文档。整个组件按需加载（见 `use-mcp-bridge.ts` 的说明）。
 */

import { useSyncExternalStore } from "react";
import { mcpDialogBroker } from "../../mcp/session";
import type { McpDialogSnapshot } from "../../mcp/dialog-broker";
import { McpProposalReviewDialog } from "./McpProposalReviewDialog";
import { McpSelectionAccessDialog } from "./McpSelectionAccessDialog";

const subscribe = (listener: () => void) => mcpDialogBroker.subscribe(listener);
const readSnapshot = () => mcpDialogBroker.getSnapshot();

function useMcpDialogSnapshot(): McpDialogSnapshot {
  return useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
}

export function McpBridgeDialogs() {
  const snapshot = useMcpDialogSnapshot();
  const request = snapshot.request;
  const accessRequest = request?.kind === "selection-access" ? request.request : null;
  const reviewRequest = request?.kind === "replacement-review" ? request.request : null;

  return (
    <>
      <McpSelectionAccessDialog
        request={accessRequest}
        onAllow={() => mcpDialogBroker.decide("allowed")}
        onDeny={() => mcpDialogBroker.decide("denied")}
      />
      <McpProposalReviewDialog
        request={reviewRequest}
        onAccept={() => mcpDialogBroker.decide("accepted")}
        onDiscard={() => mcpDialogBroker.decide("discarded")}
      />
    </>
  );
}
