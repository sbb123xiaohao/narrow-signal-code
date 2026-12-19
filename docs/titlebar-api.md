# Narrow Signal 标题栏扩展 API v1

## 运行示例

在桌面端打开「插件 → 目录、创建、OpenClaw 兼容和导入」，导入 [Focus Title Bar](examples/titlebar-focus.json)，保存并启用。返回插件侧栏，勾选「允许更改此窗口的标题栏（将运行插件的 HTML、CSS 与脚本）」。左边会出现 Focus，中央搜索按钮会打开应用自己的命令搜索。也可以把文件放进默认插件目录再导入。主题插件还需选择「应用主题」。

## 清单与生命周期

在现有 nuvora-plugin-v1 清单中加入 titlebar。api 固定为 1，permission 固定为 ui.titlebar。items 可以为空，每个插件最多六个组件。安装、核心/项目范围和启停由现有插件管理器负责。授权绑定当前桌面配置、核心、项目、插件 ID 与修订号。渲染器根据当前清单自动注册，撤销授权、停用、删除、切换项目时自动注销。编辑或重新启用插件后需要再次授权。工具调用仍需各自原有审批。

| 字段 | 取值与用途 |
| --- | --- |
| id、label | 插件内唯一的小写标识、最长 48 字符的显示名称 |
| slot | left、center、right |
| order、hidden | 同一槽位内按整数 −100 至 100 升序排列，默认 0。hidden 为 true 时隐藏 |
| icon | search、settings、star，可省略 |
| action | search 打开命令搜索，settings 打开设置。省略为文本组件 |
| style、darkStyle | 基础样式与深色模式覆盖，均可省略 |
| background、foreground | 六位十六进制颜色，省略时使用应用配色。只指定背景时自动选择黑色或白色前景 |
| height | 40–64 个逻辑像素，默认 52 |
| buttons、icons | round 或 square。icons 为 outline 或 corners，控制客户端最大化图标 |
| layout | default 使用原布局，center-start 将中央槽提前，extensions 用扩展槽替换面包屑和常用操作。窄屏导航和窗口控制仍保留 |

同一槽位内 order 相等时按插件 ID、清单顺序显示。样式按插件 ID 合并，后一个插件覆盖同名属性；深色模式优先使用该插件的 darkStyle。移除组件可从 items 删除该项，也可用 hidden 暂时隐藏。

每项可选 widget 对象，html 为必填，css 和 script 可选。三者各限 12000 字符，width 为 32–320 像素，默认 120。widget 不与 action 同用。例如 html 可填写 `<button id="count">0</button>`，script 可绑定按钮点击。样式和脚本在组件的隔离页面中运行。MCP 和 OpenClaw 映射可以与组件共存，仍需单独授权标题栏权限。窗口命令继续由宿主提供并校验发送窗口和同源地址。

## 恢复与窗口管理

「插件 → 恢复默认标题栏」清除当前核心和项目的标题栏授权。退出桌面程序后以 --safe-titlebar 参数启动，本次运行忽略全部标题栏扩展，仍可在插件页恢复默认。无效声明会在保存时被拒绝；读取已授权扩展发生校验错误时，整条标题栏退回内置布局。

独立的 Solid Titlebar 组件接收导航与常用操作，WindowController 将四种窗口命令映射到当前 Electron BrowserWindow。隔离的 preload 只暴露限定接口，主进程检查当前窗口、主框架和本地服务来源。状态通过 Electron 窗口事件同步。浏览器访问工作区时不挂载窗口控制。拖动和边缘缩放交给窗口管理器。交互控件使用 no-drag。

Windows 使用 Window Controls Overlay 保留系统最大化按钮命中区域，以支持 Windows 11 Snap Layouts。扩展可调按钮颜色和栏高，原生按钮字形、悬停样式和点击范围由系统处理。macOS 和 Linux 的右上角保留最小化、最大化或还原、关闭三个窗口按钮。默认标题栏不额外显示全屏按钮。片头全屏选项和已有的窗口命令仍可使用。

## 验证

运行 npm run typecheck、npm test、npm run test:ui 和 npm run test:titlebar。最后一项用真实 Electron 测试授权、扩展挂载、撤销、更新、重新启动和安全模式，使用临时配置，不改动用户项目。

发布前应在 Windows 11 悬停最大化按钮并实际选择贴靠区域，在 macOS 验证全屏进入与退出，在 KDE Plasma 和 GNOME 的 X11、Wayland 会话检查空白区拖动、双击、四边四角缩放及跨显示器缩放。无显示器的自动化不能代替这些检查。

[Electron 窗口装饰](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar) · [窗口拖动](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions) · [Windows Snap Layouts](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/ui/apply-snap-layout-menu)
