---
"@md-editor/editor": patch
---

- 编辑器：链接目的地按语法统一解析并同时用于 `<a href>`、Cmd/Ctrl+点击与 Mod-Enter——GFM 裸 `www.…` 补 `http://`、裸邮箱与尖括号邮箱 `<z@example.com>` 补 `mailto:`、协议/URI 自动链接原样保留且不解码地址内实体；显式 Markdown 链接与引用定义目的地按 CommonMark 单遍反转义并解码字符引用（`&amp;` → `&`、`&amp;amp;` → `&amp;`、未知/非法实体保持字面量），已编码百分号内容不被改写。补全或解码后的目标统一复用既有安全协议白名单（解码后出现的危险协议、控制字符与协议相对地址仍 fail-closed），保留相对文档路径、query、fragment、锚点、普通点击 reveal 与 Markdown 源码不变。新增单元与浏览器验收覆盖 DOM href、点击、Mod-Enter、危险目标与桌面外壳打开目标拦截。
