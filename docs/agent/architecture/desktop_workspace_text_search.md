# 桌面工作区正文搜索

本文供侧栏搜索和显式跳转接入，记录本地只读搜索的范围、结果和复验契约。

## 接入

从 `apps/desktop/src/app/search/desktop-workspace-search.ts` 导入 `createDesktopWorkspaceSearch`。窗口持有一个服务实例，在窗口卸载时调用 `dispose()`，收起搜索侧栏时可只取消查询。查询换词或重新启动时复用服务。显式打开工作区（包括重开同根）、关闭及切根会轮换文件树会话。普通刷新保留会话，并使旧查询的分组和累计计数失效。窗口可以用 `search.subscribeToScopeChange(onScopeChange)` 响应工作区、树或实时稿修订变化，清除失效批次并重查。通过现有编辑器端口提交待同步输入后再查询。

```ts
const search = createDesktopWorkspaceSearch();

function runSearch(query: string, caseSensitive: boolean) {
  clearDisplayedResults();
  const run = search.start({ query, caseSensitive }, (batch) => {
    if (!search.isCurrent(batch.generation)) return;
    appendGroupsAndIssues(batch.groups, batch.issues);
    updateProgress(batch.progress);
  });
  void run.done.then((result) => {
    if (search.isCurrent(result.generation)) finishSearch(result);
  });
  return run.generation;
}
```

批次携带根目录、代次、增量分组、问题样本和累计计数。有界的六文件窗口并行读取，按已确认的树序前缀递交。指向同一工作区内规范路径的多个树成员共享一个正文分组和计数，展示用首个有效成员。文件名和资产路径匹配继续按树成员逐条处理。单份文档的命中按偏移排序，范围是换行归一后的 UTF-16 半开范围，行号从 1 开始。上下文携带原文 UTF-16 起点和裁剪标志，可用范围与上下文交集做高亮。未命名实时稿的 `path` 为 `null`。具名分组的 `path` 是展示用树路径，`source.filePath` 是受限句柄核验的规范目标。

普通查询支持跨行、空格和大小写开关。大小写不敏感时使用 Unicode 简单折叠，连续命中采用不重叠计数。每文件最多返回 100 条预览，全局最多 1,000 条，问题样本最多 100 条。已识别规范目标的问题在查询结束时结算。任一别名可读（含零命中时），该目标只计一次扫描。全部跳过时，按树序第一项的问题计一次。未识别目标的问题仍按树成员计。完成时总命中数、命中文档数和问题计数覆盖整轮已扫描范围，包括因预览配额而未显示的结果。查询超过 4,096 个 LF UTF-16 单元时返回 `query-too-long`。

## 跳转与失效

`useFileTreeStore.getState().workspaceSession` 由主窗口拥有。显式打开工作区（含重开同一根）、清空工作区及切根成功时各增加一次。普通读取和同根树刷新保留会话。`beginWorkspaceNavigation()` 在用户动作开始时领取意图，文件和目录准备完成后由 `commitWorkspaceNavigation()` 同步提交。新意图、替换的文档及过期会话会使旧请求失效。

窗口操作守卫通过 `useDesktopEditorController({ ..., workspaceOperations })` 注入。`workspaceOperations.commitNavigation(commit)` 仅包裹同步提交，文件读取和用户确认留在守卫外。`workspaceOperations.whenIdle()` 只用于 `clearFolder(expectedSession)` 返回 `busy` 后重试。监听通过 `isAuthorizedWorkspaceRootMissing(owner.rootPath)` 核验已授权根状态，只有明确确认目录消失才清理。清理前复核原监听的根、会话、安装 ID 和同会话最近成功刷新，只有实际清理后才按原监听条件停止及提示。

显式激活文件名结果中的 Markdown 条目时，先调用 `await search.resolveTreeMember({ workspaceSession, path: entry.path, signal })`，再决定是否需要保存确认。`path` 取真实树条目的原样路径，树没有独立条目 ID。`disk.document` 是本次受限读取的完整文档及原始字节版本，可直接提交。`live` 是已打开文档且支持别名，不重复装载。两者都须在宿主提交入口同步检查 `result.isCurrent()`。`stale.reason` 提供失效、取消或读取原因。文件名激活没有正文命中范围，也不改变工作区。确认或捕获原点导致等待后，磁盘目标需再次受限复核同一规范路径和原始版本；中途变为实时稿时重新按 live 处理。图片继续用既有预览入口。

点击结果时，宿主先刷新编辑器的待提交改动。对需要切换文档的磁盘结果，沿用桌面保存确认，并在确认完成后调用 `await search.resolve(generation, group, signal)`。遇到 `stale` 时刷新结果。服务在检查前后核对当前代次、工作区会话及最新树成员。实时稿检查当前文档代际与正文版本，磁盘结果使用同一受限读取复核规范路径与原始字节版本。

- `live` 的文档已打开。提交选区前再次确认当前路径、文档代际与正文版本。
- `disk` 返回本次通过复核的文件快照，包含规范路径、原始正文和磁盘版本。显式打开流程可用它交给既有文档替换与基线接线。提交前最后一次同步检查 `search.isCurrent(generation)`、输入版本、会话、成员、目标和离开授权。切稿会使原查询代次自然失效，因此提交后绑定实际 `applied.snapshot` 的代际、修订、规范路径和原始版本，以独立输入版本与导航序号跟踪用户意图；自动重扫不算用户取消。等待 renderer 时反复核对端口、客户端、完整 LF 正文和命中范围，只有仍匹配才定位一次。换词、明确取消、再次导航、手动操作、切会话或修订改变均废止迟到定位，不能撤销已成功的切稿或丢失返回原点。

跨文件替换在异步确认、受限读取之后执行。集成层必须注入 `apps/desktop/src/app/runtime/workspace-operations.ts` 的窗口级 `tryAcquireNavigationCommit(expectedWorkspaceSession)`，在同一同步调用内完成最终复核和替换，并在 `finally` 释放；区间内不等待对话框、读取或渲染。B1 独立分支的会话与忙态预检不构成跨操作互斥，需在 A4 集成后验证拒绝、异常释放、切根和原生在途写入的互斥。

后台扫描和复核只用 `read_workspace_search_file`。原生层用工作区与目标的实际句柄约束边界，只读取受支持的普通 Markdown 文件。句柄规范路径等于当前稿时先返回元信息，实时稿参与匹配，包括通过可见别名找到的当前稿。空稿和超限稿仍占据覆盖位置。磁盘上限为 2 MiB，多读一字节用于区分增长与恰达上限，再解码和计算版本。六个读取额度供扫描、导航复核和原点复核共用，已发出 IPC 在返回时释放额度。取消或销毁会即时结算调用方，已在执行的读取依然计入额度。

## 返回原点

首次显式跨文件跳转的原点是窗口当前稿，可以没有搜索命中。窗口先暂记选区和视口，离开确认后、文档替换前调用 `captureOrigin()`。快速路径尝试当前稿的可见树成员或已有核验映射，并使用 `expectedVersionFor` 的权威磁盘版本。只有可信请求来源路径时，可用共享额度做一次元信息复核。以下示例在当前稿仍活跃时运行。

```ts
const provisionalOrigin =
  search.captureOrigin() ??
  (openedSourcePath
    ? await search.captureOriginFromSource({ sourcePath: openedSourcePath, signal })
    : null);
```

紧接着由宿主完成文档替换，只有实际成功的跳转才保留该不透明引用。确认放弃的具名稿只保留已验证的磁盘身份，宿主不保存放弃稿的位置。未命名稿、无可信版本或只有隐藏目标且没有可信成员路径时，捕获返回 `null`。中间跳转保持首个原点，取消、换词和收起侧栏保留它。请求路径可以来自窗口记录的实际打开来源，服务重验同次句柄的目标、工作区会话及实时稿修订。

```ts
const result = await search.resolveOrigin({ origin, signal });
if (result.kind === "disk") {
  await applyValidatedOrigin(result.document);
  search.releaseOrigin(origin);
}
```

原点复核使用最新树成员路径和同一读取额度，精确验证规范目标及原始字节版本。失败返回 `{ kind: "stale", reason }`。`live` 表示原点已是当前稿，宿主只在核对当前身份和修订后执行原位定位。显式结束、返回成功、会话更换和窗口销毁后释放引用。

范围只来自当前打开的文件树和当前 `runtime.document`。该适配层不读取 Hot Exit 恢复库，也不持久化正文。没有工作区时返回 `no-workspace`。异步批次结果持有范围、短上下文和版本，服务不缓存磁盘正文。

合成数据规模、性能实测和复验命令见[桌面工作区正文搜索 A2 验证记录](../status/workspace_text_search_verification.md)。
