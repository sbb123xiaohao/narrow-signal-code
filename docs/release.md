# 发布 Narrow Signal

## 生成签名更新目录

准备发布者持有的 Ed25519 私钥和同站点 HTTPS 文件托管。构建源码包后生成可上传目录。

```sh
npm ci
npm run build
npm run package:source
NUVORA_RELEASE_SIGNING_KEY_FILE=/path/to/release-private.pem \
  npm run release:stage -- release/narrow-signal-code-1.3.11-complete.zip release/feed
```

可在命令末尾追加同版本的桌面文件路径。发布目录含 `manifest.json`、源码 ZIP、`release-public.pem` 与 SHA-256 校验表。先上传对应版本的制品，再替换 HTTPS 上的 `manifest.json`。每个版本的文件名和内容固定。私钥保存在发布机器，客户端配置发布清单 URL 和公钥。一次项目发布也可以仅在内部 HTTPS 服务上完成。

桌面的 `NUVORA_UPDATE_FEED` 和同步服务的 `NUVORA_SYNC_UPDATE_FEED` 都指向这个清单。两端可分别选择自动下载。见 [README](../README.md#发布源和签名更新)。

## 验证 Agent 工作流程

编译后运行 `npm run eval:agent`。本地 Git 需要支持 `git switch` 和 `git worktree list --porcelain -z`。测试在临时仓库创建工作树，使用固定应答和离线检查器，验证检索、补丁、长日志末尾失败、修复、复测、人工确认、提交和快进合并。设置 `NARROW_EVAL_TRIALS` 为 1 至 20 可重复执行，交替打开和关闭提示缓存。用量和费用取自测试数据，不能用于评估真实模型的准确率或价格。

### 运行本地模型的项目任务

在可用 Bubblewrap、Python 3 和 Node.js 24 的 Linux 或 WSL 环境执行。先启动单独的本机 llama-server，绑定回环地址，开启单槽位和槽位清理接口，提供 16,384 Token 窗口。不要复用正在服务其他会话的推理进程。脚本会在每项任务前清空第 0 个槽位。

```sh
npm run eval:kernel:work -- --port 39431
npm run eval:kernel:work -- --port 39431 --attach
```

第一条从空文件选择开始，第二条预先选中已存在的目标文件。两者都使用干净的临时项目、完全访问和 12 步预算，不读取实际工作区或已保存的模型配置。用 `--only two-files` 只运行一项，用 `--trials 2` 重复。脚本逐项输出 JSON，`passed` 要求任务正常结束、修改范围正确、通过独立验收，且按题目要求实际读取或运行指定验证。验收使用只读项目副本和离线进程。默认温度为 0，种子为 23，每次输出上限 1,024 Token。记录模型、量化、推理后端、硬件与运行次数后再做比较。

可在这两条命令后追加以下选项。

- `--explain` 记录每步提议的差异摘要、是否重复原文、写入状态、验证结果和失败阶段。输出仅涉及临时测试项目。
- `--attach --edit-from-reads` 在预选文件的同时开启本轮已读片段编辑，用于分开排查文件呈现方式与编辑范围的影响。常规预选组仍按默认设置关闭此开关。
- `--transfer` 单独运行四个补充任务，涉及环境配置、时间排序、搜索偏移和零值回退。与原来的十题分别统计。
- `--audit` 运行四个项目源码案例，`--fresh` 运行 1.3.5 新增的六个案例。`--blind` 运行 1.3.6 三批盲测的 26 个案例，按 10、8、8 项的顺序运行。`--novel` 运行 1.3.7 新增的 6 项维护任务，`--wide` 运行 2 项各涉及 6 个目标文件的任务。这五套都沿用产品默认步数，目前为 8 步。组别开关互斥，均可搭配 `--attach`。案例随源码公开，后续复测应计为回归测试。已有文件未产生实际变化、也没有越界或缺失文件时，失败阶段会单独记为 `no_change`。

## 使用桌面 ChatGPT 登录评测

仅在可信源码目录内运行。先在 Windows 桌面版登录 ChatGPT、允许套餐共享并确认模型标识，然后退出桌面程序。需要唯一一个已登录、已共享且未暂停的账号。使用 Windows 的 Node.js 和 Electron 依赖构建，WSL 内另备 Node.js 24、Bubblewrap 和 Python 3。两个系统应能访问同一份源码。

先执行离线检查。参数 `--node` 是 WSL 内 Node.js 的绝对路径，`--distro` 可指定发行版。

```powershell
npm run eval:kernel:plan -- --model gpt-6.1-sol --suite novel --distro Ubuntu --node /usr/bin/node --dry-run
```

去掉 `--dry-run` 会向所选模型发送合成任务和测试项目内容，消耗该账号的套餐额度。默认从未预选开始，`--attach` 预选已有目标，`--both` 对同一任务并行跑两种方式。可用 `--only` 限定一个案例。组别支持 `blind`、`novel`、`wide`。模型使用目录里的原始标识和默认思考强度，不可用时停止。实际工作区、默认模型设置和会话不会改动。每次运行用独立临时项目与完全访问，验证和验收在 WSL 离线沙箱执行。输出包含任务编号、结束状态、模型记录、请求次数和验收结果，不输出登录信息。

## Windows 安装包

从 GitHub 源码构建时需要 Zig 0.14.1，并将 `NUVORA_ZIG` 指向 Zig 可执行文件。安装带 amd64-unicode 插件及安装外壳的 NSIS 后运行 `npm run package:windows`。Windows x64 和安装了 Linux NSIS 的 WSL 均可构建未签名安装包；WSL 使用 `makensis`，若工具不在 PATH 上，可通过 `NUVORA_MAKENSIS` 指定编译器路径。发布 `release/narrow-signal-code-<版本>-windows-x64-setup.exe`。

Windows 安装器和卸载器只打包英文资源。安装、更新、修复和卸载的界面均使用英文，应用内语言由用户单独选择。

首次安装可直接点「Install now」。在「Install options」下可更改位置，选择是否创建桌面和开始菜单快捷方式。收起选项会保留本次选择。安装位置支持其他本地盘符、空格及中文路径。通过「Browse…」选择磁盘根目录或非空父目录时，向导会填入独立子目录 Narrow Signal Code。手动输入父目录时会先询问。若路径中有同名文件，向导会在解压前指出冲突位置，展开选项供你修改。若权限不足可点「Use default」恢复默认位置。更新和重装沿用原来的安装位置。安装程序按当前用户注册应用。

安装器在目标目录旁准备新程序和旧版备份。如果 Windows 暂时不允许移动目录，安装器每隔 250 毫秒重试一次，每次目录移动最多等待 6 秒。若新程序仍无法就位，安装器会尝试恢复旧版。若原位置又被占用，安装器会保留旧版并显示备份路径。[目录占用回归](../tests/windows-installer-locks.ps1) 检查短时占用后的自动继续和持续占用时的回滚。

安装窗口和文件占用检查由安装器内置。打包时用 Zig 编译 `windows/setup-ui.c` 和 `windows/setup-running.c`，将生成的模块嵌入 NSIS，签名构建会先签名此模块。预构建应用目录也需要 Zig。安装时应用尚未启动，窗口不会加载工作区或第三方插件。NSIS 负责确认、目录校验和文件替换，窗口沿用原生控件和实际安装进度。

从 1.2.1 起，开始菜单、桌面和桌面提醒创建的正式版快捷方式都使用主程序内嵌的第 0 组图标。安装程序保留旧版独立 ICO，兼容之前固定的快捷方式。打包时会核对 EXE 图标组和原始 ICO，安装后用 [Windows 快捷方式检查](../tests/windows-shortcuts.ps1) 校验图标路径、索引、启动目标和通知标识。若仅旧的固定项仍为空白，先确认开始菜单的应用列表图标正常，再取消固定旧项并从列表重新固定。

桌面包只收录 `dist/`、应用元信息和许可证，明确排除 `dist/public/nuvora-source.zip`；构建后检查应用归档，不允许源码、测试、开发工具或 ZIP 混入。源码 ZIP 仍可单独构建发布。已打包桌面应用关闭 `/download` 源码下载入口。Windows 安装包使用固实 LZMA 压缩。桌面和浏览器的 PDF 处理共用一份字体和字符映射，安装包包含本地 PDF 和 OCR 所需资源。

| 安装包与已装版本 | 安装向导 |
| --- | --- |
| 首次安装 | 安装程序，保留已有的本机数据。 |
| 安装包较新 | 默认保留数据更新，也可选择删除数据后安装。 |
| 安装包同版 | 默认保留数据修复，也可选择清空数据并再次确认。 |
| 安装包较旧 | 停止安装。 |

清空范围是当前用户的 `%USERPROFILE%\.nuvora-code`、`%APPDATA%\Nuvora Code` 和 `%APPDATA%\nuvora-code`，包括默认工作区、会话、设置和本机保存的模型密钥。自定义 `NUVORA_HOME` 时，安装向导阻止清空。默认卸载保留用户数据。

卸载新增应用数据选择页，默认保留会话和设置，同时清理程序、快捷方式、缓存、下载的更新、本安装的开机启动和当前用户的后台任务。任务按可执行文件路径和用户 SID 匹配，兼容系统返回短账户名的情况。勾选清除应用数据时删除默认数据目录中的个人数据。正在使用自定义 `NUVORA_HOME` 时保留个人数据和模型密钥。静默卸载默认保留个人数据，显式使用 `/S /PURGE` 才会清除。

安装器和卸载器使用原生 Windows x64 外壳。指向已删除目录的旧登记可在首次安装时修复。更新、修复和卸载会按进程映像路径及文件标识核对目标程序，允许短暂退出的进程自行结束，并在移动目录前复查。只有确认程序仍在运行时才提示退出，提示中包含进程号与路径。其他目录的独立副本可以继续运行。无法读取进程列表、文件共享冲突和目录写入错误会分别提示。卸载在移动程序目录后才处理数据。选择保留数据时，后台项或缓存清理异常会提示待处理事项，卸载可以继续。

已登记的工作项目位于数据目录内时，保留项目文件及一个轻量项目保护记录，后续清理仍可识别这些项目。若旧版中断的清理目录已经包含项目，安装器会报告保留的旧目录。项目覆盖整个应用数据根目录时停止清除，提示移动项目或选择保留数据卸载。[Windows 清理回归](../tests/windows-cleanup-probe.ps1) 检查隐藏后台任务、启动项、缓存、密钥保留、显式清除和重复清除后的项目保护。

静默模式 `/S` 支持首次安装和保留数据升级，默认创建两处快捷方式。首次静默安装可在命令最后追加 `/D=D:\Apps\Narrow Signal` 指定安装目录。即使位置含空格，也请把 `/D=` 放在最后，参数和路径都不加引号。若指定的路径无效或被引号包裹，安装器返回 `1603`，不会转到默认位置安装。同版和旧版返回退出码 `1638`。已有的旧版便携包没有安装记录，首次使用 EXE 安装时继续保留其本机数据。

Native validation 会用[安装界面回归](../tests/windows-installer-ui.ps1)检查单页安装、选项展开和收起，以及安装页、文件夹选择器、确认框和完成页的英文文案。测试还会检查可见控件是否重叠或超出窗口。工作流会验证正在使用的目标程序能否阻止更新，以及另一个目录的同名进程能否保持运行并正常升级。仅运行 `/S` 不会经过图形界面。可在未安装本应用的 Windows 测试环境执行以下命令。

```powershell
./tests/windows-installer-ui.ps1 -Setup ./release/narrow-signal-code-1.3.11-windows-x64-setup.exe -InstallDirectory "$env:LOCALAPPDATA\Narrow Signal Installer Tests\新目录\Narrow Signal"
```

该命令要求目标目录尚不存在；测试后应用保持安装，可继续验证并使用目标目录中的卸载程序清理。

## 平台签名

- **macOS** 在装有 Xcode 的 macOS 上运行 `npm run package:desktop:signed -- --arm64`。使用 Developer ID Application 证书，配置 `CSC_LINK` 或本机钥匙串，并提供 Apple 公证凭据。可用 `spctl -a -vv -t install` 和 `xcrun stapler validate` 验证产物。
- **Windows** 在 Windows 上安装 NSIS 和 Windows SDK 的 SignTool，配置本地 PFX 文件路径 `WIN_CSC_LINK` 和对应的 `WIN_CSC_KEY_PASSWORD`，运行 `npm run package:desktop:signed -- --x64`。若 SignTool 不在 PATH 上，可设置 `NUVORA_SIGNTOOL`。可用 `signtool verify /pa` 验证安装包。
- **Linux** 在目标系统运行 `npm run package:desktop` 生成 AppImage。配合独立的签名更新源及版本 SHA-256 校验表验证下载。

命令生成本地制品。在应用商店发布时使用自己的公开应用标识、合法签名及开发者账号，由发布者提交审核。移动工程见 [移动端](../mobile/README.md)。

可在 GitHub 的 **Native validation** 工作流手动跑 Windows、macOS、Linux 桌面启动检查，以及 Android、iOS 模拟器构建。工作流输出验收所用制品。签名、真机安装和提交商店使用发布者的账号执行。

[Electron Builder 平台签名](https://www.electron.build/code-signing) · [Apple Developer ID](https://developer.apple.com/developer-id/)

## GitHub 桌面发布

先在本机从待提交源码构建并核验 Windows x64 安装包、图标、版本和 SHA-256。检查允许列表、提交差异和许可证，准备对应的 `docs/releases/<版本>.md`。只有目标仓库 `main` 上标题精确匹配 `Release Narrow Signal v<版本>` 的推送才触发自动发布。手动运行 **Release build** 和推送版本标签只生成构建制品。

工作流从同一提交构建三端，检查 Windows 安装后的快捷方式、Linux 桌面入口及 macOS 双架构签名与磁盘映像。全部通过且分支仍指向该提交时创建 Release，并为每个附件生成独立 SHA-256 文件。不同构建的时间戳可能不同，下载时使用 Release 随附的校验值。没有发布者签名或公证。

Windows 安装器使用 `Narrow Signal.lnk` 作为开始菜单和通知的共同入口。桌面沿用 `Narrow Signal Code.lnk`。两处使用同一个应用标识，都读取主程序的内嵌图标。若升级后固定的旧磁贴仍显示缓存图标，可取消固定后从开始菜单重新固定。
