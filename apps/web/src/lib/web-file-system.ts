import type { MarkdownFolder } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import {
  scanDirectory,
  type DirectorySnapshot,
  type FileSystemDirectoryHandleLike,
  type FileSystemFileHandleLike,
} from "./web-directory";

interface WindowWithFileSystemAccess extends Window {
  showDirectoryPicker?(options?: {
    mode?: "read" | "readwrite";
  }): Promise<FileSystemDirectoryHandleLike>;
  showOpenFilePicker?(options?: {
    types?: readonly { description?: string; accept: Record<string, readonly string[]> }[];
    multiple?: boolean;
  }): Promise<readonly FileSystemFileHandleLike[]>;
}

/**
 * 浏览器端现代 File System Access API 兼容性检测。
 * 目前 Chromium 内核浏览器（Chrome, Edge, Opera, Arc 等）原生支持，
 * Safari / Firefox 正在逐步实现。
 */
export const isFileSystemAccessSupported =
  typeof window !== "undefined" && "showDirectoryPicker" in window;

export type FileTarget =
  | {
      kind: "tree";
      path: string;
      root: FileSystemDirectoryHandleLike;
      handle: FileSystemFileHandleLike;
    }
  | { kind: "single"; path: string; handle: FileSystemFileHandleLike }
  | { kind: "import"; path: string; handle: null };

export interface OpenedFile {
  target: FileTarget;
  content: string;
}

/**
 * 浏览器本地文件系统管理器。
 * 通过 File System Access API 保持对用户本地工作目录句柄的引用，
 * 在前端实现文件树扫描、按需读取、原子写盘、重命名与删除。
 */
export class WebFileSystem {
  private directory: DirectorySnapshot | null = null;
  private refreshSequence = 0;

  // 图片资源同步高速缓存 (多重 Alias -> blob: 或 data: URL)
  private readonly assetUrlCache = new Map<string, string>();
  // 跟踪本会话中创建的所有 Object URL，以便适时释放内存
  private readonly createdObjectUrls = new Set<string>();
  // 异步加载图片完成后的通知订阅者
  private readonly assetChangeListeners = new Set<() => void>();
  // 目录与文件树变更通知订阅者（如外部复制粘贴新增、新建、删除、重命名）
  private readonly folderChangeListeners = new Set<(folder: MarkdownFolder | null) => void>();

  public hasOpenedFolder(): boolean {
    return this.directory !== null;
  }

  public getOpenedFolder(): MarkdownFolder | null {
    return this.directory?.folder ?? null;
  }

  /**
   * 订阅工作区文件树变更事件（新增图片、新建文件、删除等重新扫描后自动触发）
   */
  public onFolderChange(listener: (folder: MarkdownFolder | null) => void): () => void {
    this.folderChangeListeners.add(listener);
    return () => {
      this.folderChangeListeners.delete(listener);
    };
  }

  private notifyFolderChanged(folder: MarkdownFolder | null): void {
    for (const listener of this.folderChangeListeners) {
      try {
        listener(folder);
      } catch (err) {
        console.error("Error in folder change listener:", err);
      }
    }
  }

  /**
   * 订阅资源缓存更新事件（如异步图片加载就绪）
   */
  public onAssetCacheChange(listener: () => void): () => void {
    this.assetChangeListeners.add(listener);
    return () => {
      this.assetChangeListeners.delete(listener);
    };
  }

  private notifyAssetCacheChanged(): void {
    for (const listener of this.assetChangeListeners) {
      try {
        listener();
      } catch (err) {
        console.error("Error in asset change listener:", err);
      }
    }
  }

  /**
   * 释放所有由本实例创建的 Object URL，防止内存泄漏。
   */
  public revokeAllAssetUrls(): void {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const url of this.createdObjectUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // 忽略释放失败
        }
      }
    }
    this.createdObjectUrls.clear();
    this.assetUrlCache.clear();
  }

  /**
   * 关闭当前已打开的本地工作区并清理所有句柄与缓存。
   */
  public closeDirectory(): void {
    this.revokeAllAssetUrls();
    this.directory = null;
    this.refreshSequence++;
    this.notifyAssetCacheChanged();
    this.notifyFolderChanged(null);
  }

  /**
   * 弹出系统原生文件夹选择器，获取用户授权并构建文件树结构。
   */
  public async pickDirectory(): Promise<DirectorySnapshot | null> {
    if (!isFileSystemAccessSupported) {
      throw new Error(t("web.unsupportedFileSystem"));
    }

    const win = window as WindowWithFileSystemAccess;
    if (!win.showDirectoryPicker) {
      return null;
    }

    try {
      const handle = await win.showDirectoryPicker({
        mode: "readwrite",
      });

      return await scanDirectory(handle);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        return null;
      }
      throw err;
    }
  }

  /** 仅在调用方确认可以切换工作区后发布候选树和资源。 */
  public commitDirectory(next: DirectorySnapshot): void {
    this.refreshSequence++;
    this.revokeAllAssetUrls();
    this.directory = next;
    for (const [path, file] of next.assets) {
      try {
        this.registerAssetBlob(path, file);
      } catch (error) {
        console.warn("Failed to cache asset URL:", error);
      }
    }
    next.assets.clear();
    this.notifyFolderChanged(next.folder);
    this.notifyAssetCacheChanged();
  }

  public async refreshDirectory(isCurrent?: () => boolean): Promise<void> {
    const root = this.directory?.root;
    if (!root) return;
    const sequence = ++this.refreshSequence;
    const next = await scanDirectory(root);
    if (sequence === this.refreshSequence && (!isCurrent || isCurrent()))
      this.commitDirectory(next);
  }

  /**
   * 为图片文件或 Blob 生成浏览器可渲染的 Object URL 并登记至内部缓存。
   */
  public registerAssetBlob(path: string, fileOrBlob: Blob | File): string {
    let blobUrl = "";
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      blobUrl = URL.createObjectURL(fileOrBlob);
      this.createdObjectUrls.add(blobUrl);
    } else {
      // Node 测试环境或未实现 createObjectURL 的降级
      blobUrl = `blob:mock-asset/${encodeURIComponent(path)}`;
    }

    this.cacheAssetUrl(path, blobUrl);
    return blobUrl;
  }

  /**
   * 将 URL 按照绝对路径、根相对路径、点前缀相对路径与文件名多重别名存入高速缓存。
   */
  public cacheAssetUrl(path: string, url: string): void {
    const normalized = this.normalizePath(path);
    this.assetUrlCache.set(normalized, url);

    const noLeading = normalized.replace(/^\/+/, "");
    this.assetUrlCache.set(noLeading, url);
    this.assetUrlCache.set(`./${noLeading}`, url);

    const rootPath = this.directory?.folder.rootPath;
    if (rootPath) {
      const normalizedRoot = this.normalizePath(rootPath);
      if (normalized.startsWith(normalizedRoot)) {
        const relativeToRoot = normalized.slice(normalizedRoot.length).replace(/^\/+/, "");
        if (relativeToRoot) {
          this.assetUrlCache.set(relativeToRoot, url);
          this.assetUrlCache.set(`./${relativeToRoot}`, url);
        }
      }
    }

    // 单纯文件名索引（作为最后兜底）
    const fileName = normalized.split("/").pop();
    if (fileName && !this.assetUrlCache.has(fileName)) {
      this.assetUrlCache.set(fileName, url);
    }
  }

  /**
   * 从同步缓存中按多级别名检索对应的 Object URL。
   */
  public lookupAssetCache(key: string): string | null {
    if (!key) return null;
    const normalized = this.normalizePath(key);
    if (this.assetUrlCache.has(normalized)) {
      return this.assetUrlCache.get(normalized)!;
    }
    const noLeading = normalized.replace(/^\/+/, "");
    if (this.assetUrlCache.has(noLeading)) {
      return this.assetUrlCache.get(noLeading)!;
    }
    const withDot = `./${noLeading}`;
    if (this.assetUrlCache.has(withDot)) {
      return this.assetUrlCache.get(withDot)!;
    }

    // 检查是否有以 / + key 结尾的条目（如 assets/pic.png 匹配 /root/assets/pic.png）
    for (const [cachedKey, url] of this.assetUrlCache.entries()) {
      if (cachedKey.endsWith(`/${noLeading}`) || cachedKey === noLeading) {
        return url;
      }
    }
    return null;
  }

  /**
   * 同步解析 Markdown 图片源为浏览器可直接渲染的 URL（blob: / data: / http:）。
   * 对标桌面端 resolvePreviewImageSrc / convertFileSrc，满足 CodeMirror 同步 Decoration 计算要求。
   */
  public resolveImageSrc(source: string, documentPath?: string | null): string {
    if (!source) return source;

    const trimmed = source.trim();
    if (
      trimmed.startsWith("data:") ||
      trimmed.startsWith("blob:") ||
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("#")
    ) {
      return trimmed;
    }

    // 清理包裹的尖括号、query 参数与 hash 锚点
    let cleanSrc = trimmed;
    if (cleanSrc.startsWith("<") && cleanSrc.endsWith(">")) {
      cleanSrc = cleanSrc.slice(1, -1).trim();
    }
    const noQuery = cleanSrc.split(/[?#]/u)[0] ?? cleanSrc;
    try {
      cleanSrc = decodeURIComponent(noQuery);
    } catch {
      cleanSrc = noQuery;
    }

    cleanSrc = cleanSrc.replace(/\\/g, "/");

    // 1. 直查多重缓存
    const directHit = this.lookupAssetCache(cleanSrc);
    if (directHit) {
      return directHit;
    }

    // 2. 结合 documentPath 相对目录解析
    if (documentPath) {
      const docDir = this.dirname(documentPath);
      const resolvedWithDoc = this.resolvePath(docDir, cleanSrc);
      const docHit = this.lookupAssetCache(resolvedWithDoc);
      if (docHit) {
        return docHit;
      }
    }

    // 3. 结合工作区根目录解析
    if (this.directory?.folder.rootPath) {
      const rootResolved = this.resolvePath(this.directory.folder.rootPath, cleanSrc);
      const rootHit = this.lookupAssetCache(rootResolved);
      if (rootHit) {
        return rootHit;
      }
    }

    // 4. 按纯文件名检索
    const fileName = cleanSrc.split("/").pop();
    if (fileName) {
      const nameHit = this.lookupAssetCache(fileName);
      if (nameHit) {
        return nameHit;
      }
    }

    // 5. 若未在缓存中命中，但存在对应的 FileHandle，异步触发读取预热并通知监听器
    this.scheduleAssetLoad(cleanSrc, documentPath);

    return source;
  }

  /**
   * 异步检索并返回指定路径的 Object URL。
   * 优先使用已有的高速缓存，未缓存则从 FileHandle 异步加载。
   */
  public async getAssetUrl(path: string): Promise<string | null> {
    const cached = this.lookupAssetCache(path);
    if (cached) {
      return cached;
    }

    const directory = this.directory;
    if (!directory) return null;
    let handle = directory.files.get(path);
    if (!handle) {
      const normalized = this.normalizePath(path);
      for (const [key, candidate] of directory.files.entries()) {
        if (
          this.normalizePath(key) === normalized ||
          key.endsWith(`/${path}`) ||
          key.endsWith(path)
        ) {
          handle = candidate;
          break;
        }
      }
    }

    if (handle) {
      try {
        const file = await handle.getFile();
        if (this.directory !== directory) return null;
        return this.registerAssetBlob(path, file);
      } catch (err) {
        console.warn(`Failed to read asset file for ${path}:`, err);
      }
    }

    return null;
  }

  private scheduleAssetLoad(cleanSrc: string, documentPath?: string | null): void {
    void this.findAndLoadAsset(cleanSrc, documentPath).then((url) => {
      if (url) {
        this.notifyAssetCacheChanged();
      }
    });
  }

  private async findAndLoadAsset(
    cleanSrc: string,
    documentPath?: string | null,
  ): Promise<string | null> {
    const directory = this.directory;
    if (!directory) return null;
    const candidatePaths: string[] = [];
    if (documentPath) {
      candidatePaths.push(this.resolvePath(this.dirname(documentPath), cleanSrc));
    }
    candidatePaths.push(this.resolvePath(directory.folder.rootPath, cleanSrc));
    candidatePaths.push(this.normalizePath(cleanSrc));
    candidatePaths.push(cleanSrc.replace(/^\/+/, ""));

    for (const candidate of candidatePaths) {
      const handle = directory.files.get(candidate);
      if (handle) {
        try {
          const file = await handle.getFile();
          if (this.directory !== directory) return null;
          return this.registerAssetBlob(candidate, file);
        } catch (err) {
          console.warn("Failed to load asset file:", err);
        }
      }
    }

    const noLeading = cleanSrc.replace(/^\/+/, "");
    for (const [key, handle] of directory.files.entries()) {
      if (key.endsWith(`/${noLeading}`) || key.endsWith(noLeading)) {
        try {
          const file = await handle.getFile();
          if (this.directory !== directory) return null;
          return this.registerAssetBlob(key, file);
        } catch (err) {
          console.warn("Failed to load asset file by suffix:", err);
        }
      }
    }

    return null;
  }

  private normalizePath(p: string): string {
    return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  }

  private dirname(p: string): string {
    const normalized = this.normalizePath(p);
    const lastSlash = normalized.lastIndexOf("/");
    return lastSlash <= 0 ? "/" : normalized.slice(0, lastSlash);
  }

  private resolvePath(baseDir: string, relativePath: string): string {
    if (relativePath.startsWith("/")) {
      return this.normalizePath(relativePath);
    }
    const parts = [...baseDir.split("/"), ...relativePath.split("/")];
    const resolved: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") {
        resolved.pop();
      } else {
        resolved.push(part);
      }
    }
    return `/${resolved.join("/")}`;
  }

  /** 路径只用于在指定的树快照中定位。保存时必须使用此次读取的句柄。 */
  public async readFile(path: string, directory = this.directory): Promise<OpenedFile> {
    const handle = directory?.files.get(path);
    if (!directory || !handle) throw new Error(`File not found in opened workspace: ${path}`);
    const file = await handle.getFile();
    return {
      target: { kind: "tree", path, root: directory.root, handle },
      content: await file.text(),
    };
  }

  public getDirectory(): DirectorySnapshot | null {
    return this.directory;
  }

  /**
   * 在指定父目录下创建新的 Markdown 文件或子目录。
   */
  public async createItem(
    parentPath: string,
    name: string,
    kind: "markdown" | "directory",
  ): Promise<string> {
    const directory = this.directory;
    if (!directory) throw new Error("No directory handle open");
    let resolvedParent = parentPath;
    if (!directory.directories.has(resolvedParent)) {
      const lastSlash = resolvedParent.lastIndexOf("/");
      if (lastSlash > 0) {
        resolvedParent = resolvedParent.slice(0, lastSlash);
      } else {
        resolvedParent = directory.folder.rootPath;
      }
    }

    const parentHandle = directory.directories.get(resolvedParent);
    if (!parentHandle) {
      throw new Error(`Parent directory not found: ${parentPath}`);
    }

    const cleanName = name.trim();
    const newPath = `${resolvedParent}/${cleanName}`;

    if (kind === "markdown") {
      const fileHandle = await parentHandle.getFileHandle(cleanName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write("");
      await writable.close();
    } else {
      await parentHandle.getDirectoryHandle(cleanName, { create: true });
    }

    if (this.directory?.root === directory.root) await this.refreshDirectory();
    return newPath;
  }

  /**
   * 重命名文件或目录。
   */
  public async renameItem(path: string, newName: string) {
    const directory = this.directory;
    if (!directory) throw new Error("No directory handle open");
    const lastSlash = path.lastIndexOf("/");
    const parentPath = lastSlash >= 0 ? path.slice(0, lastSlash) : "";
    const parentHandle = directory.directories.get(parentPath);
    if (!parentHandle) {
      throw new Error(`Parent directory not found for: ${path}`);
    }

    const cleanNewName = newName.trim();
    const newPath = `${parentPath}/${cleanNewName}`;

    let fileHandle = directory.files.get(path);
    if (fileHandle) {
      // Chromium 111+ 支持 move API
      if (typeof fileHandle.move === "function") {
        await fileHandle.move(cleanNewName);
      } else {
        const oldFile = await fileHandle.getFile();
        const content = await oldFile.arrayBuffer();
        const newFileHandle = await parentHandle.getFileHandle(cleanNewName, { create: true });
        const writable = await newFileHandle.createWritable();
        await writable.write(content);
        await writable.close();
        const oldName = path.slice(lastSlash + 1);
        await parentHandle.removeEntry(oldName);
        fileHandle = newFileHandle;
      }
    } else {
      const dirHandle = directory.directories.get(path);
      if (!dirHandle) {
        throw new Error(`Item not found for renaming: ${path}`);
      }
      if (typeof dirHandle.move === "function") {
        await dirHandle.move(cleanNewName);
      } else {
        throw new Error(t("web.unsupportedDirRename"));
      }
    }

    return { path: newPath, handle: fileHandle };
  }

  /**
   * 删除文件或目录。
   */
  public async deleteItem(path: string): Promise<void> {
    const directory = this.directory;
    if (!directory) throw new Error("No directory handle open");
    const lastSlash = path.lastIndexOf("/");
    const parentPath = lastSlash >= 0 ? path.slice(0, lastSlash) : "";
    const parentHandle = directory.directories.get(parentPath);
    if (!parentHandle) {
      throw new Error(`Parent directory not found for: ${path}`);
    }

    const name = path.slice(lastSlash + 1);
    const isDir = directory.directories.has(path);

    await parentHandle.removeEntry(name, { recursive: isDir });
    if (this.directory?.root === directory.root) await this.refreshDirectory();
  }

  /**
   * 将剪贴板或拖拽的图片存储至本地 assets/ 目录。
   * 如果当前已打开本地文件夹：自动在根目录下创建 assets/ 文件夹并保存为二进制图片；
   * 如果未打开本地文件夹：转为 Base64 Data URL 字符串，无需写盘即插即用。
   */
  public async saveAssetImage(
    bytes: Uint8Array,
    mimeType: string,
    preferredName?: string,
  ): Promise<{ src: string; isLocalDisk: boolean }> {
    const ext = mimeType.split("/")[1] || "png";
    const timestamp = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "")
      .toLowerCase();
    const baseName = preferredName
      ? preferredName.replace(/\.[^.]+$/u, "").replace(/[^a-zA-Z0-9_-]/g, "_")
      : `image_${timestamp}`;
    const fileName = `${baseName}.${ext}`;

    const directory = this.directory;
    if (directory) {
      try {
        const assetsHandle = await directory.root.getDirectoryHandle("assets", { create: true });
        const fileHandle = await assetsHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(bytes);
        await writable.close();

        if (this.directory?.root !== directory.root)
          return { src: `./assets/${fileName}`, isLocalDisk: true };
        // 立即创建并注册 Object URL 高速缓存，确保插入 Markdown 后秒级同步渲染
        try {
          const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
          const blobUrl = this.registerAssetBlob(`assets/${fileName}`, blob);
          this.cacheAssetUrl(`./assets/${fileName}`, blobUrl);
          this.cacheAssetUrl(fileName, blobUrl);
          if (this.directory?.folder.rootPath) {
            this.cacheAssetUrl(`${directory.folder.rootPath}/assets/${fileName}`, blobUrl);
          }
        } catch (blobErr) {
          console.warn("Failed to create blob URL on saveAssetImage:", blobErr);
        }

        // 重新扫描以使文件树更新显示新图片
        if (this.directory?.root === directory.root) await this.refreshDirectory();
        return { src: `./assets/${fileName}`, isLocalDisk: true };
      } catch (err) {
        console.warn("Failed to write image to local assets folder, falling back to Base64:", err);
      }
    }

    // 降级：转换为 Base64 Data URL（同时兼容 Node 测试环境与全系浏览器）
    let base64Str = "";
    if (typeof Buffer !== "undefined") {
      base64Str = Buffer.from(bytes).toString("base64");
    } else {
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      base64Str = window.btoa(binary);
    }

    const dataUrl = `data:${mimeType};base64,${base64Str}`;
    this.cacheAssetUrl(fileName, dataUrl);
    this.cacheAssetUrl(`./assets/${fileName}`, dataUrl);
    return { src: dataUrl, isLocalDisk: false };
  }

  /**
   * 独立打开单个本地 Markdown 文件的便捷方法。
   */
  public async openSingleFile(): Promise<OpenedFile | null> {
    const win = window as WindowWithFileSystemAccess;
    if (win.showOpenFilePicker) {
      try {
        const handles = await win.showOpenFilePicker({
          types: [
            {
              description: t("web.markdownDocDescription"),
              accept: {
                "text/markdown": [".md", ".markdown", ".mdx"],
                "text/plain": [".txt"],
              },
            },
          ],
          multiple: false,
        });
        const handle = handles[0];
        if (!handle) {
          return null;
        }
        const file = await handle.getFile();
        const content = await file.text();
        return { target: { kind: "single", path: file.name, handle }, content };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return null;
        }
        throw err;
      }
    }

    // 传统 <input type="file"> 降级
    return new Promise((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".md,.markdown,.mdx,.txt";
      input.addEventListener("cancel", () => resolve(null));
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        void file
          .text()
          .then(
            (content) =>
              resolve({ target: { kind: "import", path: file.name, handle: null }, content }),
            reject,
          );
      });
      input.click();
    });
  }
}

export const webFileSystem = new WebFileSystem();
