import type { DocumentSnapshot } from "@md-editor/core";
import { isSameOrChildPath, normalizePath, type MarkdownFolder } from "@md-editor/file-system";
import type {
  WorkspaceSearchCandidate,
  WorkspaceSearchPorts,
  WorkspaceSearchScope,
} from "./workspace-search-types";

type SearchSnapshot = Pick<
  DocumentSnapshot,
  "markdown" | "filePath" | "documentGeneration" | "contentRevision"
>;

interface WorkspaceSearchHost {
  readonly getFolder: () => MarkdownFolder | null;
  readonly getDocument: () => SearchSnapshot;
  readonly subscribeToFolder: (callback: () => void) => () => void;
  readonly read: WorkspaceSearchPorts["read"];
}

function pathKey(path: string): string {
  // Preserve literal backslashes in POSIX file names. Drive and UNC roots take
  // the same slash/prefix and case rules as the desktop file service.
  return /^(?:[a-z]:[\\/]|[\\/]{2})/iu.test(path) ? normalizePath(path).toLowerCase() : path;
}

function samePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

function filesFromTree(folder: MarkdownFolder): Map<string, string> {
  const files = new Map<string, string>();
  const visit = (node: MarkdownFolder["tree"]) => {
    if (node.kind === "markdown") {
      if (!samePath(node.path, folder.rootPath) && isSameOrChildPath(node.path, folder.rootPath)) {
        files.set(`file:${pathKey(node.path)}`, node.path);
      }
    } else if (node.kind === "directory") {
      for (const child of node.children ?? []) visit(child);
    }
  };
  visit(folder.tree);
  return files;
}

/** Captures the displayed tree and the current editor buffer. There is no session-store port. */
export function createWorkspaceSearchPorts(host: WorkspaceSearchHost): WorkspaceSearchPorts {
  // Cache only membership by immutable tree identity. This map also guards each
  // read against a deletion/rename when the displayed tree is refreshed mid-query.
  const membersByFolder = new WeakMap<MarkdownFolder, Map<string, string>>();

  function getScope(): WorkspaceSearchScope | null {
    const folder = host.getFolder();
    if (!folder) return null;
    let files = membersByFolder.get(folder);
    if (!files) {
      files = filesFromTree(folder);
      membersByFolder.set(folder, files);
    }
    const { filePath, documentGeneration, contentRevision, markdown } = host.getDocument();
    const liveId =
      filePath === null ? `untitled:${documentGeneration}` : `file:${pathKey(filePath)}`;
    const live = (path: string | null): WorkspaceSearchCandidate => ({
      kind: "live",
      id: liveId,
      path,
      markdown,
      documentGeneration,
      contentRevision,
    });
    const getCandidate = (id: string): WorkspaceSearchCandidate | undefined => {
      if (id === liveId && filePath === null) return live(null);
      const path = files.get(id);
      if (path === undefined) return;
      return id === liveId ? live(path) : { kind: "disk", id, path };
    };
    return {
      rootPath: folder.rootPath,
      candidates: {
        *[Symbol.iterator]() {
          const current = getCandidate(liveId);
          if (current) yield current;
          for (const [id, path] of files) {
            if (id !== liveId) yield { kind: "disk", id, path };
          }
        },
      },
      getCandidate,
    };
  }

  return {
    getScope,
    isSamePath: samePath,
    read: host.read,
    subscribeToRootChange(callback) {
      let rootPath = host.getFolder()?.rootPath;
      return host.subscribeToFolder(() => {
        const next = host.getFolder()?.rootPath;
        if (rootPath === next) return;
        rootPath = next;
        callback();
      });
    },
  };
}
