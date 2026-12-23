# macOS 窗口 Chrome 规范

用途：约束 Tauri macOS 窗口的 Overlay 标题栏、原生 traffic lights 位置和前端拖拽区域，避免主窗口、设置窗口和后续新窗口出现细节不一致。

## 统一规则

- macOS 窗口如果使用 `TitleBarStyle::Overlay` 或 `titleBarStyle: "Overlay"`，必须使用同一套 traffic-light 位置。
- 统一基准是主窗口视觉位置；新增窗口不要按自己的标题栏高度重新推导坐标。
- 主窗口配置参数：
  - traffic-light 左侧 inset：`9px`
  - traffic-light 垂直 inset：`18px`
- 动态设置窗口与关于窗口参数：
  - traffic-light 左侧 inset：`9px`
  - traffic-light 垂直 inset：`18px`
  - 水平与垂直补偿收敛为 `0px`，全窗口统一基准，彻底杜绝主窗口 resize 期间因基线冲突导致的按钮跳变与抖动。
- 这里的 `y` 不是普通 CSS 顶部坐标。Tauri/Wry 会把它作为 `traffic_light_inset` 处理；同一个 y 值在 `tauri.conf.json` 主窗口和 Rust 动态 `WebviewWindowBuilder` 创建的窗口里可能呈现出不同视觉位置。
- 不要用 `(标题栏高度 - 按钮尺寸) / 2` 这类公式重新计算。实际目标是让新窗口和主窗口的红黄绿按钮视觉对齐。
- 前端自绘标题栏继续优先复用 `AppTitleBar`，但原生按钮位置以主窗口 `trafficLightPosition` 为准。
- 设置窗口等动态创建窗口，必须显式记录相对主窗口的补偿值，并用测试锁住主窗口基线。
- 前端壳体高度契约（与原生交通灯基线分开维护）：
  - 主编辑窗口（`AppTitleBar` `variant="main-editor"`、侧栏顶行、`--editor-overlay-top-inset`、折叠态左缘把手容器起点）统一 **`40px`（`h-10` / `top-10`）**；
  - 独立设置 / 关于窗口沿用 **`44px`（`h-11`）** 壳体，不随主编辑窗口变化。
  - 高度、`h` 与 `top` 的 Tailwind 静态类统一由 `apps/desktop/src/app/window-chrome-metrics.ts` 导出，组件与测试不得另写硬编码类名/像素。
- 本轮仅调整前端壳体高度，不修改原生 traffic-light 配置（主窗口与动态窗口统一保持 `x=9`、`y=18`）；不得据此宣称原生按钮与 `40px` 顶栏视觉精确居中，原生位置调整必须先在真机单独验证。

## 修改入口

- 主窗口：`apps/desktop/src-tauri/tauri.conf.json` 的 `app.windows[0].trafficLightPosition`。
- 前端顶栏高度与派生的 `top` 类：`apps/desktop/src/app/window-chrome-metrics.ts`（主编辑窗口 `40px`，独立设置 / 关于窗口 `44px`）。
- 动态设置窗口：`apps/desktop/src-tauri/src/settings_window.rs` 的 `APP_MAIN_TRAFFIC_LIGHT_LEFT`、`APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET`、`SETTINGS_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION` 和 `SETTINGS_TRAFFIC_LIGHT_VERTICAL_COMPENSATION`。
- 一致性保护：`settings_window.rs` 里的 `dynamic_settings_window_tracks_main_window_traffic_light_baseline` 测试会校验动态窗口仍以主窗口配置为基线。

## 标题栏内部布局契约（标题 vs 控制区）

`AppTitleBar` 是「标题 + 右侧控制区」的唯一实现，二者必须在**同一条 flex 行**里各占一条轨道：

- 标题区 `flex-1 min-w-0`，用剩余空间；控制区 `shrink-0`，宽度由内容决定，**不允许**改回
  `absolute right-2` 这类覆盖式定位。绝对定位的控制区不会挤占标题空间，长文件名会被画到按钮
  下面（真实缺陷：更新入口「发现新版本」盖住 `latex_and_mermaid_demo.md` 的尾部）。
- 顶栏根节点是 `@container`：控制区按**标题栏自身宽度**（而不是窗口宽度）选紧凑形态，
  因为侧栏展开会让标题栏比窗口窄约 272px。容器查询的量是内容盒宽度（已扣掉左右内边距）。
- 没有控制区时（设置窗口、关于窗口）右侧保留 76px 对称内边距，标题仍然视觉居中；
  有控制区时右侧内边距由控制区自带，标题在剩余空间里居中。
- 未保存红点（`data-testid="title-bar-dirty-dot"`）与文件名末尾的 `*`（`data-testid="title-bar-dirty-mark"`）
  统一由 `isDirty` 单一来源派生：`isDirty=true` 时两者同时显示，`isDirty=false` 时两者都不渲染；
  主编辑窗口传入 `isDirty={!graphOpen && snapshot.isDirty}`，图谱打开时隐藏两者但保留文档未保存状态，
  干净资源预览（`openedAsset` 非空但无脏改动）不显示红点。
- 文件名省略用 CSS：主名 `text-overflow: ellipsis`，保留扩展名（`.md` / `.mdx` / `.markdown` / `.txt`）
  `shrink-0` 完整显示，拆分规则在 `apps/desktop/src/lib/file-display-name.ts`；完整名挂在
  `title` 上，被省略时主名获得 `tabIndex=0` 以便键盘聚焦。未保存标记 `*` 放在省略元素之外。
- 更新入口（`EditorTitleBarControls`）占控制区里的第一条轨道，位于词数微件左侧：标题栏
  可用宽度 ≥ 560px 显示短标签「有更新」，更窄降为图标；两种形态的 `title` / `aria-label`
  都是完整状态文案，点击统一走 `runEditorUpdateAction`。

几何回归：`apps/desktop/e2e/titlebar-update-overlap.spec.ts`（真实 App 渲染 + 注入更新状态）、
`apps/desktop/e2e/titlebar-dirty-dot.spec.ts`（主编辑窗口 40px、红点/`*` 与独立设置 / 关于窗口 44px 对比）；
结构回归：`apps/desktop/tests/app/app-title-bar.test.ts`。

## 新增窗口时

1. 如果窗口使用系统默认标题栏，不需要套用本规范。
2. 如果窗口使用 overlay 标题栏，先确认是否能复用 `AppTitleBar` 并选择 `variant`（主编辑窗口 `main-editor` 40px，独立辅助窗口 `standard` 44px）。
3. 如果是 `tauri.conf.json` 里的主窗口式配置，使用统一基线 `x=9`、`y=18`。
4. 如果是 Rust 动态 `WebviewWindowBuilder`，同样使用统一基线 `x=9`、`y=18`；原生基线保持不变，前端高度变化不得改写它。
5. 新增或修改前端壳体时只引用 `window-chrome-metrics.ts` 的常量与类，并补充窗口级高度回归。
6. 给标题栏或非交互 header 区域保留可靠拖拽行为。
7. 修改后至少运行：
   - `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`
   - `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml settings_window`
