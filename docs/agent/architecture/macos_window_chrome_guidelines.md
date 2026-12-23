# macOS 窗口 Chrome 规范

用途：约束 Tauri macOS 窗口的 Overlay 标题栏、原生 traffic lights 位置、前端顶栏高度与拖拽区域，避免主窗口、设置窗口和后续新窗口出现细节不一致。

## 高度与基线（两套明确契约）

- **主编辑窗口**：自绘主顶栏与侧栏顶行统一 **40px（`h-10`）**；`--editor-overlay-top-inset` 为 40px；折叠态左缘把手容器从 `top-10`（40px）开始。主窗口原生交通灯**配置基线**为 `x=9`、`y=22`（按 Tao 算法期望按钮中心在距窗口顶 20px，即 40px 栏中心）。
  - **已知原生实测偏差（2026-12-23，本地隔离 `pnpm tauri dev`）**：Rust 侧 4 次启动刷新确认已将原生 titlebar container 设为 `origin.y=724, height=36`，但窗口稳定后 NSWindow container 被布局/绘制周期回写为默认 `origin.y=728, height=32`；红黄绿实际视觉中心在窗口顶约 **16 CSS px**（红 16.0 / 黄 15.75 / 绿 16.25），比 40px 顶栏中心 20px **偏高约 4px**。当前不宣称已垂直对齐，待后续单独排查原生回写；测试仅锁配置基线常量与 44px 辅助窗口隔离。
- **独立设置 / 关于窗口**：沿用原 **44px（`h-11`）** `AppTitleBar` 壳体与 `x=9`、`y=18` 原生交通灯基线（补偿保持 0）不变，**不跟随主编辑窗口 40px 变化**。
- 两类窗口共用同一水平基线 `x=9`；垂直基线显式分开维护（主窗口 `22`，独立辅助窗口 `18`）。新增窗口必须选择所属契约，禁止把主窗口的 `22` 直接套到 44px 辅助窗口，反之亦然。
- 这里的 `y` 不是普通 CSS 顶部坐标。Tauri/Wry 会把它作为 `traffic_light_inset` 处理；同一个 y 值在 `tauri.conf.json` 主窗口和 Rust 动态 `WebviewWindowBuilder` 创建的窗口里可能呈现出不同视觉位置。不要用 `(标题栏高度 - 按钮尺寸) / 2` 反推坐标；以实际原生日志/截图的按钮中心为准。主窗口 40px 配置基线：`y=22`（期望中心 20px，实测稳定后约 16px，存在约 4px 偏高，见上）；辅助窗口 44px 保持 `y=18`（原基线，不受主窗口 40px 改动影响）。
- 前端自绘标题栏复用 `AppTitleBar`：主编辑窗口传 `variant="main-editor"`（`h-10`）；独立设置 / 关于窗口使用默认 `standard`（`h-11`）。顶栏高度常量与 Tailwind 类统一由 `apps/desktop/src/app/window-chrome-metrics.ts` 维护。
- 设置窗口等动态创建窗口，必须显式记录相对**独立 44px 辅助基线**的补偿值，并用测试锁住各自基线。

## 修改入口

- 主窗口：`apps/desktop/src-tauri/tauri.conf.json` 的 `app.windows[0].trafficLightPosition`（当前 `x: 9, y: 22`）与 `window_chrome.rs` 的 `APP_MAIN_TRAFFIC_LIGHT_LEFT` / `APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET`。
- 独立辅助窗口：`apps/desktop/src-tauri/src/window_chrome.rs` 的 `AUXILIARY_WINDOW_TRAFFIC_LIGHT_VERTICAL_INSET`（当前 `18`），由 `settings_window.rs`、`about_window.rs` 引用并叠加各自补偿。
- 一致性保护：
  - `window_chrome.rs`：`frame_update_matches_tao_traffic_light_inset_rules` 锁定主窗口 40px 基线（`title_bar_height = 14 + 22 = 36`）与按钮 x 位置；
  - `settings_window.rs`：`dynamic_settings_window_keeps_independent_44px_traffic_light_baseline` 锁定设置窗口继续用 18px 辅助基线且不等于主窗口 22；
  - `about_window.rs`：`about_window_keeps_independent_44px_traffic_light_baseline` 锁定关于窗口同理。

## 标题栏内部布局契约（标题 vs 控制区）

`AppTitleBar` 是「标题 + 右侧控制区」的唯一实现，二者必须在**同一条 flex 行**里各占一条轨道：

- 标题区 `flex-1 min-w-0`，用剩余空间；控制区 `shrink-0`，宽度由内容决定，**不允许**改回
  `absolute right-2` 这类覆盖式定位。绝对定位的控制区不会挤占标题空间，长文件名会被画到按钮
  下面（真实缺陷：更新入口「发现新版本」盖住 `latex_and_mermaid_demo.md` 的尾部）。
- 顶栏根节点是 `@container`：控制区按**标题栏自身宽度**（而不是窗口宽度）选紧凑形态，
  因为侧栏展开会让标题栏比窗口窄约 272px。容器查询的量是内容盒宽度（已扣掉左右内边距）。
- 没有控制区时（设置窗口、关于窗口）右侧保留 76px 对称内边距，标题仍然视觉居中；
  有控制区时右侧内边距由控制区自带，标题在剩余空间里居中。
- 未保存红点：仅在当前文档存在未保存改动（`snapshot.isDirty`）时显示在文件名之前（6px 朱砂墨点，`data-testid="title-bar-dirty-dot"`）；已保存无改动文档不显示。红点与文件名作为一组在标题轨道内居中，不改变其他指示灯（更新 / AI / 听写）与文件名省略逻辑。
- 文件名省略用 CSS：主名 `text-overflow: ellipsis`，保留扩展名（`.md` / `.mdx` / `.markdown` / `.txt`）
  `shrink-0` 完整显示，拆分规则在 `apps/desktop/src/lib/file-display-name.ts`；完整名挂在
  `title` 上，被省略时主名获得 `tabIndex=0` 以便键盘聚焦。未保存标记 `*` 放在省略元素之外。
- 更新入口（`EditorTitleBarControls`）占控制区里的第一条轨道，位于词数微件左侧：标题栏
  可用宽度 ≥ 560px 显示短标签「有更新」，更窄降为图标；两种形态的 `title` / `aria-label`
  都是完整状态文案，点击统一走 `runEditorUpdateAction`。

几何回归：`apps/desktop/e2e/titlebar-update-overlap.spec.ts`、`apps/desktop/e2e/titlebar-dirty-dot.spec.ts`（真实 App 渲染）；
结构回归：`apps/desktop/tests/app/app-title-bar.test.ts`。

## 新增窗口时

1. 如果窗口使用系统默认标题栏，不需要套用本规范。
2. 如果窗口使用 overlay 标题栏，先确认是否能复用 `AppTitleBar` 并选择 `variant`。
3. 如果沿用主编辑窗口形态（40px，`variant="main-editor"`），交通灯配置基线使用 `x=9`、`y=22`（注意当前原生实测仍有约 4px 偏高偏差）。
4. 如果是独立 44px 辅助窗口（设置/关于/新的独立工具窗），交通灯沿用辅助基线 `x=9`、`y=18` 并明确记录补偿。
5. 给标题栏或非交互 header 区域保留可靠拖拽行为。
6. 修改后至少运行：
   - `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`
   - `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml window_chrome`
   - `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml settings_window`
