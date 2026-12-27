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

function isWindowsPath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|[\\/]{2})/iu.test(path);
}

function pathIdentity(path: string): string {
  // Preserve literal backslashes in POSIX file names. Drive and UNC roots take
  // the same slash and prefix rules as the desktop file service.
  return isWindowsPath(path) ? normalizePath(path) : path;
}

function samePath(left: string, right: string): boolean {
  if (isWindowsPath(left) && isWindowsPath(right)) {
    return pathIdentity(left).toLowerCase() === pathIdentity(right).toLowerCase();
  }
  return left === right;
}

function filesFromTree(folder: MarkdownFolder) {
  const files = new Map<string, string>();
  const windowsAliases = new Map<string, string | null>();
  const visit = (node: MarkdownFolder["tree"]) => {
    if (node.kind === "markdown") {
      if (!samePath(node.path, folder.rootPath) && isSameOrChildPath(node.path, folder.rootPath)) {
        const id = `file:${pathIdentity(node.path)}`;
        if (files.has(id)) return;
        files.set(id, node.path);
        if (isWindowsPath(node.path)) {
          const alias = id.toLowerCase();
          // Windows can opt individual directories into case sensitivity.
          windowsAliases.set(alias, windowsAliases.has(alias) ? null : id);
        }
      }
    } else if (node.kind === "directory") {
      for (const child of node.children ?? []) visit(child);
    }
  };
  visit(folder.tree);
  return { files, windowsAliases };
}

/** Captures the displayed tree and the current editor buffer. There is no session-store port. */
export function createWorkspaceSearchPorts(host: WorkspaceSearchHost): WorkspaceSearchPorts {
  // Cache only membership by immutable tree identity. This map also guards each
  // read against a deletion/rename when the displayed tree is refreshed mid-query.
  const membersByFolder = new WeakMap<MarkdownFolder, ReturnType<typeof filesFromTree>>();

  function getScope(): WorkspaceSearchScope | null {
    const folder = host.getFolder();
    if (!folder) return null;
    let members = membersByFolder.get(folder);
    if (!members) {
      members = filesFromTree(folder);
      membersByFolder.set(folder, members);
    }
    const { files, windowsAliases } = members;
    const { filePath, documentGeneration, contentRevision, markdown } = host.getDocument();
    const exactId =
      filePath === null ? `untitled:${documentGeneration}` : `file:${pathIdentity(filePath)}`;
    const liveId =
      filePath !== null && isWindowsPath(filePath) && !files.has(exactId)
        ? (windowsAliases.get(exactId.toLowerCase()) ?? exactId)
        : exactId;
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
