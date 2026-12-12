# Narrow Signal 插件

日常核心和工作核心各自管理插件。工作还按项目隔离。切换到相应核心，从侧栏或输入框旁打开 **插件**。

## 目录与兼容范围

Narrow Signal 的应用数据默认保存在 `~/.nuvora-code`，可通过 `NUVORA_HOME` 指定其他目录。插件由当前核心和项目管理，原生格式为 `nuvora-plugin-v1`；需要文件、网络、命令或环境变量能力时使用 `nuvora-plugin-v2`。项目技能默认放在 `.nuvora/skills/<名称>/SKILL.md`，也支持该目录下的独立 Markdown 文件。

| 插件文件夹 | 默认路径 |
| --- | --- |
| Windows 个人目录 | `%USERPROFILE%\.nuvora-code\plugins` |
| macOS、Linux 个人目录 | `~/.nuvora-code/plugins` |
| 工作项目目录 | `<项目>/.nuvora/plugins` |
| 指定应用数据目录 | `<NUVORA_HOME>/plugins`，或 `--dir` 指定目录下的 `plugins` |

个人插件目录在应用启动时创建。项目目录可自行创建。每个 JSON 文件提供一个原生插件，放在文件夹的第一层，例如 `my-plugin.nuvora-plugin.json`。

打开 **插件 → 从默认文件夹导入**，可查看实际路径、刷新文件列表并审核导入。保存后得到当前核心和项目中的插件副本，新插件默认停用。文件有更新时，可刷新列表、审核新内容并保存。安装后可在插件页编辑、启停、移除和导出。

每个文件夹最多列出 64 个 JSON 文件，每个文件最多 64 KB。无效或无法读取的文件会显示提示，其余文件继续列出。发现过程跳过符号链接。

DeepSeek Harness 的 Markdown 技能可以从 `.dsh/skills` 直接发现，也可以手动导入。DSH 的 Cordis 插件依赖其服务与生命周期接口，需要编写 Narrow Signal 适配器或通过服务连接使用。原生插件和技能的默认路径均使用 Narrow Signal 自己的命名。

## MCP

1. 在 **插件 → MCP** 添加服务。选择 **本机程序** 时，填写程序、JSON 格式的启动参数和运行目录。选择 **服务地址** 时，填写 Streamable HTTP 地址。
2. 保存后点击 **连接并读取工具**。本机服务此时启动。每次可选最多 8 个工具添加为一个插件，需要更多工具时可分组添加。
3. 回到插件列表启用插件，并勾选用于本轮。调用经过现有的允许、询问和拒绝规则，也支持单次或会话授权。
4. 修改服务配置、更新工具或移除服务后，旧提议需要重新发起。断开连接会关闭当前客户端连接，本机服务在下次获准调用时重新启动。

MCP 和 OpenClaw 会显示 **未隔离**，由服务自身执行操作，可能访问本机文件或联网。MCP 的文件写入直接作用于服务有权访问的位置。连接前可检查启动参数和服务来源。

HTTP 支持 HTTPS 以及本机回环 HTTP，访问令牌在当前进程中保留，应用重启后重新填写。本机服务可将环境变量名映射到已有变量，例如 `{"API_KEY":"MY_API_KEY"}`。变量值从应用进程读取。服务命令和参数会保存，应把密钥通过令牌框或环境变量传递。

当前接入范围是工具发现与工具调用，包含对象和数组参数。HTTP 使用 Streamable HTTP，本机使用 stdio。OAuth 登录、旧 SSE、MCP 提示模板、资源浏览和服务发起的模型请求留待后续版本。

## 插件目录

从 **插件 → 插件目录** 直接浏览或搜索插件。内置目录提供文本统计、JSON 格式化、深蓝主题和所选文件统计，其中所选文件统计用于工作核心的规划或编程模式。审核页列出版本、来源、可用模式、工具、读取范围和完整代码。确认安装后，在 **本地插件** 页启用并按轮选择使用。

在 **管理目录源** 添加索引地址。支持 HTTPS 以及本机测试用的回环 HTTP。日常和工作分别管理来源，工作核心的来源按项目保存。移除目录源后，可继续在 **本地插件** 页管理已安装的插件。

点击 **检查更新** 可读取各目录源的最新索引，有更新的插件会排在结果前面。审核时可以对照已安装版本与候选版本的清单和读取范围。更新会替换清单，旧版本的待确认调用需要重新发起。只有同一目录源发布的更高版本可更新。手动修改插件清单后，它作为本地插件管理。

### 发布目录源

目录可部署在普通静态文件服务上。索引使用 `nuvora-catalog-v1`，`entries` 为每个插件 ID 提供一个当前版本。对应的原生插件 JSON 放在索引目录下的 `manifests/<id>/<version>.json`。版本使用 SemVer。发布新内容时递增版本，并将 `sha256` 填为插件文件原始字节的 SHA-256。Narrow Signal 会核对文件摘要和索引里的插件元数据，再显示审核页。

在 Narrow Signal 源码目录运行此示例可生成一份静态目录，将 `sample-catalog` 内容放到自己的 HTTPS 服务，再将 `index.json` 的完整 URL 加入 Narrow Signal。

```sh
node --input-type=module <<'NODE'
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { examplePlugin as plugin } from './dist/shared/plugins.js';

const folder = 'sample-catalog';
const { id, version, name, description, modes } = plugin;
const bytes = Buffer.from(JSON.stringify(plugin, null, 2) + '\n');
mkdirSync(`${folder}/manifests/${id}`, { recursive: true });
writeFileSync(`${folder}/manifests/${id}/${version}.json`, bytes);
const entry = {
  id, version, name, description, modes,
  kind: 'tool', selectedFiles: false,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
writeFileSync(`${folder}/index.json`, JSON.stringify({ format: 'nuvora-catalog-v1', entries: [entry] }, null, 2) + '\n');
NODE
```

`kind` 可为 `tool`、`theme`、`combined` 或 `skill`。仅提供技能的包使用 `skill`，同时提供工具或主题的包沿用相应类型。任意工具声明 `files: "selected"` 时，索引应填写 `selectedFiles: true`。每个索引最多 128 项和 256 KB，单个清单最多 64 KB。索引和插件文件应直接返回内容，使用同一站点和索引目录布局。

## 导入、编辑与执行

1. 点击 **导入 JSON** 查看插件的用途、工具和权限，然后安装。需要修改清单时可从审核页打开编辑器。也可在 **插件开发与示例** 中载入示例，或用 **新建插件 → 让 AI 起草** 生成清单。
2. 新装工具插件默认停用。启用后从聊天框的 **＋ → 插件** 选用，技能从 **＋ → 技能** 选用。管理入口在 **设置 → 技能** 和 **设置 → 插件 → 管理插件**。工作核心根据规划或编程模式显示可选插件。可按名称、标识、说明或能力搜索本机插件。
3. 在对话中说明要用该插件做什么。需要确认时，展开调用可查看参数和文件清单。手动模式提供 **仅此一次** 和 **拒绝**。自动模式可用 **本会话允许** 或 **始终允许** 给后续匹配调用授权。可在 **权限与沙箱** 中查看或撤销授权。
4. 执行结果保存在该对话。点击 **让 AI 继续** 会把这一次结果加入输入框，发送时随本轮上下文交给模型。点击结果标签可移除。新插件、编辑和卸载都可在管理页完成。
5. 点击 **导出 JSON** 保存可再次导入的清单。文件包含相应的工具代码或 OpenClaw 工具映射。

## 主题

从 **载入主题示例** 开始，可在清单的 `theme` 字段设置 `accent` 和 `banner`。两项都使用 `#RRGGBB` 颜色值。纯主题插件使用 `"tools": []`，也可以在工具插件中同时定义主题。

安装和启用后，点 **应用主题** 为当前核心和项目设置新对话按钮与横幅配色。可点 **恢复默认主题** 撤销配色。停用或移除当前主题后也会恢复默认。主题只读取颜色值，工具仍按对话中的审批执行。

## 外观、片头与桌宠

外观插件还可以在 `customization.variables` 中分别指定通用、浅色和深色变量。详见[变量表和取值范围](theme-variables.md)和[墨青示例](examples/workbench-theme.json)。


在 **插件 → 本地插件 → 新建外观插件** 设置配色、字体、排版、启动动画和桌宠。选择 **保存并应用** 后，表单会显示插件专用的媒体区，可为背景和片头上传图片或视频。片头视频会播放自带的声音。**设置 → 个性化 → 预览片头** 可预览当前外观的启动效果。每个核心和工作项目分别选择外观。停用、卸载或恢复默认主题会撤销外观。目录更新修改了外观后，需要重新应用。

清单可使用 `customization` 扩展，并和主题、标题栏、工具或 Skills 一起发布。以下是可导入的纯外观清单。

```json
{
  "format": "nuvora-plugin-v1",
  "id": "indigo-workspace",
  "name": "靛蓝工作台",
  "version": "1.0.0",
  "description": "靛蓝配色和简洁片头",
  "modes": ["chat", "plan", "build"],
  "tools": [],
  "customization": {
    "api": 1,
    "permission": "ui.customization",
    "light": { "canvas": "#f5f6fc", "sidebar": "#e4e8f6", "accent": "#403681" },
    "dark": { "canvas": "#171822", "text": "#efeff8", "accent": "#bcb0ff" },
    "interface": { "font": "system", "density": "compact", "corners": "round", "conversationWidth": "focused" },
    "intro": { "animation": "slide", "fit": "contain", "durationMs": 2500, "label": "欢迎回来" },
    "pet": { "name": "小星", "size": 160, "color": "#7562b3", "motion": "idle" }
  }
}
```

- `light` 和 `dark` 可分别提供 `canvas`、`sidebar`、`surface`、`hover`、`text`、`muted`、`border`、`accent`、`success`、`warning`、`error`。颜色使用 `#RRGGBB`。
- `interface` 支持 `font`（`system`、`serif`、`mono`）、`density`（`compact`、`normal`、`comfortable`）、`corners`（`square`、`soft`、`round`）、`textSize`（`small`、`normal`、`large`）和 `conversationWidth`（`focused`、`normal`、`wide`）。
- `intro` 支持 `animation`（`default`、`fade`、`zoom`、`slide`、`still`）、`fit`（`cover`、`contain`）、`durationMs`（500 至 12000）、`background` 和 `label`。动画预设用于内置片头，媒体使用各自的播放方式。
- `pet` 支持 `name`、`color`、`size`（80、120、160、200）和 `motion`（`idle`、`still`）。桌面端的显示开关在 **设置 → 桌宠**，可在关闭工作台后通过桌宠打开日常会话。
- `images` 可为 `background`、`intro` 或 `pet` 提供 Base64 编码的 PNG、JPEG、WebP 或 GIF 数据 URI。每个数据 URI 最多 49,152 个字符，整个 JSON 上限为 64 KB。背景和片头的本地媒体保存在当前设备的浏览器存储，优先于内置图片。导出 JSON 时可携带清单和内置图片，设备上传的媒体需单独带走。

## 桌宠形象和动作

1. 打开 **设置 → 桌宠 → 导入橘团示例**，或通过 **管理插件 → 导入 JSON** 选择[橘团示例文件](examples/pocket-cat.json)。
2. 审核并安装后，在本地插件列表中点击 **启用**。
3. 回到 **设置 → 桌宠**，在 **伙伴形象和动作** 中选中橘团。点击各个状态可以预览，不需要发消息。分别打开工作台或桌面显示开关。
4. 日常和每个工作项目分别记住选择。切换伙伴会保留工作台主题。选择 **跟随当前外观** 可改回外观插件的伙伴。停用或移除单独选择的插件时也会恢复跟随。

宠物图片由插件通过 `customization.images.pet` 内置，设置页和插件编辑器都没有单独的图片上传入口。插件可以只定义动作。将以下内容放入 `customization.pet` 即可让内置伙伴按不同状态活动。

```json
{
  "name": "小星",
  "actions": { "idle": "breathe", "thinking": "sway", "done": "bounce", "error": "shake",
               "hello": "wave", "stretch": "stretch", "rest": "sleep" }
}
```

预设包括示例中的七种动作、静止的 `still` 和蹭头的 `nuzzle`。七个状态在空闲时随机出现，每轮各一次，前后两次不会相同。待机会四处张望，随机休息片刻后会自行醒来。手动点击 **休息** 会暂停随机动作，直到唤醒或再次互动。

在 **设置 → 桌宠** 中可选偶尔（间隔 2 至 5 分钟，默认）、更少（5 至 10 分钟）或关闭。关闭动态效果或系统开启减少动态效果时暂停随机播放。**生成时跟随对话状态** 默认关闭，打开后生成使用 `thinking`，完成和失败分别使用 `done` 和 `error`，取消回到待机。宠物的表情不会修改对话状态或发起模型请求。

逐帧插件将等大的正方形帧排成一张精灵图，建议使用带透明通道的 PNG。对应的 `customization.pet` 可按以下示例填写。

```json
{
  "sheet": { "columns": 4, "rows": 2 },
  "actions": {
    "idle": { "frames": [0, 0, 1, 0], "fps": 3 },
    "thinking": { "frames": [2, 3, 4], "fps": 4 },
    "hello": { "frames": [5, 6, 7, 6], "fps": 6 }
  }
}
```

- 帧号从左上角 0 开始，先向右再换行。行数和列数各为 1 至 16 的整数。每个序列包含 1 至 64 个有效帧号，重复帧号可延长停留时间。`fps` 为 1 至 24 的整数。
- 使用 `sheet` 时必须同时提供 `images.pet` 和 `actions.idle` 帧序列。没有指定帧序列的状态会使用待机帧和对应的预设动作。关闭动态效果或指定 `motion: "still"` 时，逐帧动作只显示当前状态的第一帧。
- 完整示例包含 20 帧和七个状态。动画由应用播放，无需脚本、工具权限或远程资源。

### 触摸互动接口

在 `customization.pet` 中加入 `head` 和 `interactions`。同一份配置用于工作台伙伴弹窗、设置预览和独立桌宠。点击头部触发 `pat`，按住滑动触发 `stroke`，按住 650 毫秒触发 `hold`。一次手势只会触发一种回应。桌面上可以拖动头部区域以外的身体来移动伙伴。

```json
{
  "head": { "x": 17, "y": 13, "width": 66, "height": 43 },
  "interactions": {
    "pat": { "action": "nuzzle", "messages": ["喵～", "再摸一下？"], "effect": "heart" },
    "stroke": { "action": "sway", "effect": "spark", "durationMs": 2000, "cooldownMs": 2500 },
    "hold": { "action": "sleep", "messages": ["眯一会儿。"], "effect": "none" }
  }
}
```

| 字段 | 约定 |
| --- | --- |
| `head` | 以形象左上角为原点，四项均为整数百分比。宽 10 至 100，高 10 至 70，区域不能越界。默认区域为 (12, 8, 76, 50)。 |
| `action` | 可用预设名，或同一精灵图上的 `{"frames":[1,2,1],"fps":4}`。校验规则和状态动作相同。 |
| `messages` | 随机抽取一条纯文本。允许 1 至 12 条，每条至多 48 个字符。建议使用短句，方便小尺寸桌宠显示。 |
| `effect` | `heart` 爱心、`spark` 星光、`none` 无特效。 |
| `durationMs` | 单次显示 500 至 8000 毫秒。默认至少 2 秒，最多 8 秒。 |
| `cooldownMs` | 同一手势再次触发前等待 600 至 60000 毫秒，默认 1500 毫秒。 |

互动使用原有的 `ui.customization` 授权。应用只处理配置中的动作和纯文本，不会把鼠标坐标、项目内容或对话发给插件。停用后恢复内置互动。完整示例见[橘团 1.1](examples/pocket-cat.json)。

## 工作台组件

在外观插件的 **组件样式** 中按区域配置底色、文字、边框或圆角。也可编辑清单的 `customization.components`，例如：

```json
{
  "composer": {
    "style": { "background": "#f5f6fc", "border": "#bbb6d7", "radius": 12 },
    "widget": { "html": "<strong>团队工作台</strong>", "height": 32 }
  },
  "empty-conversation": {
    "widget": { "html": "<h2>今天开始做什么？</h2>", "height": 100 }
  }
}
```

组件标识包括 `brand`、`titlebar`、`sidebar`、`sessions`、`conversation-header`、`messages`、`empty-conversation`、`composer`、`reasoning`、`todos`、`inspector` 和 `settings`。品牌区和空会话的小组件可以替换默认内容。其他支持小组件的区域会将其放在宿主内容旁边，设置窗口支持样式配置。片头和桌面伙伴使用同一清单的 `intro`、`pet` 和媒体字段。

小组件使用隔离的静态 HTML 和 CSS。可以应用整套外观，也可以在插件管理页点 **应用组件**。不同插件可负责不同区域。同一区域采用最后应用的组件插件，撤销后恢复当前主题提供的样式。更新、停用或卸载插件会撤销其组件应用。发送、审批、文件写入和原生窗口操作由宿主保管。颜色使用 `#RRGGBB`，圆角为 0 至 32，组件高度为 24 至 220 像素，品牌区和标题栏的小组件最高 40 像素。

## 功能组件

在 **设置 → 功能组件** 为当前项目和核心分别选择实现，保存后生效。每项均可选 **内置默认**，也可一次恢复全部默认。插件更新、停用或卸载会撤销对应选择。插件管理中的 **功能组件示例** 可起草完整清单。

```json
{
  "model": { "path": "/chat/completions", "modelsPath": "/models", "response": "json" },
  "tools": { "code": "return {tool: args.tool, result: run()};" },
  "session": { "order": "title", "historyTurns": 20 },
  "storage": { "images": "binary" },
  "scheduler": { "order": "manual-first" }
}
```

将所需条目放在插件清单的顶层 `runtime`。每个条目可由不同插件提供。

- **模型接入** 使用已配置的 OpenAI 兼容服务和密钥。路径相对于当前服务地址，`response` 可选 `stream` 或 `json`。聊天、AI 起草、模型发现和定时消息分别接入对应适配器。
- **工具执行** 替换本地 QuickJS 工具的执行函数。它可读取 `args.plugin`、`args.tool`、`args.input` 和已审批的 `project.files`，也可以通过 `run()` 执行原工具并包装结果。请求保持原有审批流程，待审批请求会绑定执行器版本。命令、Node、MCP 和 OpenClaw 使用各自的执行路径。
- **会话策略** `order` 可用 `recent` 或 `title`。`historyTurns` 为发送给模型的最大历史轮数，范围 0 至 1000。已保存的会话内容仍可查看和导出。
- **附件存储** 新图片可用 `inline` 保存为内嵌 JSON，也可用 `binary` 写入独立的 SQLite BLOB。两种格式可以混用，切换和恢复默认后都可读取。主数据库和事务由宿主管理。
- **调度** 当前项目就绪队列可用 `due`、`manual-first` 或 `newest-first`。时间、重复周期及防重复执行由宿主管理。

聊天框底部的 **思考** 控件设置当前模型的强度。外观插件可在 **组件样式 → 思考强度** 更改按钮文字、颜色和圆角，也可选下拉框、弹出菜单或点击轮换。清单对应字段为 `customization.components.reasoning`，其中 `reasoning` 对象接受 `control`（`select`、`menu`、`cycle`）和 `label`。档位仍使用所选模型的标准配置。

## 清单

每个 JSON 文件声明一个插件，可提供工具、主题和技能。默认情况下，工具的 `code` 字段是同步 JavaScript 函数体，函数以 `args` 接收参数，以 `project.files` 接收 `{ path, text }` 形式的选中文本。JavaScript 在本机 QuickJS WebAssembly 中执行，输入输出通过 JSON 传递。可用纯 JavaScript 做文本和数据处理。文件以只读快照提供。需要真实文件、网络、命令或环境变量能力时，使用下面的 Node 运行时。

```json
{
  "format": "nuvora-plugin-v1",
  "id": "line-counter",
  "name": "行数统计",
  "version": "1.0.0",
  "description": "统计输入文本的行数",
  "modes": ["chat", "plan", "build"],
  "tools": [{
    "id": "count",
    "description": "统计文本行数",
    "parameters": {
      "text": { "type": "string", "description": "待统计的文本", "required": true }
    },
    "files": "none",
    "code": "return { lines: args.text ? args.text.split(/\\r?\\n/).length : 0 };"
  }]
}
```

工具可声明 `string`、`number`、`integer`、`boolean` 参数。需要读取工作上下文时将 `files` 设为 `"selected"`，选择规划或编程模式。插件编辑、停用、网关配置变更或文件内容变化后，原来的待审核调用需重新发起。插件和工具日志保存在本机数据库，备份功能目前只同步原有的会话文字、TODO 和用量。

## Node 运行时

需要在真实环境中读写文件、访问网络、执行命令或读取环境变量时，把清单格式改为 `nuvora-plugin-v2`，并为工具声明 `"runtime": "node"` 和 `"permissions"`。权限取值为 `fs:read`、`fs:write`、`net`、`exec`、`env`，会显示在审批卡片上。

```json
{
  "format": "nuvora-plugin-v2",
  "id": "node-workspace",
  "name": "Node 工作区工具",
  "version": "1.0.0",
  "description": "用真实 Node 代码读取项目目录",
  "modes": ["plan", "build"],
  "tools": [{
    "id": "inspect",
    "description": "列出项目文件并返回 Node 版本",
    "runtime": "node",
    "permissions": ["fs:read", "env"],
    "parameters": {},
    "files": "none",
    "code": "const fs = require('node:fs');\nreturn { version: process.version, files: fs.readdirSync(process.cwd()).slice(0, 20) };"
  }]
}
```

Node 工具在独立子进程中异步执行，函数体可直接使用 `require`、`process`、`fetch`，也可通过 `node.require` 访问。工作目录是当前项目根目录，`project.files` 仍是可选的只读快照。每次执行上限 15 秒、输出 64 KB，同时最多运行 2 个 Node 工具。

`permissions` 是审批时的能力声明，不限制代码本身：批准后插件以你的用户权限运行，能访问进程可及的文件、网络和命令。请只安装来源可信的 Node 插件。日常核心不加载 Node 工具；工作核心的规划、编程模式可用。需要批准的受限指令使用一次性确认。其它工具的确认选项随当前操作审批模式变化。

## 技能包

在清单中加入 `skills` 可发布可复用的 Markdown 指令。每包最多 8 项，每项有唯一的 `id`、名称 `name`、简介 `description` 和正文 `body`。仅发布技能时使用 `"tools": []`。

```json
{
  "format": "nuvora-plugin-v1",
  "id": "release-skills",
  "name": "发布技能",
  "version": "1.0.0",
  "description": "提交发布前的检查指令",
  "modes": ["plan", "build"],
  "tools": [],
  "skills": [{
    "id": "review",
    "name": "发布检查",
    "description": "检查版本和变更记录",
    "body": "核对版本号和变更记录。列出需补充的内容。"
  }]
}
```

保存并启用后，当前核心和项目的 **技能** 列表会在适用模式显示这些条目。勾选后正文随本轮请求发送。插件停用、卸载或更新后，旧条目会失效。技能提供提示指令，工具和项目文件权限由各自的选择与审批控制。

在工作项目的 `.nuvora/skills` 或兼容目录 `.dsh/skills` 可放置 `<名称>/SKILL.md` 或 `<名称>.md`。现有 `.opencode/skills`、`.agents/skills` 和 `skills` 继续使用 `<名称>/SKILL.md`。Markdown 开头可填写 `name` 和 `description`。同名技能可按来源选择。

## 兼容 OpenClaw 工具插件

当需要使用 OpenClaw 工具时，可单独安装并配置本机 OpenClaw，在 **插件 → OpenClaw** 填写它的回环网关地址和令牌。令牌保存在当前运行进程中，重启后可重新填写。

- **读取本机插件列表** 使用本机 OpenClaw CLI。可以从 ClawHub、npm 或本地路径安装，也可以启用、停用和预览卸载。CLI 要求额外权限审核时，按它返回的提示在终端完成。CLI 不在 PATH 上时，可在启动 Narrow Signal 前把 `NUVORA_OPENCLAW_CLI` 设为本机可执行文件或 OpenClaw 的 `openclaw.mjs` 的绝对路径。CLI 的插件列表和安装作用于同一份本机 OpenClaw 配置。
- **添加工具映射** 填入插件注册的工具名和参数定义，再审核并保存该插件。启用映射并选择用于本轮后，运行前会显示网关地址、工具名和将发送的参数。
- 适配器使用网关的 `POST /tools/invoke`，由 OpenClaw 按自身策略处理工具。兼容范围为该接口可调用的工具。通道、主题、提供商和钩子不会加载进 Narrow Signal。原生插件和两个核心可独立运行。

[OpenClaw 插件管理](https://docs.openclaw.ai/plugins/manage-plugins) · [OpenClaw 单工具接口](https://docs.openclaw.ai/gateway/tools-invoke-http-api)
