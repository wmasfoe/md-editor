/**
 * @file document-identity.ts
 * @description MCP 工具结果里的**稳定文档身份**：会话内随机分配、与路径之间没有任何可推导关系。
 *
 * 为什么不用路径摘要：客户端已经拿到文件名（`documentTitle`），无盐的路径散列对它来说
 * 是可以离线枚举验证的——试几千个候选目录就能确认文件到底在 `~/Documents` 还是 `~/Work`，
 * 「不泄露文件系统布局」的承诺因此落空。这里改用随机 id：客户端仍能判断「还是同一篇吗」，
 * 但无法从 id 反推、也无法验证任何路径猜测。
 *
 * 边界：身份只用于相关性判断，**不是**授权依据。授权依然逐次绑定文档代际、内容版本、
 * 选区范围与选中原文（见 `authorization.ts`）。
 */

export interface DocumentIdentitySource {
  readonly filePath: string | null;
  readonly documentGeneration: number;
}

export interface DocumentIdentities {
  /** 同一篇文档（同一路径 / 同一未命名文档代际）在本次会话里始终得到同一个 id。 */
  idFor(document: DocumentIdentitySource): string;
}

/**
 * 创建身份登记表。id 由 `newId` 生成（默认随机 UUID），并按文档键复用。
 *
 * 键（路径本身、或未命名文档的代际）只作为内存里的复用依据，永远不会进工具结果。
 */
export function createDocumentIdentities(
  options: { readonly newId?: () => string } = {},
): DocumentIdentities {
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const ids = new Map<string, string>();

  return {
    idFor(document) {
      const key =
        document.filePath === null
          ? `untitled:${document.documentGeneration}`
          : `file:${document.filePath}`;
      const existing = ids.get(key);
      if (existing !== undefined) return existing;
      const id = `doc:${newId()}`;
      ids.set(key, id);
      return id;
    },
  };
}
