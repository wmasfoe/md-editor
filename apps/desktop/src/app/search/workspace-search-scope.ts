import type { MarkdownFolder } from "@md-editor/file-system";
import {
  workspacePathContains,
  workspacePathIdentity,
  type WorkspacePathStyle,
} from "../files/workspace-path";
import type {
  WorkspaceSearchCandidate,
  WorkspaceSearchLiveDocument,
  WorkspaceSearchPorts,
  WorkspaceSearchScope,
  WorkspaceSearchSavePublication,
} from "./workspace-search-types";

interface WorkspaceSearchHost {
  readonly getFolder: () => MarkdownFolder | null;
  readonly getSavePublication?: (
    folder: MarkdownFolder,
  ) => WorkspaceSearchSavePublication | undefined;
  readonly getRefreshRequest?: () => number;
  readonly getExternalChangeRevision?: () => number;
  readonly getWorkspaceSession: () => number;
  readonly getDocument: () => WorkspaceSearchLiveDocument;
  readonly expectedVersionFor: WorkspaceSearchPorts["expectedVersionFor"];
  readonly subscribeToFolder: (callback: () => void) => () => void;
  readonly subscribeToDocument: (callback: () => void) => () => void;
  readonly pathStyle: WorkspacePathStyle;
  readonly read: WorkspaceSearchPorts["read"];
}

export function sameLiveRevision(
  left: Pick<WorkspaceSearchLiveDocument, "filePath" | "documentGeneration" | "contentRevision">,
  right: Pick<WorkspaceSearchLiveDocument, "filePath" | "documentGeneration" | "contentRevision">,
): boolean {
  return (
    left.filePath === right.filePath &&
    left.documentGeneration === right.documentGeneration &&
    left.contentRevision === right.contentRevision
  );
}

/** The tree establishes visible membership. Only the native read establishes target identity. */
export function createWorkspaceSearchPorts(host: WorkspaceSearchHost): WorkspaceSearchPorts {
  const membersByFolder = new WeakMap<MarkdownFolder, Map<string, WorkspaceSearchCandidate>>();
  const pathIdentity = (path: string) => workspacePathIdentity(path, host.pathStyle);
  const memberId = (path: string) => `file:${pathIdentity(path)}`;
  let lastScope: { readonly value: WorkspaceSearchScope; readonly untitledId?: string } | null =
    null;

  function collectMembers(folder: MarkdownFolder): Map<string, WorkspaceSearchCandidate> {
    const members = new Map<string, WorkspaceSearchCandidate>();
    const visit = (node: MarkdownFolder["tree"]) => {
      if (node.kind === "directory") {
        for (const child of node.children ?? []) visit(child);
      } else if (
        node.kind === "markdown" &&
        pathIdentity(node.path) !== pathIdentity(folder.rootPath) &&
        workspacePathContains(node.path, folder.rootPath, host.pathStyle)
      ) {
        const id = memberId(node.path);
        const stamp =
          "searchStamp" in node && typeof node.searchStamp === "string" && node.searchStamp;
        if (!members.has(id))
          members.set(id, { id, path: node.path, ...(stamp ? { searchStamp: stamp } : {}) });
      }
    };
    visit(folder.tree);
    return members;
  }

  function getScope(): WorkspaceSearchScope | null {
    const folder = host.getFolder();
    if (!folder) {
      lastScope = null;
      return null;
    }
    const session = host.getWorkspaceSession();
    const { filePath, documentGeneration } = host.getDocument();
    const untitledId = filePath === null ? `untitled:${documentGeneration}` : undefined;
    if (
      lastScope?.value.tree === folder &&
      lastScope.value.session === session &&
      lastScope.untitledId === untitledId
    )
      return lastScope.value;
    const membersForTree = () => {
      let members = membersByFolder.get(folder);
      if (!members) {
        members = collectMembers(folder);
        membersByFolder.set(folder, members);
      }
      return members;
    };
    const untitled: WorkspaceSearchCandidate | null =
      untitledId === undefined ? null : { id: untitledId, path: null };
    const value: WorkspaceSearchScope = {
      rootPath: folder.rootPath,
      session,
      tree: folder,
      savePublication: host.getSavePublication?.(folder),
      untitled,
      members: {
        [Symbol.iterator]: () => membersForTree().values(),
      },
      getCandidate: (id) => (untitled?.id === id ? untitled : membersForTree().get(id)),
      getMemberByPath: (path) => membersForTree().get(memberId(path)),
    };
    lastScope = { value, untitledId };
    return value;
  }

  function liveIdentity() {
    return host.getDocument();
  }

  return {
    getScope,
    getRefreshRequest: host.getRefreshRequest,
    getExternalChangeRevision: host.getExternalChangeRevision,
    getDocument: host.getDocument,
    expectedVersionFor: host.expectedVersionFor,
    pathIdentity,
    read: host.read,
    subscribeToScopeChange(callback) {
      let folder = host.getFolder();
      let session = host.getWorkspaceSession();
      let live = liveIdentity();
      const unsubscribeFolder = host.subscribeToFolder(() => {
        const next = host.getFolder();
        const nextSession = host.getWorkspaceSession();
        if (folder === next && session === nextSession) return;
        folder = next;
        session = nextSession;
        callback();
      });
      const unsubscribeDocument = host.subscribeToDocument(() => {
        const next = liveIdentity();
        if (sameLiveRevision(next, live) && next.isDirty === live.isDirty) return;
        live = next;
        callback();
      });
      return () => {
        unsubscribeFolder();
        unsubscribeDocument();
      };
    },
  };
}
