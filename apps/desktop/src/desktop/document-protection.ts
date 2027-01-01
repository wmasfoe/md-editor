import { invoke, isTauri } from "@tauri-apps/api/core";

type Request = {
  readonly path: string | null;
  readonly settled: Promise<boolean>;
  failed: boolean;
};

interface Protection {
  revision: number;
  request?: Request;
  readonly paths: Set<string>;
}

/** The local set also protects writes dispatched before the first native registration resolves. */
const protection = new Map<string, Protection>();

export function protectedDraftPaths(): string[] {
  return [...new Set([...protection.values()].flatMap((entry) => [...entry.paths]))];
}

export function setDraftProtection(documentId: string, path: string | null): Promise<boolean> {
  const entry = protection.get(documentId) ?? { revision: 0, paths: new Set<string>() };
  const previous = entry.request;
  if (previous?.path === path && !previous.failed) return previous.settled;
  if (!previous && path === null) return Promise.resolve(true);

  const revision = ++entry.revision;
  if (path !== null) entry.paths.add(path);
  protection.set(documentId, entry);
  const pending = isTauri()
    ? invoke<void>("set_document_protection", { documentId, revision, path })
    : Promise.resolve();
  const request: Request = {
    path,
    failed: false,
    settled: pending.then(
      () => {
        if (entry.request !== request) return false;
        entry.paths.clear();
        if (path !== null) entry.paths.add(path);
        return true;
      },
      (error: unknown) => {
        request.failed = true;
        console.warn("Could not register document protection", error);
        return false;
      },
    ),
  };
  entry.request = request;
  return request.settled;
}
