# 移动/改名后的链接修复（二期）实现状态

- 需求：`.omx/specs/deep-interview-doc-link-updates.md`
- 规划：`.omx/plans/prd-doc-link-updates.md`、`.omx/plans/test-spec-doc-link-updates.md`
- 设计契约：[DESIGN.md](../../../DESIGN.md)（第 8.3 节「移动 / 改名后的链接修复」）
- 分支：`feature/link-updates-on-move`（PR #333）

## 已完成

1. **纯函数契约**：`formatReferenceTarget`、`inferReferenceTargetStyle`、`splitReferenceTargetSuffix`；`collectReferenceTargetCandidatesSync` / `resolveReferenceTargetSync`（与一期索引共用候选链）；`buildLinkUpdatePlan` / `mergeLinkUpdatePlans`。
2. **移动能力**：原生 `move_markdown_tree_item`；`rename_markdown_tree_item` 大小写只变的两步写入；`check_workspace_paths_exist` 批量存在性；FileService / 桌面适配器 / e2e 内存实现；文件树指针拖拽（4px、悬停展开、Esc、非法目标拒绝）；打开文档路径跟随。
3. **触发与计划**：索引 store 的 `scanGeneration` / `waitForReadyAfter`；移动前取样 baseline；移动后按双向映射反演、批量存在性、队列计划、Toast；根切换与空计划静默。
4. **应用与撤销**：原生 `apply_workspace_text_edits`（`expectedVersion`、rename 紧前复验、旧字节回滚）；只写勾选项；重新抽取 + occurrence 匹配；先磁盘后 buffer；磁盘成功即提交 journal；会话内一次撤销；冲突/路径缺失跳过并报告。
5. **UI**：`LinkUpdateDialog`（分组、行号、勾选、焦点陷阱、Esc）；Toast 12s / 撤销 8s；四语言 i18n。
6. **验证**：桌面单测 924、浏览器 e2e 346（新增 12 个链接修复用例，含 350 篇性能）、Rust 169；lint/typecheck/prettier/structure/build 全绿。

## 评审修复（orca-bots review @ 6038b41）

1. **Windows Rust 测试路径形态**：`tests.rs` 的 `canonical_test_directory` 先 `strip_verbatim_prefix`，期望值统一走 `test_path`（按 `/` 分段 join）——产品命令是逐段 `Path::join` 出来的 `\` 分隔路径，直接 `root.join("a/b")` 在 Windows 上会留下正斜杠，比较必然不等。
2. **新名字需要转义**：`formatReferenceTarget` 对**输出**自检，出现空格/`#`/`?`/`<`/`>`/裸 `%` 时强制按段百分号编码（尖括号地址只编码会破坏包裹的 `<`/`>`），不再只由原地址的 `encodeSegments` 决定。
3. **索引超时/失败不再静默**：等索引超时或整轮失败的条目进 `retryable` 并带 `cause`，索引下一轮 `ready`（代次晚于基线）时自动重算；整轮失败额外弹一条带「重试」的提示（`linksRepair.indexUnavailable`）。
4. **勾选不被计划刷新还原**：清单只给**新增的 edit key** 默认勾选，已有 key 沿用用户选择；关窗或队列清空后重置。

## 已知边界与后续

- 外部文件管理器的改名/移动不触发（folder watcher 无逐路径映射）。
- 目录链接末尾斜杠不保留（`docs/` → `archive/docs`，解析等价）。
- 链接字面大小写与真实文件不一致（大小写漂移）不主动改写，避免误判。
- 撤销只在当前会话有效；重启后不可撤销。
- 拖拽真实 WKWebView 手测（指针捕获修复）仍需在 macOS 桌面构建复核。
- 评审跟进项（本批未做）：批量写回滚不校验版本、未回滚文件没有撤销记录；`moveTreeItem` 无忙碌态；`packages/file-system/src/index.ts` 拒绝文案英文硬编码。

## 复核修复（#333 复核遗留 + 加固，分支 `fix/link-target-literal-percent`）

1. **字面 `%XX` 文件名写出坏链接（P1）**：`formatReferenceTarget` 对输出再做一次解码自检，
   `decodeReferencePath(encoded) !== pathText` 时改用「`%` 一律写 `%25`」重编（`encodePathSegment` 增加
   `preserveEscapes` 开关）；尖括号地址同样适用。`a%41b.md` → `a%2541b.md`，不再解到 `aAb.md`。
   新增 R8–R10 三条往返用例（`a%41b.md`、尖括号 `a%20b.md`、`%E4%B8%AD%E6%96%87.md`）。
2. **计划层守卫**：`buildLinkUpdatePlan` 产出编辑前验证「新地址（含原样拼回的 query/fragment）能解析回目标」，
   解不回去的编辑不产出（宁缺毋错）；新增 P22（用坏格式化实现强制触发守卫）。
3. **自动重算次数上限**：等索引超时/失败的重算加 `attempts` 计数（上限 3），超限改标 `exhausted` 并弹
   `linksRepair.indexTooSlow` 手动重试提示，杜绝「扫描总超时」工作区的空转循环；手动重试重置计数。新增 S2d。
4. **勾选身份改 `sourcePath + occurrence`**：`linkUpdateEditKey` 不再用 `targetRange`——清单开着时源文档被编辑
   或自动重算产出新计划，同一引用拿到新 range 不再被当成「新增行」重新勾上；apply 本来就用 occurrence 定位。
   计划内去重仍按「源文档 + 地址范围」（引用式定义与使用共用一行）。新增 C6d。
5. **#5 旧树扫描产出旧路径计划**：索引 store 增加目录树修订号（`treeRevision` 每次树换新单调递增，
   每轮扫描同段记录它读到的 `scanTreeRevision`）；链接修复在移动后取样修订号，等待条件同时要求
   「读到的树不早于移动后那一版」；旧扫描的晚到结果不再覆盖新状态（`runScan` 按代次校验）。新增 S2e。
6. **验证**：file-system 163、desktop 934 单测；lint / typecheck / test / test:rust 全绿。

## 复核修复（PR #336 评审「暂缓合并」意见，分支 `fix/link-target-literal-percent`）

1. **`exhausted` 终态不再被静默吞掉 / 静默清除**：`RetryableLinkUpdate` 增加 `notified` 标记；
   原「只在丢弃那一刻弹一次」的 `notifyIndexUnavailable` 换成 `notifyPendingRetryable`——队列排空、
   清单收起（`dismissDialog`）、应用结束、索引状态变化时都会重新扫一遍「还没提示过」的失败记录并补弹，
   每条只弹一次。`applyPendingPlan` 成功后改走 `resetAppliedQueue`：只清空本次已应用的队列项，
   未提示过的 `retryable` 保留并在清单收起后补弹重试入口。新增 S2f / S2g / apply 用例。
2. **引用式链接的身份取定义那一条**：`buildLinkUpdatePlan` 按 `rangeKey` 去重时优先保留
   `kind === "reference-definition"` 作为 `occurrence`（`line` 仍保留首个 use 的行号，UI 展示不变）；
   `rewriteDocument` 同 `targetRange` 冲突改为**后项覆盖**，避免旧计划 first-wins 写进旧目标。
   新增 P24 / P25 / P26 / A17。
3. **第 3 次尝试撞上整轮扫描失败时不再误报「刷新太慢」**：`exhausted` 同样检查
   `indexStore.getState().status === "error"`，为真时优先提示 `linksRepair.indexUnavailable`。新增 S2h。
4. **真实 `reference-index-store` 回归测试**：树换新时 `treeRevision` 先于扫描前进并写入
   `scanTreeRevision`；`waitForReadyAfter(..., afterTreeRevision)` 拒绝旧树 ready；
   `runScan` 晚到异常被 `scanGeneration !== generation` 拦截（S1f，同步抛错 + 新一代扫描已启动）；
   `retryDroppedWhenIndexReady` 忽略旧树 ready、不白烧 `attempts`（S2i）。
5. **`formatReferenceTarget` 解析链路自检**：输出除「解码后还原」外，再经 `parseReferenceTarget`
   验证不被判成外部协议 / 纯锚点；POSIX 下含冒号的名字（`foo:bar.md`、`foo:bar/b.md`）按段编码成
   `%3A`（不退回尖括号：尖括号会让计划层拼回的 query/fragment 失去解析语义）。重编也救不回来时
   （如 `//host/share/x.md`）保留原输出，由计划层往返守卫兜底。新增 R11–R13。
