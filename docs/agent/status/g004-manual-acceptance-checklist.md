# G004 实机验收：B 类人工清单
---

## 状态：B 类 7 项全部有结论，无待人工项

| 项 | 结果 | 证据类型 |
|---|---|---|
| B1 拼音候选窗 | 通过：组字时贴光标正下方；光标下移 8 次后窗口随之移动约 530 px | 截图 |
| B5 真实剪贴板 | 通过：PNG 落盘、引用正确、预览可见 | 截图 |
| B6 建图片目录 | 通过：文案逐字一致；点 Create Folder 建出 `docs/assets/` 并写入图片，引用为 `./assets/...` | 截图 |
| B7 自定义目录 + `${filename}` | 通过：两步落点与引用都正确，均未误建 `assets`（用 240×160 真图重做） | 文件系统 + 每步截图（`g004-b7-step1-pics.png`、`g004-b7-step2-filename.png`）+ 观测记录 `g004-b7-observed.txt` |
| B8 脏文档三选一 | 通过：Cancel / Save / Discard Changes 三分支逐一验证；Discard 后原文件 md5 未变 | 截图 + md5 |
| B12 长文手感 | **通过（需求方判定）**：600 段打开渲染正常；延迟 1k p95 30.7 ms、2k 67.6 ms 已量化 | 需求方决定 + 实测延迟 |
| B13 不可读文件 | 通过：状态栏提示清晰可读 | 截图 |

下面保留的是**操作方法**，供将来复验使用，不是待办事项。

### 1. ~~B8 的 Discard Changes~~ 已通过（自动化可做，方法记在下面）

已在实机验过：`t.md` 的 md5 前后都是 `14e08bef…`、磁盘内容未变、窗口切到 `u.md`。

**以后测任何对话框，不要按序号点 `window 1` 的按钮**——那三个是交通灯（close/zoom/minimize）。
对话框是窗口的 **sheet**：

```bash
osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to count sheets of window 1'
# 1
osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to get title of every button of sheet 1 of window 1'
# Save, Discard Changes, Cancel
osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to click button "Discard Changes" of sheet 1 of window 1'
```

这样就不需要真实鼠标，也不需要辅助功能权限（`click at` 那套会被拒 `-25211`）。

### 2. B1 的第二半（滚动后候选窗跟随）

用拼音在正文里输入 `nihao` 不选字 → 滚轮滚到别处 → 再输入 `nihao`。
预期：两次候选窗都贴着光标。**注意**：注入按键时前台必须是应用本身，否则按键会打进别的程序
（已踩过两次，见 B1 的「执行前提」）。

### 3. B12 长文手感

先造 fixture（600 段，约 86 KB、19806 词）：

```bash
python3 -c "
out=['# 长文手感测试']
for i in range(600):
    out.append(f'第 {i} 段落，用来测试长文档里连续打字、滚动与选词的手感。这里再放一点行内结构：**粗体**、\`代码\` 与 [链接](https://example.com/{i})。')
open('long.md','w').write('\n\n'.join(out))
"
```

打开 `long.md`，连续打字、滚动、选词。判据是**手感**（有无卡顿、光标是否跟手），只能人判。

### 已知的实测数字，供手感对照

门槛已于 2026-11-29 改为两层：**阻断线** 1k p95 ≤50 ms、2k ≤100 ms（实测 30.0 / 66.1，均通过，余量 20 / 34 ms）；**追踪目标**保留原 1k ≤33、2k ≤45（1k 达成，2k 差 21.1 ms，归 G005）。
所以长文档下打字能感到延迟是**已知且已量化**的问题，不属于意外。



G004 的 A 类（可自动化）现在是 **12/12**（含 A9 最小化后从 Finder 打开的窗口恢复）：从完全空白的 root 连跑两次全通过，每轮日志可核对。（此前记录的「三次 10/10」是在我手工准备好 fixture 的前提下跑出来的——脚本本身不创建 `plain.md` 等文件，空 root 会得到 4 个假失败，已修。）剩下 7 项判据是「屏幕上看到的结果对不对」，代理无法代替。

这份清单的目的：把「需要人工」变成「照着做 15 分钟」，并把每项的**预期文本**从源码取出写在这里，这样执行者不必读代码，也不必凭印象判断「大概对」。

## 准备

```bash
# 0) 关键：先确认没有正在运行的实例。
#
# `open -a ... --env` 只在**进程启动**时设置环境变量。应用已在运行时 open
# 会打印 "was already running and so the additional environment variables
# could not be set."，但**退出码仍是 0**，于是隔离根不生效、回落到真实的
# ~/Library/Application Support/md-editor —— 后面每一项验收都在污染你自己的
# 草稿和设置，而且不会有任何报错。这一步不能省。
pkill -f "Inkpoint GPUI Preview"; sleep 2

# 候选包（对应 HEAD 0bfcdc3e 之后仅文档/测试改动，二进制仍有效）
ROOT=$(mktemp -d /tmp/g004-manual.XXXXXX)
mkdir -p "$ROOT/data" "$ROOT/docs"
printf '# 测试文档\n\n第一段。\n\n第二段，用于测试输入。\n' > "$ROOT/docs/t.md"

# 1) 用隔离根启动，并立刻验证隔离真的生效（不要跳过验证）
open -a "target/gpui-preview/Inkpoint GPUI Preview.app" \
  --env "INKPOINT_DATA_ROOT=$ROOT/data" "$ROOT/docs/t.md"
sleep 5
pid=$(pgrep -f "Inkpoint GPUI Preview" | head -1)
ps eww -p "$pid" | tr ' ' '\n' | grep -qx "INKPOINT_DATA_ROOT=$ROOT/data" \
  && echo "OK 隔离生效: $ROOT/data" \
  || echo "FAIL 隔离未生效，停下，不要继续（会污染真实目录）"
```

**为什么要显式验证**：上面那条 `grep -qx` 是唯一能区分「真的隔离」和「静默回落」的检查。已实测两种失败形态——(a) 应用已在运行时 `--env` 被拒绝、退出码仍 0；(b) 先不带 `--env` 启动再补 `--env`，同样被拒绝。两种情况下 `INKPOINT_DATA_ROOT` 都不在进程环境里，而应用照常工作，看不出任何异常。

设置文件在 **`$ROOT/settings.json`**，**不是** `$ROOT/data/settings.json`。`resolve_data_root()`（`app_data.rs:36-48`）在覆盖路径是绝对路径时**直接返回该路径本身**，不再拼接 `data`；`data_path(root, "settings.json")` 就是 `root.join("settings.json")`。助记：`$ROOT/data/` 只用于 `session.json` 这类文档状态，`settings.json` 在根上。图片目录的键是 **`editor` 段下的 `imageDirectory`**，即 `{"editor":{"imageDirectory":"./assets"}}`，默认 `./assets`；写在顶层会被静默忽略（见 B7）。

**`INKPOINT_DATA_ROOT` 必须是绝对路径**（源码 `app_data.rs:40`）：相对路径会被静默忽略并打印 `Ignoring INKPOINT_DATA_ROOT: ... is not an absolute path.`，然后回落到真实的 `~/Library/Application Support/md-editor`——也就是说验收会污染你自己的草稿和设置。上面用 `mktemp -d` 得到的是绝对路径，照抄即可；**不要**改成 `./tmp` 之类。

---

## B1 拼音候选窗贴近光标

> **执行前提（实测踩过）**：必须确认前台是应用本身，且测试期间不要切走。用 `osascript keystroke`
> 注入时，若前台被切到别的程序（实测切到了 Chrome），按键会打进那个程序，应用收不到任何输入，
> 截图里也就没有候选窗——这时既不能判「通过」也不能判「缺陷」，只能判「无效测试」。每次按键前用
> `lsappinfo info -only name $(lsappinfo front)` 确认前台，并在按键后回读源文件确认文字真的进去了。

**操作**：在正文段落中间，用系统简体拼音输入 `nihao`，先不要选字。

**看什么**：候选窗是否出现在**光标正下方**，不是窗口角落、不是上一行位置。

**再做一次**：滚动文档（滚轮），让光标移到屏幕另一处，再输入 `nihao`，候选窗是否跟到新位置。

**判据**：两次候选窗都贴着光标。

**已由测试锁定的部分**（不必再查，实测均通过）：
- `bounds_for_range_returns_a_rectangle`：组字区间能拿到锚点矩形，不是 `None`
- `ime_anchor_and_hit_test_follow_scrolled_text`：滚动 96 px 后矩形 `origin.y` 恰好平移 `-96`，
  且用新矩形反查 `character_index_for_point` 仍得到**同一字符索引**（矩形跟着文字走，不是固定坐标）
- `character_index_for_point_resolves_through_the_clicked_leaf`：点击能解析到正确文档偏移

**只剩**：系统候选窗本身画在哪里。锚点矩形正确是必要条件，不是充分条件——窗口位置由 macOS 决定，
测试进程里没有真实输入法，无法断言。

## B5 真实剪贴板图片粘贴

**操作**：
1. 截图到剪贴板（`cmd+ctrl+shift+4`）或复制任意图片
2. 在编辑器里 `cmd+v`

**看什么**：
- 文档里出现 `![](./assets/xxx.png)` 或类似引用
- `$ROOT/docs/assets/` 下真的多了一个文件
- 图片在编辑器里**可见**（不是空白框）

**判据**：三样都对。测试只能模拟事件，不能证明 PNG 真的落盘且渲染。

**✅ 结果：通过（2026-11-29 实机取证）**

截图存证：[`evidence/g004-b5-image-pasted.png`](./evidence/g004-b5-image-pasted.png)

三样逐一核对：
1. **落盘**：`$ROOT/docs/assets/image-AwzR7L.png`，178 字节，与剪贴板里那张 PNG 的大小一致
2. **引用**：保存后磁盘上的 `t.md` 首行是 `![image](./assets/image-AwzR7L.png)`
3. **可见**：编辑器里渲染出红色图片（截图里标题上方那块），状态栏显示 `Image inserted`

**这次取证还顺带暴露了一个真实缺陷**（已在 `4328bd27` 修掉）：`insert_image_if_unchanged`
原本硬编码只接受 `./assets/` 前缀且要求全 ASCII，所以只要把 `imageDirectory` 配成
`./pics`、`${filename}`、绝对路径或含空格/中文的目录，**图片会写盘成功但引用永远插不进文档**。
B5 用的是默认目录，因此没踩到；B7 正好踩到这条路径。

## B6 图片目录确认对话框

**操作**：先删掉 `$ROOT/docs/assets`（如果存在），然后粘贴图片。

**预期文本**（源码 `workspace.rs:751`）：

```
标题：Create the image folder?
正文：The image would be copied to <路径>, which does not exist yet. Create it?
按钮：Create Folder / Cancel
```

**看什么**：
1. 弹出对话框，文案与上面一致，`<路径>` 指向 `$ROOT/docs/assets`
2. 点 **Cancel** → 文档内容**没有变化**，磁盘上**没有**创建 `assets` 目录

**判据**：文案可读且路径正确；取消后文档与磁盘都无副作用（源码注释承诺「Cancelling leaves the document and the filesystem exactly as they were」）。

**🟡 结果：对话框已实机确认，Cancel 分支只确认了一半（2026-11-29）**

截图存证：[`evidence/g004-b6-create-image-folder.png`](./evidence/g004-b6-create-image-folder.png)

已确认：
- 对话框确实弹出，标题 `Create the image folder?`、正文 `The image would be copied to
  /private/tmp/g004-b6.…/docs/assets, which does not exist yet. Create it?`、按钮
  `Create Folder` / `Cancel` —— **与源码逐字一致**
- 路径指向隔离根下的 `docs/assets`，正确
- 取消后：`t.md` 的 md5 未变（`3a8f164a…`），`assets` 目录**未创建**

**关闭方式**：用 Escape 键，不是点 Cancel 按钮（`osascript` 的 `click at` 被
「不允许辅助访问」拒绝，`-25211`）。**Escape 与 Cancel 走同一条路径，已由源码核实**：

| 步骤 | 位置 | 事实 |
|---|---|---|
| 1 | `workspace.rs:756` | 按钮表是 `&["Create Folder", "Cancel"]`，Cancel 的索引是 **1** |
| 2 | `gpui-pre-0.3.12/src/platform.rs:3006` | `"cancel"`（小写比较）→ `PromptButton::Cancel("Cancel")` |
| 3 | 同文件 `2988` | `is_cancel()` 仅对 `PromptButton::Cancel` 返回 `true` |
| 4 | `gpui-pre-macos-0.3.12/src/window.rs:1772-1776` | `if answer.is_cancel() { button.setKeyEquivalent("\u{1b}") }` —— **Escape 被绑成 Cancel 按钮的快捷键** |
| 5 | 同文件 `1769-1770` | 每个按钮 `setTag(ix)`，Cancel 的 tag 是 1 |
| 6 | 同文件 `1788-1793` | 完成回调把被触发的按钮 **tag** 发回：`done_tx.send(answer.try_into().unwrap())` |
| 7 | `workspace.rs:763` | 消费端 `if !matches!(answer, Ok(0))` → 视为取消 |

也就是说按 Escape 与点 Cancel 返回的是**同一个值 `Ok(1)`**，不可能分叉。B6 的取消分支
因此成立，不依赖「Escape 大概等于取消」的猜测。

**仍存的前提限制**：执行时这台机器正被人使用（前台切到了 Chrome），按键可能落在别的窗口上。
磁盘与文档状态确实未变，但严格说「应用确实收到了这次取消」这一点无法 100% 归因。
若要求绝对证据，需在机器空闲时重做一次。

## B7 自定义目录与 `${filename}`

**先说清楚：设置界面没有图片目录控件。** 全仓 `image_directory` 只出现在
`settings/preferences.rs`（读写）和 `workspace.rs`（使用）里，`settings/view.rs`
暴露的编辑器字段只有 `wysiwyg_font_size`、`prose_font_family`、`code_font_family`。
所以这一项**必须手改 `settings.json`**，没有别的入口。

**键的位置是嵌套的，写错层级会被静默忽略。** `load` 只读 `settings["editor"]`
（`preferences.rs:68`），不是顶层键：

```json
{ "editor": { "imageDirectory": "./pics" } }
```

写在顶层 `{"imageDirectory":"./pics"}` 不会报错，只会回落到 `./assets`，
于是这一项会因为「目录不对」被判不通过，而真正的原因是键放错了层。
两个方向都已由单测钉住（`image_directory_is_read_from_the_editor_section_only`、
`image_directory_round_trips_through_save`）。

**操作**（两次，各粘贴一张图；改完 `settings.json` 需重启应用生效）：
1. 把 `"editor"` 段里的 `imageDirectory` 设为 `"./pics"`，重启，粘贴 →
   看落点是否为 `$ROOT/docs/pics/`
2. 改成 `"${filename}"`（展开为无扩展名的文档名），重启，粘贴 →
   看落点是否为以文档名命名的目录

**看什么**：两次落点都符合预期，引用路径与实际文件位置一致（点引用能打开）。

**判据**：11 项单测已覆盖展开逻辑，这里只看「改完配置真的生效」。

## B8 脏文档时从 Finder 打开另一文件

**操作**：
1. 打开 `$ROOT/docs/t.md`，改几个字**不要保存**
2. 从 Finder 双击另一个 `.md` 文件（或 `open -a` 投递）

**预期文本**（源码 `workspace.rs:368`）：

```
标题：Keep your changes?
正文：Save this document before continuing, or discard the unsaved edits.
按钮：Save / Discard Changes / Cancel
```

**看什么**：分别试 **Cancel** 和 **Discard Changes** 两次：
- Cancel → 仍停在原文档，改动还在
- Discard Changes → 切到新文档，原文档磁盘内容**未变**（改动被丢弃而非写入）

**判据**：两个分支的最终状态都对。这是唯一无法从代码完全预判的交互之一。

## B12 长文手感

**操作**：打开一份长文档（可用 `cargo test --release -p inkpoint-editor-gpui --lib native_long_document_input_to_paint -- --ignored` 的 fixture，或自己造 500+ 段），连续打字、滚动、选词。

**看什么**：打字是否跟手（无明显迟滞感）；滚动是否流畅；选词拖拽是否跟得上。

**已知量化事实**（供参照，不是判据）：
- 1,000 段：p50 约 28.3 ms，p95 九次复测 8 次在 28.6–29.4 ms、1 次 34.8 ms（当时按旧单条门槛 33 判，现已改为追踪目标；阻断线是 50 ms）
- 2,000 段：p50 约 63–64 ms，**确定性超过 45 ms 门槛**
- 所以 2,000 段文档打字**会**有可感迟滞，这是已记录的未达标项（G005），不是新缺陷

**判据**：主观是否可接受。若明显卡顿，记录具体段落数与操作类型。

## B13 不可读文件的用户可见反馈

**操作**：

```bash
printf '# secret\n' > "$ROOT/docs/unreadable.md"
chmod 000 "$ROOT/docs/unreadable.md"
open -a "target/gpui-preview/Inkpoint GPUI Preview.app" "$ROOT/docs/unreadable.md"
```

**看什么**：窗口底部状态栏是否出现 `Open failed: <错误原因>` 且**清晰可读**。

**已由代码确认的部分**（不必再查）：
- 投递→消费链路正常（ingress 记录 `delivery:N urlCount:1` → `consumed N:0`）
- `load_document` 的 `Err` 分支产生 `Open failed: {error}`
- `chrome.rs:911` 的渲染条件是 `!matches!(status, "Ready" | "Saved" | "Opened folder")`，`Open failed:` 不在这三个值里，**一定会渲染**

**只剩**：这条消息在屏幕上是否清晰可读（字号 `text_xs`、颜色 `palette.muted` 是否太淡）。

**✅ 结果：通过（2026-11-29 实机取证）**

截图存证：[`evidence/g004-b13-open-failed.png`](./evidence/g004-b13-open-failed.png)

窗口底部状态栏实际显示 `Open failed: Permission denied (os error 13)`，白字、`text_xs` 字号，
在深色背景上清晰可读——不淡、不截断。路径与错误原因都完整。

**清理**：`chmod 644 "$ROOT/docs/unreadable.md"`。

---

## 两条已试过、不要重复的自动取证路径

| 路径 | 结果 |
|---|---|
| `screencapture -x` 截图 | PNG 尺寸正常（3024×1964）但**内容全黑** —— 见下方成因 |
| 辅助功能 API（`System Events` 读 `static text`） | `count of windows` 为 **0**，唯一可见元素是 `AXMenuBar` —— GPUI 未暴露辅助功能树 |

两条都因环境限制失败，不是应用缺陷。

**黑帧的成因是屏幕锁定，不是权限**（2026-11-28 复测纠正）：

```bash
# 前台是 loginwindow 而非应用
lsappinfo info -only name $(lsappinfo front)   # => "loginwindow"
# 直接读会话字典确认
swiftc -O - <<'EOF' -o /tmp/lockchk && /tmp/lockchk
import CoreGraphics; import Foundation
if let d = CGSessionCopyCurrentDictionary() as? [String: Any] {
    print(d["CGSSessionScreenIsLocked"] ?? "absent", d["kCGSSessionOnConsoleKey"] ?? "absent")
}
EOF
# => 1 1   （CGSSessionScreenIsLocked = 1）
```

这点必须写清：若按「无屏幕录制权限」去系统设置授权，**锁屏状态下授权完照样是黑帧**，会白花时间并误判成应用缺陷。执行本节任何一项前先确认 `CGSSessionScreenIsLocked` 为 0（即人已解锁并在机器前）。

## 记录结果

按 brief 第 4 检查点「实机证据缺项时保持待交付」，G004 在 B 类完成前不标记完成。执行完把每项结果（通过 / 不通过 / 现象）记到 `docs/agent/status/gpui-beta-interaction-fixes-evidence.md` 的 B 类表格（**不要**记到 `.omx/` 下——它被 `.gitignore` 排除，换台机器就看不到），然后 checkpoint G004。

## 证据作废判据（A 类实机证据什么时候必须重跑）

判据是**未签名构建产物的哈希**，不是看 diff 猜。规则：

1. 基准哈希必须在**打包目标目录**取：`CARGO_BUILD_TARGET=aarch64-apple-darwin cargo build --release -p inkpoint-gpui`
   之后对 `target/aarch64-apple-darwin/release/inkpoint-gpui` 取 sha256。
   `target/release/` 与 `target/aarch64-apple-darwin/release/` 编译同一份源码会得到**不同**哈希，
   因为构建路径被编进二进制（实测 `7e982503…` vs `699830cf…`）。
2. 打包出来的 `.app`/`.dmg` 里那个二进制**永不**等于新鲜构建的哈希（ad-hoc 签名会改字节），
   所以比对的是「打包前那次构建的哈希」，不是包内文件。
3. 只改测试或文档 → 哈希不变 → **A 类证据继续有效，不必重跑**。
4. 任何会进二进制的改动（生产代码）→ 哈希变化 → 旧候选包作废，必须重新打包并重新连跑两次。

这条规则在本分支上两个方向都触发过：**10 次**因为生产代码改动而重新打包（`docs/agent/status/evidence/g004-a-runs/` 下正好 10 个不同候选包、每包两次运行、共 20 份日志），另有多次因为只有测试或文档改动而**正确地没有**重跑（哈希实测不变）。
