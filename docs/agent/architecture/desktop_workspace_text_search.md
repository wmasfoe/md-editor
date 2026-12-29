# 桌面工作区正文搜索

本文供侧栏搜索和显式跳转接入，记录本地只读搜索的范围、结果和复验契约。

## 接入

从 `apps/desktop/src/app/search/desktop-workspace-search.ts` 导入 `createDesktopWorkspaceSearch`。窗口持有一个服务实例，在窗口卸载时调用 `dispose()`，收起搜索侧栏时可只取消查询。查询换词或重新启动时复用服务。显式打开工作区（包括重开同根）、关闭及切根会轮换文件树会话。除已验证的首存交接外，有序 Markdown 成员变更时，窗口通过 `search.subscribeToScopeChange(onScopeChange)` 废止旧批次并重新查询。相同成员的目录刷新在当前代次复核规范路径与磁盘字节版本，未变化的文件复用原命中。首次查询前通过编辑器端口提交待同步输入。

```ts
const search = createDesktopWorkspaceSearch();

function runSearch(query: string, caseSensitive: boolean) {
  clearDisplayedResults();
  const run = search.start({ query, caseSensitive }, (batch) => {
    if (!search.isCurrent(batch.generation)) return;
    if (batch.replace) replaceGroupsAndIssues(batch.groups, batch.issues);
    else appendGroupsAndIssues(batch.groups, batch.issues);
    updateProgress(batch.progress);
  });
  void run.done.then((result) => {
    if (search.isCurrent(result.generation)) finishSearch(result);
  });
  return run.generation;
}
```

批次携带根目录、代次、代次内的结果修订号、增量分组、问题样本和累计计数。初扫结算时，客户端沿用已到达的较新修订的计数。有界的六文件窗口并行读取，按已确认的树序前缀递交。指向同一工作区内规范路径的多个树成员共享一个正文分组和计数，展示用首个有效成员。文件名和资产路径匹配继续按树成员逐条处理。单份文档的命中按偏移排序，范围是换行归一后的 UTF-16 半开范围，行号从 1 开始。上下文携带原文 UTF-16 起点和裁剪标志，可用范围与上下文交集做高亮。未命名实时稿的 `path` 为 `null`。具名分组的 `path` 是展示用树路径，`source.filePath` 是受限句柄核验的规范目标。

活动稿的修订、文档切换与保存回执不改变查询代次。服务在约 200ms 未收到正文变化且编辑器退出 IME 合成后，重算最新活动稿的贡献。离开旧稿时恢复其已验证的磁盘贡献，缺少该贡献时仅重读受影响成员。未打开的恢复草稿不参与。每个候选项保留精确计数、问题及至多每文件配额的短预览，以便按树序重算全局配额，补足前面分组删除后能显示的预览，无需重扫未变化的文件。首次扫描仍实时递交流式前缀。文件修订与目录复验的结果提交前核对各自时序。切稿或输入期间已陈旧的范围不可跳转，视图直到静默更新结算才替换相应结果。

普通查询支持跨行、空格和大小写开关。大小写不敏感时使用 Unicode 简单折叠，连续命中采用不重叠计数。每文件最多返回 100 条预览，全局最多 1,000 条，问题样本最多 100 条。已识别规范目标的问题在查询结束时结算。任一别名可读（含零命中时），该目标只计一次扫描。全部跳过时，按树序第一项的问题计一次。未识别目标的问题仍按树成员计。完成时总命中数、命中文档数和问题计数覆盖整轮已扫描范围，包括因预览配额而未显示的结果。查询超过 4,096 个 LF UTF-16 单元时返回 `query-too-long`。

## 跳转与失效

`useFileTreeStore.getState().workspaceSession` 由主窗口拥有。显式打开工作区（含重开同一根）、清空工作区及切根成功时各增加一次。普通读取和同根树刷新保留会话。`beginWorkspaceNavigation()` 在用户动作开始时领取意图，文件和目录准备完成后由 `commitWorkspaceNavigation()` 同步提交。新意图、替换的文档及过期会话会使旧请求失效。

窗口操作守卫通过 `useDesktopEditorController({ ..., workspaceOperations })` 注入。`workspaceOperations.commitNavigation(commit)` 包裹实际导航和清理的同步提交，读盘、用户确认和根状态探测在守卫外。清理没获得准入且归属仍有效时，`workspaceOperations.whenIdle()` 释放等待。随后重新核对导航、根、会话、安装 ID 与最近成功刷新，再探测根状态。只有原生明确确认原目录消失，且实际清理后，才按原监听条件停止及提示。存在或未知的根保留复核能力，已经恢复的目录可在同会话使用新监听 ID。

显式激活文件名结果中的 Markdown 条目时，先调用 `await search.resolveTreeMember({ workspaceSession, path: entry.path, signal })`，再决定是否需要保存确认。`path` 取真实树条目的原样路径，树没有独立条目 ID。`disk.document` 是本次受限读取的完整文档及原始字节版本，可直接提交。`live` 是已打开文档且支持别名，不重复装载。两者都须在宿主提交入口同步检查 `result.isCurrent()`。`stale.reason` 提供失效、取消或读取原因。文件名激活没有正文命中范围，也不改变工作区。确认或捕获原点导致等待后，磁盘目标需再次受限复核同一规范路径和原始版本；中途变为实时稿时重新按 live 处理。图片继续用既有预览入口。

点击结果时，宿主先刷新编辑器的待提交改动。对需要切换文档的磁盘结果，沿用桌面保存确认，并在确认完成后调用 `await search.resolve(generation, group, signal)`。遇到 `stale` 时拒绝该次跳转。服务在检查前后核对当前代次、工作区会话及最新树成员。实时稿检查当前文档代际与正文版本，磁盘结果使用同一受限读取复核规范路径与原始字节版本。

- `live` 的文档已打开。提交选区前再次确认当前路径、文档代际与正文版本。
- `disk` 返回本次通过复核的文件快照，包含规范路径、原始正文和磁盘版本。显式打开流程可用它交给既有文档替换与基线接线。提交前最后一次同步检查 `search.isCurrent(generation)`、输入版本、会话、成员、目标和离开授权。提交后绑定实际 `applied.snapshot` 的代际、修订、规范路径和原始版本，以独立输入版本与导航序号跟踪用户意图。等待 renderer 时反复核对端口、客户端、完整 LF 正文和命中范围，只有仍匹配才定位一次。换词、明确取消、再次导航、手动操作、切会话或修订改变均废止迟到定位，不能撤销已成功的切稿或丢失返回原点。

跨文件替换在异步确认、受限读取之后执行。未命名稿首存改变同一会话的成员时，仅原稿同代同修订且已验证落盘、输入与两类导航意图仍有效，才可按最新树对原目标执行一次受限读取。目标的规范路径、原始字节版本和 LF 命中范围必须仍与点击时一致，目标变为当前稿也会拒绝替换。集成层通过 `apps/desktop/src/app/runtime/workspace-operations.ts` 的窗口级 `tryAcquireNavigationCommit(expectedWorkspaceSession)` 在同一同步调用内完成最终复核和替换，并在 `finally` 释放；区间内不等待对话框、读取或渲染。

已完成查询可在一次「保存并继续」中迁移同一未命名稿。服务把「安全复用旧命中」与「暂留旧视图待重验」分开判定。复用旧命中必须证明同一会话、保存检查点、原树发布快照和同一发布请求，且 Markdown 成员只多出保存路径；其余成员必须仍是同一树路径上有高精度变更戳、已提升为磁盘贡献的完整分组，前后树文件对象及戳一致。满足时仅复读实际保存路径，核验规范路径、原始版本、LF 正文和文件戳后原子替换未命名贡献，保留结果行身份及全局预览配额；导航目标仍独立受限复读。skipped/issue 成员（超限、无效 UTF-8、读取失败、缺失等）、别名或戳不一致等缺少可复用证据的成员绝不复用旧命中。
首存交接还依赖两个明确的时序契约：其一，已验证保存的文档快照通知须先于文件夹发布被观察到（旧树仍为当前树），以便在交接上记录已验证检查点；文件夹发布时再凭同步发布凭证核对同一新树。顺序反转、快照与目录通知合并为一次事件、迟到快照或跨会话时，交接直接拒绝并安全回退到整体失效与全量重读，不保留猜测结果。其二，`savePublication` 凭证仅在同一次 `set({ folder })` 的同步通知窗口内通过 `getWorkspaceSearchSavePublication` 可见，`finally` 立即清除；只有该同步调用栈内的订阅者能读到它，异步、批处理或下一事件循环的通知都会读到 `undefined`，必须按无法证明处理并回退到失效重扫。实现与契约回归见 `file-tree-store.ts`、`workspace-search.ts` 及对应单测。

正常同会话首次保存即使无法复用旧命中（含 skipped/issue、别名与无可靠变更戳的兼容宿主），仍会废止旧代次、重新读取全部成员并发出 `first-save-reverify`：仅当窗口确认同工作区、同查询、大小写与输入版本未变且该失效正由同一未命名稿的成功首存触发时，视图层可把上一完成投影保留为不可交互占位，维持滚动锚点、跳过计数与错误诊断，待新代次完整结算后一次替换；取消、失败、超时、清空查询、关闭、切会话或新输入/导航意图须立即释放占位。外部监听信号、并发目录刷新、改指/改名与树路径或变更戳冲突、跨会话、发布证明不匹配或身份不可确认时仍直接失效，不允许进入占位保留。原生 Unix 从既有树元数据及已打开搜索句柄取得无损变更戳；粗粒度或其他无法提供可靠戳的平台不启用正文迁移，只走上述不可操作占位重验；常规建树没有新增逐文件打开或读取。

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

紧接着由宿主完成文档替换，只有实际成功的跳转才保留该不透明引用。确认放弃的具名稿只保留已验证的磁盘身份，宿主不保存放弃稿的位置。未命名稿、无可信版本或只有隐藏目标且没有可信成员路径时，捕获返回 `null`。首次点击未命名稿时可先保留视口，该稿首存且跨文件跳转成功后，原点绑定已验证的保存路径与版本。中间跳转保持首个原点，取消、换词和收起侧栏保留它。请求路径可以来自窗口记录的实际打开来源，服务重验同次句柄的目标、工作区会话及实时稿修订。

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
