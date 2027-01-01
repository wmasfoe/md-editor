<!-- docs-archive: historical -->

# 移动端双原生壳与保存边界

早期移动计划讨论共用的 Web 编辑器如何运行在 iOS 和 Android 中，哪些职责留给原生层。此页保留当时的方案验证边界。后续支持范围见[移动架构](../../architecture/mobile_support_architecture.md)和[发布流程](../../release/release_workflow.md)。

## 共享编辑器与独立系统能力

方案用两个原生壳承载同一份离线 Web 编辑器，复用 CodeMirror 及 Markdown 渲染。选择全部交给 Tauri 有利于共享持久化逻辑，但当时仍要解决输入法工具栏和系统分享的体验。另接一套原生跨端 JavaScript 运行时需要维持不同的宿主和编辑器绑定，因此没有作为这轮验证起点。iOS 的分享与文档接收、Android 的输入法和存储权限由各自原生壳接线，Web 层提供正文、目录和模式状态。

[公开桥接契约](../../architecture/mobile_support_architecture.md#3-双向类型安全通信协议-inkpointbridge)为原生宿主定义内容请求、未保存状态通知及保存响应。[iOS 保存实现](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/apps/mobile/ios/Sources/InkpointCore/Models/DocumentModel.swift#L224-L264)使用安全作用域权限和原子写入。[Android 保存实现](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/apps/mobile/android/app/src/main/java/com/inkpoint/editor/model/DocumentViewModel.kt#L249-L283)通过 SAF 的输出流写回，响应失败时返回。回包超时、离线包体、冷启动、桥接、分享和键盘交互仍需对应的双端真机记录。
