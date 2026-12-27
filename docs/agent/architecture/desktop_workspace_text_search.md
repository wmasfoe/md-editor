# 桌面工作区正文搜索

本文供侧栏搜索和显式跳转接入，记录本地只读搜索的范围、结果和复验契约。

## 接入

从 `apps/desktop/src/app/search/desktop-workspace-search.ts` 导入 `createDesktopWorkspaceSearch`。每个搜索面板创建一个服务实例，查询更新时复用，组件卸载时调用 `dispose()`。服务自动取消切换或清空工作区之前的任务。面板可在去抖等待前调用 `cancel()` 使旧查询立即失效。面板在同根目录树刷新或编辑内容变化后可以重新查询，由宿主通过编辑器端口先提交仍待同步的输入。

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

批次携带根目录、代次、增量分组、问题样本和累计计数。分组按读取完成顺序递交，单份文档的命中按偏移排序。命中是原始 Markdown 换行归一后的 UTF-16 半开范围，行号从 1 开始。上下文携带原文 UTF-16 起点和裁剪标志，可用范围与上下文交集做高亮。未命名实时稿的 `path` 为 `null`，代际内的 ID 稳定。具名文件按树路径标识，重命名后的结果归入新路径。文件名和资产路径匹配继续使用文件树数据。

普通查询支持跨行、空格和大小写开关。大小写不敏感时使用 Unicode 简单折叠，连续命中采用不重叠计数。每文件最多返回 100 条预览，全局最多 1,000 条，问题样本最多 100 条。完成时总命中数、命中文档数和问题计数覆盖整轮已扫描范围，包括因预览配额而未显示的结果。查询超过 4,096 个 LF UTF-16 单元时返回 `query-too-long`。

## 跳转与失效

点击结果时，宿主先刷新编辑器的待提交改动。对需要切换文档的磁盘结果，沿用桌面保存确认，并在确认完成后调用 `await search.resolve(generation, group)`。遇到 `stale` 时刷新结果。服务在检查前后核对当前代次、根目录及最新树成员。实时稿检查当前文档代际与正文版本，磁盘结果使用同一受限读取复核规范路径与原始字节版本。

- `live` 的文档已打开。提交选区前再次确认当前路径、文档代际与正文版本。
- `disk` 返回本次通过复核的 `MarkdownDocumentFile`。显式打开流程可用它交给既有文档替换与基线接线。完成后确认当前根、已加载文档身份与版本，并核对编辑器的 LF 文本等于 `normalizeLineEndings(document.markdown)`，再应用命中范围。跨异步步骤时同时检查 `search.isCurrent(generation)`。

后台扫描和复核只用 `read_workspace_search_file`。这条命令不开放资产目录。原生层用工作区与目标的实际句柄约束边界，只读取受支持的普通 Markdown 文件。读取上限 2 MiB，多读一字节用于区分增长与恰达上限，再解码和计算版本。实时稿用同等 UTF-8 上限，空稿和超限稿仍占据同路径的覆盖位置。六个读取额度供各代次及复核共用，已经发出的 IPC 在返回时释放额度。

范围只来自当前打开的文件树和当前 `runtime.document`。该适配层不读取 Hot Exit 恢复库，也不持久化正文。没有工作区时返回 `no-workspace`。异步批次结果持有范围、短上下文和版本，服务不缓存磁盘正文。

合成数据规模、性能实测和复验命令见[桌面工作区正文搜索 A2 验证记录](../status/workspace_text_search_verification.md)。
