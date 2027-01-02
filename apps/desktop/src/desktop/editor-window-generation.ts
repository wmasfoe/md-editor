let registration: Promise<number> | undefined;

/** The webview bootstrap owns registration, including across React remounts. */
export function registerEditorWindowGeneration(start: () => Promise<number>): Promise<number> {
  return (registration ??= start());
}

export function getEditorWindowGeneration(): Promise<number> {
  return registration ?? Promise.reject(new Error("The editor window has not registered."));
}
