# Narrow Signal 移动客户端

移动客户端连接同一个 Narrow Signal Sync 服务。支持邮箱密码、动态验证码和登录邮件验证。日常和工作各有独立的会话列表。客户端能创建会话、阅读最近消息和发送文字。是否为手机消息生成日常回复由服务管理员配置。工作核心的文件、工具、审批和项目目录仍由桌面工作区管理。

## 运行

- **移动网页**在同步服务的 `/mobile/`。浏览器可以添加到主屏幕。离线缓存仅含界面文件，消息和登录需要联网。
- **Android** 在 Android Studio 中打开 `android/`，使用 JDK 17、Gradle 8.11.1 和 Android SDK 35。构建调试包可运行 `gradle :app:assembleDebug`。应用最低支持 Android 8.0。
- **iOS 和 iPadOS** 在 Xcode 中打开 `ios/NuvoraMobile.xcodeproj`，选择 iOS 17 或更新版本的目标。模拟器构建不需要发布证书。真机及分发构建使用项目的 Signing & Capabilities 配置。

客户端要求同步服务使用可信的 HTTPS 地址。登录令牌保留在进程内存，重新启动需再次登录。应用只记住同步服务地址。发布到应用商店需要自己的应用标识、签名、商店资料和审核。

仓库中的 **Native validation** 工作流支持手动执行。Android 任务构建调试 APK 和未签名发布 AAB，并在模拟器安装和启动 APK。iOS 任务构建模拟器应用，安装并验证启动。商店和真机发布从各自平台的证书配置开始。
