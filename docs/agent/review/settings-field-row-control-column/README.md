# 设置页字段行控件列修复：评审证据

用途：记录 `fix/settings-field-row-control-column` 这次「设置页字段行标签被压成一字一行」
修复的前后实测数据与截图，供评审核对。结论性说明见 PR 描述，这里只放可复现的数字与图。

## 根因

1. `settingsInputClassName` 自带 `w-full`；
2. 字段行写成 `` `${settingsInputClassName} w-[220px] max-w-full max-[560px]:w-full` ``，
   Tailwind 把 `w-full` 排在任意值宽度之后，同 specificity 下固定宽度失效，控件吃掉整行；
3. 行容器是 `flex items-center justify-between`，控件吃掉整行后左列被压到 min-content，
   中文 min-content = 1 个字 → 逐字换行。

修法：宽度只给右侧控件列容器（`settingsFieldControlClassName`，固定 220px，
`<560px` 堆叠铺满），控件自己继续 `w-full`。令牌**只带宽度、不带任何 display 类**：
`<span>` 作为 flex 子项会被 blockify，外观页主题行保留自己的 `grid gap-2`，
因此不会出现两个 display 类按 Tailwind 生成顺序竞争的新隐患。
实测（1100×860 与 760×860）外观页主题行控件列 `display: grid` / `row-gap: 8px` / 宽 220px，
其余 11 处控件列均 220px、标签单行；`S-FIELD-1` 已把 `grid` 与 `8px` 锁住。

## 实测（Playwright，`/?window=settings`）

### 1100×860

| 页 | 标签 | 修复前 标签宽 / 标签高 | 修复前 控件宽 | 修复后 标签宽 / 标签高 | 修复后 控件宽 |
| --- | --- | --- | --- | --- | --- |
| 编辑器 | 正文字体 | 47 / 35（2 行） | 615 | 52 / 18（1 行） | 220 |
| 编辑器 | 代码字体 | 47 / 35（2 行） | 615 | 52 / 18（1 行） | 220 |
| 编辑器 | 图片资源目录 | 0 / 105 | 662 | 442（列宽）/ 18 | 220 |
| AI | 协议规范 | 47 / 35（2 行） | 615 | 52 / 18（1 行） | 220 |
| AI | Endpoint | 0 / 18 | 662 | 442（列宽）/ 18 | 220 |
| AI | Model | 38 / 18 | 624 | 38 / 18（1 行） | 220 |
| AI | API Key | 43 / 35（2 行） | 619 | 47 / 18（1 行） | 220 |
| 通用 | 界面语言 | 47 / 35（2 行） | 615 | 52 / 18（1 行） | 220 |
| 外观 | 亮色主题 | 52 / 18 | 240 | 52 / 18 | 220 |
| 外观 | 暗色主题 | 52 / 18 | 240 | 52 / 18 | 220 |

### 900×860 / 760×860

| 视口 | 标签 | 修复前 标签宽 / 控件宽 | 修复后 标签宽 / 控件宽 |
| --- | --- | --- | --- |
| 900 | 正文字体 / 代码字体 | 47（2 行） / 567 | 52（1 行） / 220 |
| 900 | 图片资源目录、Endpoint | 0 / 614 | 394（列宽） / 220 |
| 900 | 界面语言 | 47（2 行） / 567 | 52（1 行） / 220 |
| 760 | 正文字体 / 代码字体 | 45（2 行） / 429 | 52（1 行） / 220 |
| 760 | 图片资源目录、Endpoint | 0 / 474 | 254（列宽） / 220 |
| 760 | 协议规范 / 界面语言 | 45（2 行） / 429 | 52（1 行） / 220 |

`<560px`（实测 560 / 500 / 420 / 320）：字段行转上下堆叠，控件铺满整行
（440 / 360 / 260px），三个视口 `documentElement.scrollWidth - innerWidth` 均为 0。

### Web 设置弹窗（`apps/web`播放场 1280×900，共享同一份令牌）

| 标签 | 修复前 标签宽 / 控件宽 | 修复后 标签宽 / 控件宽 |
| --- | --- | --- |
| 正文字体 | 47（2 行） / 547 | 52（1 行） / 220 |
| 代码字体 | 47（2 行） / 547 | 52（1 行） / 220 |
| 当前编辑模式 | 67（2 行） / 527 | 78（1 行） / 220 |
| 亮色 / 暗色主题 | 52 / 240 | 52 / 220 |

`图片资源目录` 是 Desktop 独有行（`EditorSettingsPanel` 的 `assetsDirectory` 仅 Desktop 传入），
web 弹窗不渲染，因此该行只由桌面 e2e 覆盖。

## 截图

浅色（宣纸）：

- [AI 页](./light-ai.png)
- [编辑器页](./light-editor.png)
- [通用页](./light-general.png)

深色（炭焙）与 Web：

- [AI 页（深色）](./dark-ai.png)
- [Web 设置弹窗 · 编辑器页](./web-editor.png)

## 复跑

```sh
pnpm --filter @md-editor/desktop dev:e2e        # 127.0.0.1:4173
pnpm --filter @md-editor/desktop test:browser settings-window-layout
pnpm --filter @md-editor/web test:browser:settings
```
