# macOS 窗口 Chrome 规范

用途：约束 Tauri macOS 窗口的 Overlay 标题栏、原生 traffic lights 位置和前端拖拽区域，避免主窗口、设置窗口和后续新窗口出现细节不一致。

## 统一规则

- macOS 窗口如果使用 `TitleBarStyle::Overlay` 或 `titleBarStyle: "Overlay"`，必须使用同一套 traffic-light 位置。
- 统一基准是主窗口视觉位置；新增窗口不要按自己的标题栏高度重新推导坐标。
- 主窗口配置参数：
  - traffic-light 左侧 inset：`9px`
  - traffic-light 垂直 inset：`30px`
- 动态设置窗口与关于窗口参数：
  - traffic-light 左侧 inset：`9px`
  - traffic-light 垂直 inset：`30px`
  - 水平与垂直补偿收敛为 `0px`，全窗口统一基准，彻底杜绝主窗口 resize 期间因基线冲突导致的按钮跳变与抖动。
- **`30` 不是随手挑的数：`关闭按钮高度 14 + inset 30 = 44`，正好等于前端自绘顶栏的高度（`AppTitleBar` 的 `h-11 = 44px`，DESIGN.md §5.1）。**
  原生侧（`window_chrome.rs`）把 titlebar 容器高度设置成这个值，并在容器内把三颗按钮**垂直居中**，
  圆心因此落在距窗口顶 `22px`（= 顶栏中心），与侧栏切换钮的图标圆心共线。
  历史值 `18` 让容器只有 `32px`，AppKit 会把按钮钉在距窗口顶 `16px` 处，比顶栏中心高 `6px`。
- 这里的 `y` 不是普通 CSS 顶部坐标。Tauri/Wry 会把它作为 `traffic_light_inset` 处理成「容器高度 = 按钮高度 + y」；
  AppKit 本身**不会**跟着容器高度垂直居中三颗按钮，居中必须由原生侧显式做（见「修改入口」）。
- 不要用 `(标题栏高度 - 按钮尺寸) / 2` 这类公式重新计算目标圆心：容器高度由 inset 决定，
  圆心由原生居中决定；实际目标是让所有窗口的红黄绿按钮视觉对齐顶栏中心。
- 前端自绘标题栏继续优先复用 `AppTitleBar`，但原生按钮位置以主窗口 `trafficLightPosition` 为准。
- 设置窗口等动态创建窗口，必须显式记录相对主窗口的补偿值，并用测试锁住主窗口基线。

## 修改入口

- 主窗口：`apps/desktop/src-tauri/tauri.conf.json` 的 `app.windows[0].trafficLightPosition`（`x: 9`、`y: 30`）。
- 基线常量（所有窗口共用）：`apps/desktop/src-tauri/src/window_chrome.rs` 的
  `APP_MAIN_TRAFFIC_LIGHT_LEFT`、`APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET`（`30.0`）；
  `settings_window.rs` / `about_window.rs` 只在此基础上加补偿项（当前均为 `0`）。
- 垂直居中：同一个 `window_chrome.rs` 里的 `calculate_traffic_light_frame_update`
  计算容器高度与「按钮还需向下平移多少」，`apply_traffic_light_position_to_ns_window` 把它落到
  AppKit 按钮上（幂等：重复调用位移为 `0`）。主窗口在启动、live resize 结束与
  `ScaleFactorChanged` 后走这条路径。
- 动态设置 / 关于窗口：建窗后调用 `normalize_auxiliary_window_traffic_lights`，复用同一套居中，
  因此子窗口不会比主窗口高一截。
- 一致性保护（缺一不可）：
  - `settings_window.rs` 的 `dynamic_settings_window_tracks_main_window_traffic_light_baseline`、
    `about_window.rs` 的 `about_window_tracks_main_window_traffic_light_baseline`：子窗口基线必须等于主窗口配置；
  - `window_chrome.rs` 的 `configured_inset_keeps_container_as_tall_as_the_frontend_title_bar`：
    `14 + inset` 必须等于前端 `h-11` 的 `44`；
  - `window_chrome.rs` 的 `frame_update_matches_tao_traffic_light_inset_rules`：容器高度、
    按钮 x 位置与垂直位移（目标圆心 = 容器中心）必须同时成立。

## 标题栏内部布局契约（标题 vs 控制区）

`AppTitleBar` 是「标题 + 右侧控制区」的唯一实现，二者必须在**同一条 flex 行**里各占一条轨道：

- 标题区 `flex-1 min-w-0`，用剩余空间；控制区 `shrink-0`，宽度由内容决定，**不允许**改回
  `absolute right-2` 这类覆盖式定位。绝对定位的控制区不会挤占标题空间，长文件名会被画到按钮
  下面（真实缺陷：更新入口「发现新版本」盖住 `latex_and_mermaid_demo.md` 的尾部）。
- 顶栏根节点是 `@container`：控制区按**标题栏自身宽度**（而不是窗口宽度）选紧凑形态，
  因为侧栏展开会让标题栏比窗口窄约 272px。容器查询的量是内容盒宽度（已扣掉左右内边距）。
- 没有控制区时（设置窗口、关于窗口）右侧保留 76px 对称内边距，标题仍然视觉居中；
  有控制区时右侧内边距由控制区自带，标题在剩余空间里居中。
- 文件名省略用 CSS：主名 `text-overflow: ellipsis`，保留扩展名（`.md` / `.mdx` / `.markdown` / `.txt`）
  `shrink-0` 完整显示，拆分规则在 `apps/desktop/src/lib/file-display-name.ts`；完整名挂在
  `title` 上，被省略时主名获得 `tabIndex=0` 以便键盘聚焦。未保存标记 `*` 放在省略元素之外。
- 更新入口（`EditorTitleBarControls`）占控制区里的第一条轨道，位于词数微件左侧：标题栏
  可用宽度 ≥ 560px 显示短标签「有更新」，更窄降为图标；两种形态的 `title` / `aria-label`
  都是完整状态文案，点击统一走 `runEditorUpdateAction`。

几何回归：`apps/desktop/e2e/titlebar-update-overlap.spec.ts`（真实 App 渲染 + 注入更新状态）；
结构回归：`apps/desktop/tests/app/app-title-bar.test.ts`。

## 新增窗口时

1. 如果窗口使用系统默认标题栏，不需要套用本规范。
2. 如果窗口使用 overlay 标题栏，先确认是否能复用 `AppTitleBar`。
3. 如果是 `tauri.conf.json` 里的主窗口式配置，使用统一基线 `x=9`、`y=30`（容器高度 `44` 必须等于前端顶栏高度）。
4. 如果是 Rust 动态 `WebviewWindowBuilder`，同样使用统一基线 `x=9`、`y=30`，建窗后调用
   `normalize_auxiliary_window_traffic_lights` 让三颗按钮在容器内垂直居中。
5. 给标题栏或非交互 header 区域保留可靠拖拽行为。
6. 修改后至少运行：
   - `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`
   - `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml settings_window`
