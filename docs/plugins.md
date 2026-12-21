# Narrow Signal 插件

日常空间和工作空间各自管理插件。工作还按项目隔离。切换到相应空间，从侧栏或输入框旁打开 **插件**。

## 目录与兼容范围

Narrow Signal 的应用数据默认保存在 `~/.nuvora-code`，可通过 `NUVORA_HOME` 指定其他目录。插件由当前空间和项目管理，原生格式为 `nuvora-plugin-v1`；需要文件、网络、命令或环境变量能力时使用 `nuvora-plugin-v2`。项目技能默认放在 `.nuvora/skills/<名称>/SKILL.md`，也支持该目录下的独立 Markdown 文件。

| 插件文件夹 | 默认路径 |
| --- | --- |
| Windows 个人目录 | `%USERPROFILE%\.nuvora-code\plugins` |
| macOS、Linux 个人目录 | `~/.nuvora-code/plugins` |
| 工作项目目录 | `<项目>/.nuvora/plugins` |
| 指定应用数据目录 | `<NUVORA_HOME>/plugins`，或 `--dir` 指定目录下的 `plugins` |

个人插件目录在应用启动时创建。项目目录可自行创建。每个 JSON 文件提供一个原生插件，放在文件夹的第一层，例如 `my-plugin.nuvora-plugin.json`。

打开 **插件 → 从默认文件夹导入**，可查看实际路径、刷新文件列表并审核导入。保存后得到当前空间和项目中的插件副本，新插件默认停用。文件有更新时，可刷新列表、审核新内容并保存。安装后可在插件页编辑、启停、移除和导出。

每个文件夹最多列出 64 个 JSON 文件，每个文件最多 64 KB。无效或无法读取的文件会显示提示，其余文件继续列出。发现过程跳过符号链接。

DeepSeek Harness 的 Markdown 技能可以从 `.dsh/skills` 直接发现，也可以手动导入。DSH 的 Cordis 插件依赖其服务与生命周期接口，需要编写 Narrow Signal 适配器或通过服务连接使用。原生插件和技能的默认路径均使用 Narrow Signal 自己的命名。

## MCP

1. 在 **插件 → MCP** 添加服务。选择 **本机程序** 时，填写程序、JSON 格式的启动参数和运行目录。选择 **服务地址** 时，填写 Streamable HTTP 地址。
2. 保存后点击 **连接并读取工具**。本机服务此时启动。每次可选最多 8 个工具添加为一个插件，需要更多工具时可分组添加。
3. 在插件列表启用插件，适用于当前对话的工具即可使用。调用经过现有的允许、询问和拒绝规则，也支持单次或会话授权。
4. 修改服务配置、更新工具或移除服务后，旧提议需要重新发起。断开连接会关闭当前客户端连接，本机服务在下次获准调用时重新启动。

MCP 和 OpenClaw 会显示 **未隔离**，由服务自身执行操作，可能访问本机文件或联网。MCP 的文件写入直接作用于服务有权访问的位置。连接前可检查启动参数和服务来源。

HTTP 支持 HTTPS 以及本机回环 HTTP，访问令牌在当前进程中保留，应用重启后重新填写。本机服务可将环境变量名映射到已有变量，例如 `{"API_KEY":"MY_API_KEY"}`。变量值从应用进程读取。服务命令和参数会保存，应把密钥通过令牌框或环境变量传递。

### 从 MCP 添加本轮上下文

在已连接的服务旁点击 **资源与提示模板**，选择资源、资源模板或提示模板，填写参数后点击 **预览内容**。预览会把参数发给该服务。核对外部内容，选择 **添加到本轮消息**，即可在输入框旁检查或移除文本附件。发送后附件随会话记录保留，下一轮不会再次自动附加。断开连接会使目录失效，已经复制的附件由用户决定是否移除。

第三方服务通过 [MCP 资源](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) 和[提示模板](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts)提供内容。无需安装工具插件。宿主在已有项目连接中调用 `resources/list`、`resources/templates/list`、`prompts/list`，仅对用户选择的目录项执行 `resources/read` 或 `prompts/get`。目录最多 256 项，单项最多 32 个参数，每个参数最多 2048 字符。只接受非空的纯文本结果，单份上限 128 KiB。模板的角色标签保留为普通文字，不转换为系统指令。

可用[示例服务](../tests/mcp-server-fixture.mjs)验证。程序填 `node`，运行目录选源码根目录，启动参数填 `["tests/mcp-server-fixture.mjs"]`。选择 Page 并填入 id，或选择 Review 并填入 topic。可以添加其他服务并分别选择、断开或移除。重新连接后需重新浏览目录。

HTTP 使用 Streamable HTTP，本机使用 stdio。OAuth 登录、旧 SSE 和服务发起的模型请求留待后续版本。

## 插件目录

从 **插件 → 插件目录** 直接浏览或搜索插件。内置目录提供文本统计、JSON 格式化、深蓝主题和所选文件统计。所选文件统计用于工作空间的规划或编程模式。审核页列出版本、来源、可用模式、工具、读取范围和完整代码。确认安装后，在 **本地插件** 页启用并按轮选择使用。

在 **管理目录源** 添加索引地址。支持 HTTPS 以及本机测试用的回环 HTTP。日常和工作分别管理来源，工作空间的来源按项目保存。移除目录源后，可继续在 **本地插件** 页管理已安装的插件。

点击 **检查更新** 可读取各目录源的最新索引，有更新的插件会排在结果前面。审核时可以对照已安装版本与候选版本的清单和读取范围。更新会替换清单，旧版本的待确认调用需要重新发起。只有同一目录源发布的更高版本可更新。手动修改插件清单后，它作为本地插件管理。

### 项目探索与多步调查

**项目探索** 是工作空间规划和编程模式的内置能力，包含多步调查。不占插件选择名额。每项调用走当前审批策略，允许读取未选入上下文的项目文件。结果会保存在会话中，可能发给模型。工具不执行项目代码，不写文件，读取也不改变现有编辑范围。

模型和 Agent 循环沿用工具协议。内置操作的 `plugin` 字段为 `builtin:workspace`，它是权限和记录使用的宿主来源标识，不能用作插件 ID，也不放入 `pluginIds`。例如读取指定行的请求为 `{"plugin":"builtin:workspace","tool":"read-lines","args":{"path":"src/main.ts","start":1,"end":20}}`。自定义循环可从 `args.tools` 按 `workspace` 操作发现工具，并使用返回的 `plugin` 和 `tool` 发起请求。

[为读取操作增加别名的示例](examples/project-reader.json) 使用 v2 清单。每个工具声明自己的 `id`、`files: "workspace"` 和下列 `workspace` 操作。宿主填入固定的描述和参数，校验项目、路径、模式与授权。清单不能同时声明脚本、外部映射或日常聊天模式。

在工作项目中启用示例后，可请求 `{"plugin":"project-reader","tool":"read","args":{"path":"src/main.ts","start":1,"end":20}}`。批准本次读取后，在结果中点击行号即可预览该行。宿主根据实际执行的工作区操作识别结果，因此工具别名也支持跳转。停用示例后仍可使用内置的 `read-lines`，已完成的记录可继续查阅。

文件预览、查找和粘贴是内置工作台的界面操作。预览只读取当前工作项目允许检查的文本，按结果给出的行号和 UTF-16 列号定位，不改变审批或编辑范围。第三方可沿用 `runtime.language` 定制导航，通过 `runtime.tools` 替换工具执行器，或用 `runtime.ui` 提供自己的工作台。第三方执行器的任意输出按原文展示，宿主不会据此认定本机文件版本。按项目恢复默认组件后，后续调用重新使用内置实现。

| 操作 | 输入 | 返回内容 |
| --- | --- | --- |
| `list-directory` | 可选 `directory`，省略时从根目录开始 | 直接子项，包括允许浏览的空目录 |
| `find-files` | `pattern` | 路径和字节数 |
| `read-lines` | `path`，可选 `start`、`end`，从 1 起且包含结束行 | 行号、从 1 起计的 UTF-16 列号和文本，长行分段，列号与 `navigate-code` 一致 |
| `search-text` | 字面量 `query`，可选 `pattern` 和 `caseSensitive`，默认区分大小写 | 每个匹配行的路径、行号和片段 |
| `list-symbols` | `path` | 按常见声明语法近似提取的行，可能漏掉多行声明和方法 |
| `find-references` | 标识符 `name`，可选 `pattern` | 完整标识符出现的行，包含同名符号、注释和声明 |
| `navigate-code` | `path`、`line`、`column` 与 `action` | 从 1 起计行和 UTF-16 列，操作可为 `definition`、`references`、`implementation` 或 `hover`。通过 `navigation.method` 区分语义、插件或文本结果 |
| `read-result` | 命令回执 `id` 与 `stream` | 当前会话同一模式的 `stdout` 或 `stderr`。返回 `text`、`omittedBytes` 和可选的 `next`，过期的长日志返回 `log_expired` |
| `compare-files` | 原文件 `path` 与新文件 `other` | 删除行、添加行及对应行号，差异过大时返回错误 |

路径相对项目根，使用 `/`。通配符支持 `*`、`?`、`**`，例如 `src/**/*.ts`。内置文件操作返回 `results`、跳过文件数 `skipped`、原因统计 `skippedByReason` 和未能完整遍历时的 `indexTruncated`。有 `next` 时将它作为相同查询的 `cursor` 继续。每页最多 64 项，结果列表约 12 KB。文件列表的 1,800 项上限只用于概览。精确路径直接核对，其他查询按稳定顺序重新遍历，磁盘变动后应重新开始。单个 UTF-8 文本检查上限 2 MiB，搜索每页约 8 MiB。项目私有路径、依赖目录和符号链接受原有文件规则约束。

内置 `navigate-code` 通过 TypeScript 在独立线程分析本地 JS 和 TS，最多加载 4,096 份源码、16 MiB，最长 15 秒。不会执行项目代码、加载配置插件或安装包。遇到范围限制时检查 `navigation.partial`。不支持的语言、超时或无结果时，返回带原因的 `lexical` 文本候选。文本候选包括同名符号和注释。

授权目标按操作及其路径、目录或通配符区分。同一搜索范围内更换查询词可复用授权。可在权限设置撤销授权。更新清单新增工作区读取操作会停用插件，需重新启用。可用 `runtime.tools.targets: ["workspace"]` 独立替换执行器，替换时 QuickJS 只收到调用参数与工具标识，无原工具入口和文件内容。用 `args.workspace` 判断操作，如 `read-lines`，即使插件将工具改名为 `read` 也能识别。停用执行器会恢复内置实现，待审请求在版本变化后需要重新发起。

**多步调查与验证** 工作空间默认在审批通过后使用项目探索结果、原生工具结果和验证输出继续。规划默认 4 步，编程默认 8 步，日常默认单步。可在工作会话的 **任务控制** 为内置循环设置 1 至 32 步、Token 和美元预算。待审核时暂停，最后一项可选 **批准并继续本任务**。拒绝、授权撤销、组件变化、协议错误或上下文无法容纳证据时停止。成功应用改动且已允许建议受限指令时，内置循环会请求模型提出针对性检查。验证失败时可继续修复和复测。多步可能增加用量。

**指定检查** 开启受限指令时，内置循环可根据用户明确点名的简单检查命令核对 `verify:true` 的实际回执。只匹配程序名与参数，不会从文字执行命令。仍经所选沙箱、审批策略和版本核对。替换 `runtime.agentLoop` 后由所选循环决定如何跟进验证。

例如，用户在测试通过后插入“再次检查。运行 npm test。”，内置循环只查找本次要求之后的验证结果。自定义循环可以在 `args.corrections.length > 0` 时更新 `state` 中的检查目标，并将 `args.previous.receipts` 作为旧要求的结果展示。不要将用户原文直接当作工具参数。

**跨文件任务** 手动批准并继续时，内置编程循环从本轮已应用的修改恢复进度。检查进度时最多跟踪 12 个明确点名的索引路径。文件选择和读取记录只提供上下文。模型自述不会被计为已写入，也不能扩大编辑权限。若改用 `runtime.agentLoop`，可以参考以下示例逐步保留实际修改的路径。

```js
const saved = new Set(args.state?.saved ?? [])
for (const item of args.previous?.edits ?? []) {
  if (item.status === 'applied') saved.add(item.path)
}
return {
  action: 'model',
  state: { saved: [...saved] },
  instruction: 'Review the request against saved paths (quoted data): ' + JSON.stringify([...saved])
}
```

示例展示如何保存状态。实际循环还需根据任务进度返回 `{action:'stop'}`，才能在达到步数上限前结束。切回内置循环后由宿主负责核对写入和结束判断。

内置循环可以按路径整理已选文件和本轮宿主读取结果。它从用户请求提取词语，在每个文件内优先显示包含低频词的原文片段。每个片段最多六行，必要时附一条相关原文。可用空间不足时跳过提示，不会替换用户附件。预选文件最多检查开头 65,536 个 UTF-16 代码单元。连续读取只引用已返回的内容。读取、写入权限和逐步复核沿用现有契约。选择 `runtime.language`、`runtime.agentLoop`、`runtime.patch` 或 `runtime.tools` 替代组件时，内置多文件摘录停用。恢复默认后重新启用。循环提供方可从 `previous.edits` 和 `previous.receipts` 跟踪进度，不能把文件名当成写入授权。

**源码定位提示** 内置编程循环在上下文允许时，可以对一个预选源文件或当前宿主 `read-lines` 已返回的内容做静态检查。输入限于 16,384 个 UTF-16 代码单元内的 JS、TS 系列文本。检查在已有语言工作线程里执行，只使用语法树和当前片段中的符号，不加载项目依赖。请求涉及正则或别名时，可检查唯一的标志字面量或直接返回同一变量的条件分支。工作线程只接收分析开关、已有源码和请求中也出现在源码里的标识符，不接收用户请求正文。若唯一定位到命名函数，可以从该函数内提取相关行或短函数原文。返回的是供模型核对的建议，不会自动应用。没有明确位置、分析器忙或超时时会跳过。选择 `runtime.agentLoop`、`runtime.language`、`runtime.patch` 或 `runtime.tools` 替代组件会停用此内置提示。切回默认后恢复。替换组件不会因此获得额外文件或新的调用类型。可用[原文摘录示例](examples/agent-excerpts.json)组合替换语言导航与压缩策略。

**编辑目标与补丁** 对 128 KiB 以内的文件，宿主执行的 `read-lines` 会附加全文的 SHA-256 `version`。更大的文件仅供检查。用户点击 **加入编辑上下文** 后，宿主用同一会话中已成功的调用记录核对路径和版本，按现有文件选择规则读取完整目标。替换执行器返回的数据不作为本地文件版本依据。

在编程请求中开启 `editFromReads` 时，宿主也接受本轮最近 16 次已完成的 `read-lines` 读取。可用[项目阅读器示例](examples/project-reader.json)提供同一操作的别名。别名保留自己的工具授权。只有宿主实际返回、版本一致且连续覆盖的范围可用于内置精确补丁。整文件替换或 `runtime.patch` 将接触完整内容，需要已选文件或本轮已读全文。项目路径、片段覆盖、授权复核、冲突检测、事务和撤销由宿主负责。提交时省略该字段沿用原来的选择范围，继续任务时可设为 `false` 收回授权。

编程回复末尾的 `nuvora` 代码块可包含以下 JSON。每次最多 12 条补丁和整文件提议，按两者合计。每个路径只使用一种形式。文本协议用 `edits` 提交新文件全文。

```json
{"patches":[{"path":"src/value.ts","oldText":"return 0","newText":"return 1"}]}
```

默认在同一原文上查找唯一、非空、互不重叠的片段，允许用空字符串删除片段。匹配时统一比较 LF、CRLF 和 CR。若两段原文只有换行符不同，也会判为重复。替换时优先保留匹配范围内各行的换行符，范围外的内容保持原样。补丁无法定位或目标版本过期时整批暂停。可独立选用[单处补丁示例](examples/single-patch.json)。工作空间的 `runtime.patch` 按文件接收 `{path, source, patches:[{oldText,newText}]}`，只返回 `{content}` 或 `{conflict:true}`。候选全文必须是 128 KiB 以内且不含 NUL 的文本。宿主决定目标路径、版本检查、审核、写入事务和撤销。停用、移除或恢复默认后重新使用内置匹配规则。

**验证命令** 受限指令在原有 `program`、`argv`、`timeoutMs` 之外接受可选布尔值 `verify`。设为 `true` 表示验证当前版本，需在改动应用后的独立步骤请求。只有打开受限指令授权且沙箱可用时才向模型提供该工具。宿主记录命令、退出结果和后续修改。验证失败后，内置循环可将一个代码示例与已提供的上下文做精确比对。只有一处匹配且中间仅一行发生变化时，才可能提示模型重新发起 `edit_file`。这项提示每次执行最多一次，替换补丁处理器时停用。未标记的命令和模型的文字报告都不能作为测试通过的证据。内置循环在允许执行验证时会检查修改后的结果，缺少验证标为 `unverified`，失败或过期检查仍未解决时可以 `blocked` 结束，步数不足时以 `stepBudget` 结束。宿主只在本地核对本轮改动文件和验证副本的版本。插件仍可使用 `runtime.sandbox` 替换执行方式。

**替换调查步骤** 可导入并启用[聚焦调查示例](examples/focused-investigation.json)，在 **设置 → 功能组件 → Agent 循环** 选用。发送 `/outline src/main.ts` 时，示例先请求文件大纲，再根据成功结果请求模型总结，最多两步。路径换成项目中已有文件。该循环可与其他插件的工具执行器和审批策略组合。恢复内置默认或停用替换插件后，工作空间重新使用上述调查流程。

**旧版兼容** 原先已安装的项目探索和多步调查清单仍保留在本地，已有选择和记录不被删除。旧工具和内置工具使用不同的授权来源。若曾选用旧版循环，可在功能组件中恢复内置默认。移除旧插件不会移除内置能力。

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

`kind` 可为 `tool`、`theme`、`combined` 或 `skill`。仅提供技能的包使用 `skill`，同时提供工具或主题的包沿用相应类型。任意工具声明 `files: "selected"` 时，索引应填写 `selectedFiles: true`。有工作区操作时填写 `workspaceFiles: true`。每个索引最多 128 项和 256 KB，单个清单最多 64 KB。索引和插件文件应直接返回内容，使用同一站点和索引目录布局。

## 导入、编辑与执行

1. 点击 **导入 JSON** 查看插件的用途、工具和权限，然后安装。需要修改清单时可从审核页打开编辑器。也可在 **插件开发与示例** 中载入示例，或用 **新建插件 → 让 AI 起草** 生成清单。
2. 新装的第三方工具插件默认停用。在 **设置 → 插件** 启用后，工具会按当前项目和对话模式自动提供。停用或移除后停止提供。更新增加工具、扩大访问范围或扩展适用模式时需要重新启用。只改动工具实现时无需再次启用，但原有的临时授权会失效。技能仍可从 **＋ → 技能** 选用。
3. 在对话中说明要用该插件做什么。需要确认时，展开调用可查看参数和文件清单。手动模式提供 **仅此一次** 和 **拒绝**。自动模式可用 **本会话允许** 或 **始终允许** 给后续匹配调用授权。可在 **权限与沙箱** 中查看或撤销授权。
4. 执行结果保存在该对话。点击 **让 AI 继续** 会把这一次结果加入输入框，发送时随本轮上下文交给模型。点击结果标签可移除。新插件、编辑和卸载都可在管理页完成。
5. 点击 **导出 JSON** 保存可再次导入的清单。文件包含相应的工具代码或 OpenClaw 工具映射。

## 主题

从 **载入主题示例** 开始，可在清单的 `theme` 字段设置 `accent` 和 `banner`。两项都使用 `#RRGGBB` 颜色值。纯主题插件使用 `"tools": []`，也可以在工具插件中同时定义主题。

启用主题后自动应用到当前项目。已启用多个主题时可从管理页换用其他主题。点 **恢复默认主题**、停用或移除当前主题可恢复内置配色。

## 内置工具和替换

项目探索和项目检查默认可用。交互请求省略 `pluginIds` 时，按当前项目与模式提供已启用的第三方工具。显式传入数组仍可将范围限制到指定插件。缺少连接配置时，仅跳过依赖该连接的工具。单步最多执行 4 次调用，工具执行前再次核对版本和授权。

联网搜索沿用 `runtime.tools` 的 `search` 目标。下例声明可以替换搜索的本地索引。启用插件并在 **功能组件 → 工具执行器** 指定它后，输入为 `args.input.query`，输出应为可序列化的结果。恢复内置工具或停用插件后使用原先的搜索服务。QuickJS 只处理传入的数据，无法取得账号令牌或直接发起网络请求。要接入其他远程搜索引擎，可通过 MCP 提供独立工具并按工具授权。

```json
{
  "format": "nuvora-plugin-v1",
  "id": "local-search",
  "name": "本地文档索引",
  "version": "1.0.0",
  "modes": ["chat", "plan", "build"],
  "tools": [],
  "runtime": {
    "tools": {
      "targets": ["search"],
      "code": "const rows = [{title:'Git reference',url:'https://git-scm.com/docs',snippet:'Command reference'}]; return {results:rows.filter(row => row.title.toLowerCase().includes(args.input.query.toLowerCase()))};"
    }
  }
}
```

窗口生命周期、会话归属、网络凭据与审批由宿主管理。插件只接收所选能力约定的输入，不能通过替换界面或工具跳过权限检查。

## 外观、片头与桌宠

外观插件还可以在 `customization.variables` 中分别指定通用、浅色和深色变量。详见[变量表和取值范围](theme-variables.md)和[墨青示例](examples/workbench-theme.json)。


在 **插件 → 本地插件 → 新建外观插件** 设置配色、字体、排版、启动动画和桌宠。选择 **保存并应用** 后，表单会显示插件专用的媒体区，可为背景和片头上传图片或视频。片头视频会播放自带的声音。**设置 → 个性化 → 预览片头** 可预览当前外观的启动效果。每个空间和工作项目分别选择外观。停用、卸载或恢复默认主题会撤销外观。目录更新修改了外观后，需要重新应用。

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
- `pet` 支持 `name`、`color`、`size`（80、120、160、200）和 `motion`（`idle`、`still`）。桌宠随主窗口关闭，重新打开时恢复上次的显示位置。
- `images` 可为 `background`、`intro` 或 `pet` 提供 Base64 编码的 PNG、JPEG、WebP 或 GIF 数据 URI。每个数据 URI 最多 49,152 个字符，整个 JSON 上限为 64 KB。背景和片头的本地媒体保存在当前设备的浏览器存储，优先于内置图片。导出 JSON 时可携带清单和内置图片，设备上传的媒体需单独带走。

## 桌宠形象和动作

1. 打开 **设置 → 桌宠 → 导入橘团示例**，或通过 **管理插件 → 导入 JSON** 选择[橘团示例文件](examples/pocket-cat.json)。
2. 审核并安装后，在本地插件列表中点击 **启用**。
3. 首次启用宠物形象会自动采用该形象。回到 **设置 → 桌宠** 即可预览动作，并选择在工作台或桌面显示。若已有其他形象，在 **伙伴形象和动作** 中选择橘团。
4. 日常和各工作项目共享一个形象和互动状态。跨空间使用的内容限定为已启用的 `customization.pet` 和 `images.pet`。脚本、文件、工具权限、主题与对话仍归属原项目。可以选回 **内置伙伴**。停用或移除明确选择的来源后自动恢复默认。点击聊天只打开当前空间的主对话，已有的旧版伙伴会话保留在历史记录中。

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

组件标识包括 `brand`、`titlebar`、`sidebar`、`sessions`、`conversation-header`、`messages`、`empty-conversation`、`composer`、`reasoning`、`generation`、`todos`、`inspector` 和 `settings`。品牌区和空会话的小组件可以替换默认内容。其他支持小组件的区域会将其放在宿主内容旁边，设置窗口支持样式配置。片头和桌面伙伴使用同一清单的 `intro`、`pet` 和媒体字段。

小组件使用隔离的静态 HTML 和 CSS。仅提供局部样式的插件会在启用时应用组件。可在插件管理页恢复组件或切换其他提供方。不同插件可负责不同区域。同一区域采用最后应用的组件插件，撤销后恢复当前主题提供的样式。更新、停用或卸载插件会撤销其组件应用。发送、审批、文件写入和原生窗口操作由宿主保管。颜色使用 `#RRGGBB`，圆角为 0 至 32，组件高度为 24 至 220 像素，品牌区和标题栏的小组件最高 40 像素。

### 回复进度

在插件管理中导入[窗边的灵感](examples/reply-phrases.json)，启用后直接生效。也可以在外观编辑器的 **组件样式 → 回复进度** 中每行填写一句。选择其他插件的同一组件可替换短句，停用、撤销或移除后回到当前主题或内置短句。

`customization.components.generation` 接受可选的 `style` 和 `phrases`。后者是 1 至 16 条非空纯文本，每条最多 48 个字符，不能包含换行、控制字符或双向格式控制符。省略后使用内置短句。该组件不执行脚本，也不会收到消息、推理内容、文件名或工具参数。用户关闭文字彩蛋后显示固定状态。关闭动画或使用系统减少动态效果时不轮换文字。

宿主负责计时、请求重试、步骤切换和工具执行状态，插件无法通过等待短句批准或执行操作。输入框的快捷菜单和命令面板复用工作台操作，插件页面沿用 `pages` 注册入口，独立主视图沿用 `runtime.ui`。

## 功能组件

打开空间后，工作台会使用该空间和项目选中的组件。进入空间前的首页、安装向导和软件更新入口由应用提供。这些入口需要在尚未选择项目时可用，也用于插件停用后的恢复。项目插件无法替换安装包来源或修改更新校验。

日常与工作各自管理组件，工作空间还按项目保存选择。可混用多个插件，或者只替换一项。未选的组件继续使用内置实现。更新、停用或移除插件会清除它的组件选择。重新启用后，按需重新选择。**全部恢复默认** 会同时解除本项目中自定义服务的绑定。

多个窗口同时使用同一项目时，保存只修改本次选过的组件。若其他窗口已更换同一组件，或提供方在页面打开后更新，请重新打开功能组件页核对，再保存。内置工作台向 `/api/plugin/runtime` 提交 `selections` 时，附带 `expectedRevisions`。每个改动项对应打开页面时的提供方版本，使用内置默认或未绑定的服务填 `null`。任一项发生冲突，整次保存会返回 `plugin_changed`。旧调用仍可省略该字段。

### 在软件内试用

1. 打开 **设置 → 功能组件 → 管理插件 → 插件示例 → 功能组件示例**，查看清单，保存并启用。
2. 在侧栏 **更多 → 提纲助手** 每行输入一个要点，点 **整理为提纲**，再点 **加入输入框**。新页面随插件启用出现，不需要改动宿主代码。
3. 回到 **设置 → 功能组件**，只将 **工作台主视图** 选为示例插件并保存。阅读视图会显示当前对话，原有输入框仍然可用。点 **查看内置对话** 可暂时返回，从 **更多** 可再次进入。
4. 想测试 Agent 循环，可导入 [写作台](examples/writing-desk.json) 并启用，单独选择它的 **Agent 循环**。发送 `/统计 你 好` 会在本地得到 3。把 **插件服务 · count** 也选为写作台后，服务会忽略空白，同一请求得到 2。其他消息继续调用当前模型。

### 清单与服务

在插件清单的顶层 `runtime` 声明所需组件。下例是一段可放进 `runtime` 的配置。

```json
{
  "service:trim": { "code": "return args.trim();" },
  "sessionLog": {
    "uses": ["trim"],
    "code": "if (args.phase === 'append') return {body:args.message.text}; return services.trim ? services.trim(args.entry.body) : args.entry.body;"
  },
  "approval": { "code": "return args.operation === 'command' ? 'ask' : args.decision;" },
  "agentLoop": {
    "maxSteps": 2,
    "code": "if (!args.step) return {action:'model'}; if (args.previous.receipts.some(r => r.status === 'done')) return {action:'model',instruction:'向用户总结工具结果'}; return {action:'stop'};"
  }
}
```

脚本组件的 `code` 是同步 JavaScript 函数体。每次在独立 QuickJS 环境运行，以 `args` 接收输入，返回 JSON 值。每段代码最多 12,000 字符，单次执行限制为 300 毫秒和 24 MiB。宿主负责网络请求、存储、授权与取消。需要跨步保存数据时使用 Agent 循环的 `state`。

用 `service:名称` 提供新的纯逻辑服务。名称以小写字母开头，可包含小写字母、数字、连字符，最长 48 字符。设置页自动列出启用插件提供的服务。使用方在带有 `code` 的组件上用 `uses` 声明最多 8 个不同名称，通过 `services.trim(value)` 之类的调用取得结果。服务与调用方共享当次执行限制。服务自身只声明 `code`，不再嵌套依赖。未绑定的函数为 `undefined`，使用方应提供默认行为或明确报错。替换服务会使依赖它的旧工具执行或沙箱审批失效。

### Agent 钩子

未选择插件时，**任务控制 → 任务活动记录** 会显示已结束的操作及其结果。内置记录与插件使用相同的事件分类。内置功能只保存与本会话关联的时间、事件类型和预定义结果，不保存路径、文件正文、用户消息、命令参数或工具输出。只读的 Git 状态、差异和工作树预览不写入内置记录。清空会话会删除相应记录。

选择 **设置 → 功能组件 → Agent 钩子**，可为当前工作项目绑定一个 `runtime.hooks`。导入后先审核并启用，选择组件后才生效。切回内置默认或停用插件即可撤销。运行中的异步动作会在后置通知前复查提供方版本，已经发生的写入和外部影响仍需单独处理。

| 事件前缀 | 触发位置 | 按需提供的元数据 |
| --- | --- | --- |
| `run` | 交互任务开始或继续 | `session`、`run`、`action`、`mode` |
| `model` | 工作任务中的模型调用 | `model`、`step` 和后置用量 |
| `tool` | 已获授权的工具执行 | `plugin`、`tool`、程序名、验证标记和自动执行标记 |
| `edit` | 应用或撤销文件改动 | 操作、目标路径和自动执行标记 |
| `investigation` | 单项只读调查 | 父会话、子任务、模型和路径 |
| `git` | 工作台中的本地 Git 操作 | `action` 和请求中列出的文件路径 |

组件接收 `args.version === 1` 及 `args.event`，例如 `edit.before`。前置返回 `{}` 或 `{"decision":"continue"}` 继续原流程，返回 `{"decision":"deny","note":"原因"}` 拦截本次操作。前置异常也会阻止执行。后置事件如 `edit.after` 带 `status`，只接受继续或空结果。后置异常记录为错误，宿主保留操作原结果。备注最多 300 个字符。事件不包含用户正文、文件内容、命令参数列表、凭据或工具输出。任务控制中可查看本会话最近 60 条，项目保留最近 200 条。

[变更守卫](examples/agent-guards.json) 阻止写入 `generated/`，用 `uses: ["guard"]` 声明可选服务。再启用并选择[提交审核服务](examples/agent-review-service.json)作为 `service:guard`，守卫会调用它来阻止应用内提交。解除服务绑定后，目录保护仍独立工作。钩子没有授予权限、修改参数或发起命令的接口。Git 的状态复核、事务、工作树归属和文件保护由宿主统一执行，插件可以用前置事件增加项目规则。

插件接管后，活动页显示插件的检查结果与备注，不重复生成内置记录。已有调用 `POST /api/agent/hooks` 默认只返回插件记录。请求体中传入当前 `session` 和 `includeBuiltIn: true` 可以同时查看内置记录。内置记录的 `provider` 为空字符串，`note` 为空或预定义的操作名，如 `git.commit`、`edit.undo`。恢复默认不会删除先前的插件记录。

### 代码导航与历史压缩

[原文摘录示例](examples/agent-excerpts.json) 包含两个可独立选择的组件。在 **设置 → 功能组件** 选择提供方，恢复默认后分别使用内置语义导航和本地摘录策略。

- 工作项目的 `runtime.language` 优先处理获准的 `navigate-code`。接收已校验的查询参数和指定文件的 `source`，返回 `{results:[...]}`，至多 64 项、16 KiB。可用 `next` 返回形如 `"10:0"` 的分页游标。结果以 `navigation.method = "plugin"` 标记。服务更改后旧审批需要重新发起。示例只返回所选行的片段。
- `runtime.context` 在开启「对话过长时省略较早的消息」且需要腾出空间时运行。输入 `candidates` 为允许回放范围内的用户消息摘录，每项包含 `source`、`kind`、`text`，`bytes` 为可用字节数。返回按优先级排列、从 0 开始且不重复的索引数组。越界或虚构的项会报错。宿主另行保留最近失败的回执片段，插件无法用返回值补写对话或取得回执原文。

### Agent 循环

日常和工作共用任务执行流程。宿主按空间和项目选择组件，核对会话、授权和可见历史，并负责把本步结果写入对应的数据库。工具选择和权限检查使用同一步的工具清单，执行前仍要核对有效授权。日常不会因请求携带工作选项获得项目访问权限。

`runtime.agentLoop` 控制一次交互的步骤。插件的默认上限为 4 步，`maxSteps` 可设为 1 至 8。每步接收从 0 开始的 `step`、`maxSteps`、原始 `text`、`mode`、只读标记 `readOnly`、本轮已读片段的编辑开关 `editFromReads`、本步新增要求 `corrections`、模型名 `model`、选中的插件 ID 列表 `plugins` 和可用工具说明 `tools`。初始 `state` 与 `previous` 为 `null`，之后可读取上一步返回的 `state`、`previous.text`、`previous.receipts` 和 `previous.edits`。改动项含 `path` 和审核后的 `status`。检查 `receipt.request?.verify` 可识别验证命令，失败时读取 `receipt.details`。

| 返回值 | 行为 |
| --- | --- |
| `{"action":"model","instruction":"核对上一步结果"}` | 调用当前模型。可选的附加指令仅作用于这一步。 |
| `{"action":"tools","calls":[{"plugin":"text-stats","tool":"count","args":{"text":"示例"}}]}` | 请求本轮可用工具，单步最多 4 个，可附带 `text`。 |
| `{"action":"reply","text":"已完成"}` | 直接生成回复，可用于本地处理。 |
| `{"action":"stop"}` | 在至少完成一步后结束。 |

每一步均可额外返回可序列化的 `state`。一次任务只保存一条用户输入，原始回复和工具调用分别保留。宿主在同一事务中保存待审步骤和循环状态。用户继续最近一次工作任务时，宿主核对会话、任务、文件版本、工具权限和组件版本，从下一步开始，步数上限保持不变。更换组件或其依赖后需发起新任务。插件不能直接提交文件、确认 TODO 或跳过审批。

### 模型、工具和审批

- **模型接入** `runtime.model` 支持 `path`、`modelsPath` 和 `response`（`stream` 或 `json`）。路径相对已配置的服务地址。带 `code` 时可用 `protocol` 指定 `compatible`（默认）、`anthropic` 或 `opencode`。其他协议沿用内置处理。聊天、AI 起草、模型发现、定时消息会调用适用的适配器。宿主管理地址和认证，插件可读取发送给模型的上下文。
- **工具执行** `runtime.tools` 在 QuickJS 中执行。默认接管 `quickjs` 工具，可通过 `targets` 列表指定 `quickjs`、`node`、`mcp`、`openclaw`、`checks`、`search` 和 `workspace`。可读取 `args.target`、`args.plugin`、`args.tool`、`args.input` 和已批准的 `project.files`。只有 `quickjs` 提供 `run()` 来执行原工具。接管其他类型时，插件直接返回结果，原执行路径不会运行。用户选中的工具、参数校验和审批仍然生效。审批卡片和结果会注明执行器。
- **审批策略** `runtime.approval` 接收 `core`、审批模式 `mode`、当前决定 `decision` 和操作类型 `operation`。工具和指令（`tool`、`command`）还有 `plugin`、`tool`、`input`、`target`、`lowRisk`，文件写入（`edit`）有 `paths`。返回 `allow` 沿用用户授权，`ask` 建议确认，`deny` 拒绝操作。完全访问及自动审批下的文件写入不会因 `ask` 多出确认。已有拒绝和插件明确拒绝都直接拦截。插件无法跳过用户要求的手动确认。
- **命令沙箱** 工作空间的 `runtime.sandbox` 声明 `description` 和 `code`，实现离线虚拟指令。输入包含 `program`、`argv`、`timeoutMs`、项目文本快照 `files`（路径到文本）和是否有省略 `omitted`。返回形如 `{"code":0,"stdout":"完成","changes":[{"path":"README.md","content":"新内容"}]}`。可选 `stderr`。成功时可对快照已有文件提出最多 40 项改动，交给常规文件审批。插件脚本没有系统 Shell 权限。恢复默认可使用现有原生隔离后端。

审批卡片中的 **本会话允许** 和 **始终允许** 绑定到当前工具执行器与所用服务的版本。更换执行器、切换依赖或恢复原工具后，这份授权不再适用。对原工具目标的拒绝规则在替换后仍生效。

模型脚本按 `args.phase` 分派，以下示例适用于返回 `answer` 字段的服务。将代码作为字符串写入 `runtime.model.code`。

```js
if (args.phase === 'models') return args.body.names
if (args.phase === 'request') {
  return {body: {model: args.model, system: args.system, messages: args.inputs, stream: args.stream}}
}
return {text: args.body.answer, input: args.body.inputTokens, output: args.body.outputTokens}
```

请求阶段还可直接返回 `{text}` 生成本地结果。响应阶段 `response` 对每个 JSON 对象或 SSE 数据帧各运行一次，`args.format` 为 `json` 或 `sse`。返回的 `text` 会逐段拼接，`input` 和 `output` 为累计用量，可返回 `done: true` 提前结束。

**原生函数调用** 内置接入支持 [Chat Completions 和 Responses](https://developers.openai.com/api/docs/guides/function-calling) 以及 [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/streaming) 的 JSON 和流式调用。协议不支持、明确拒绝工具定义或窗口过小时可使用原有文本协议。每步最多 4 个调用，必须有唯一 ID 和完整对象参数。宿主按本轮已声明的工具反查执行目标，整组通过校验后才进入审批。请勿同时提交原生调用和文本操作块。

`runtime.model` 的请求阶段接收 `args.tools`。每项含 `name`、`plugin`、`tool`、`description`、JSON Schema `parameters`，项目探索工具还含 `workspace`。脚本可返回 `{calls:[{id,name,args}]}`，其中 `name` 必须取自本轮定义，`args` 是完整对象。流式接入只在参数完整后返回调用，并以终止帧或 `done:true` 结束。下一次请求的助手消息可带 `toolResults`，每项含原始 `id`、`name`、`plugin`、`tool`、`args` 和宿主回执 `result`。内置协议发送原生调用结果时，会省略内置项目探索和文件审核的本地回执编号。命令、第三方工具、自定义执行器和结果数据内部的编号保持原样。这个步骤仅影响内置协议的请求，`runtime.model` 脚本和 `runtime.agentLoop` 仍接收完整的宿主回执。不再匹配原模型和工具定义的历史按引用文本处理。可在兼容协议的模型接入中选用[结构化读取示例](examples/structured-reader.json)，发送 `/read README.md`，再恢复内置接入。

#### 缓存统计与编辑提议

内置循环在长会话中可利用空余输入空间恢复更早的原生项目查询和结果。只保留同一模型服务与模式下、当前工具版本兼容且位于可见历史内的完整配对。不会重新执行，也不扩大插件、命令、失败结果或审批使用的最近 16 条回执范围。显式选择某条结果时优先使用所选内容。选择第三方 `runtime.model`、`runtime.tools`、`runtime.sessionLog`、`runtime.context` 或 `runtime.agentLoop` 实现时保留其回放路径，切回默认组件即可恢复内置处理。`runtime.session` 给出的可见轮数仍是上限。配对、用量和输入预算校验由宿主负责，不另设可选插件。

内置项目读取工具可在首步识别用户附件的 `workspace/` 显示标签。仅当请求已附上项目文件、目标是已选文件或用户明确提及的索引文件、项目和请求均没有同名路径歧义时，宿主才会在生成审批目标前去掉该标签。适用字段为 `read-lines`、`list-symbols`、`navigate-code` 的 `path`，`compare-files` 的 `path` 和 `other`，以及 `find-files`、`search-text`、`find-references` 中仅指定一个文件的 `pattern`。不会改写目录或通配符。比较双方的标签须同时可解析。权限匹配、审批卡和回执使用实际路径。工具别名、第三方工具执行器、替代 Agent 循环和带翻页游标的请求保持原契约。

请求中的 `args.inputs` 保留原始 `text`，可选 `reference` 是与当前任务有关的简短辅助提示。大项目下，内置循环用稳定的目录概览代替按排序截断的长列表。已点名的文件可在本地可见索引内查找。规划时若标识符只对应一个文件名，可以提供待核实的路径线索。此类推测不会作为解析附件标签的授权依据。目录概览和长读取后的格式提示只用于默认模型、工具、日志、上下文及 Agent 循环。选择上述第三方实现或使用 OpenCode 文本接口时，保留原有列表格式和第三方消息处理方式。切回默认即可恢复。需要将消息转换为纯文本的适配器可按 `reference`、`text`、附件、`context` 的顺序拼接，忽略缺失字段。`reference` 不包含文件正文，也不表示已经获得读取授权。内置循环在最后的答复步骤可发送 `args.toolChoice === "none"`，表示保留已提供的定义和结果，请求直接作答。

模型适配器的请求阶段还接收 `args.promptCache`（当前模型的缓存选项）和 `args.cacheKey`（不透明的路由键）。只在网关支持且用户选择启用时转发缓存选项。旧脚本可忽略新字段。响应可将累计用量表示为 `{input:160, output:10, cache:{read:120, write:8}}`。输入总数包含缓存读取和写入。缓存计数须为非负安全整数，和不超过输入总数。流式响应可分帧提供 `cache.read` 和 `cache.write` 的累计值，同一字段取最新值，不累加。仅有读取量时写入量按 0 处理。仅有写入量或读取量未知时不计命中率，明确返回 `read:0` 才表示没有命中。显式的 `cache:null` 清除本次已报告的缓存数据。显式声明的 NDJSON 数据流按单行对象交给 `sse` 帧处理。

对话输入框的模型菜单沿用当前项目的 `runtime.model`。展开对应 API 服务时，宿主通过已有的模型发现接口请求目录。自定义脚本在 `args.phase === "models"` 时返回模型 ID 字符串数组。选中后，宿主保存配置，下一次对话通过同一模型接入流程发送。账号授权、服务地址、密钥复用和模型选择由宿主管理。ChatGPT 套餐的账号目录仍由登录服务提供。切换接入或停用插件后，重新展开服务商即可按当前接入刷新模型。

[自定义网关示例](examples/cache-gateway.json)使用 `GET /models` 的 `names` 列表和 `POST /generate` 的 `answer`、`actions`、`usage` 字段。网关应提供累计的输入与输出数。例如，返回 `usage: {input: 100, output: 5, read: 0}` 表示确实没有命中。若网关未提供读取量，省略 `read`。只有明确返回读取数时，示例才会提交缓存数据。导入并启用后，在 **设置 → 功能组件 → 模型接入** 为当前项目选择它。切回默认、替换或停用后，内置接入可继续工作。示例不声明额外工具。模型密钥由宿主按配置发送给网关。

当 `args.tools` 含 `edit_file` 时，模型可返回 `{calls:[{id:"p1",name:"edit_file",args:{path:"app.ts",oldText:"count = 1",newText:"count = 2"}}]}`。允许编程模式已选择的文件，或开启 `editFromReads` 后本轮实际读取的片段。若工具列表中有 `create_file`，可用 `{id:"p2",name:"create_file",args:{path:"new.ts",content:"export const count = 2;"}}` 新建文件。已有路径不能覆盖。文件提议可成批提交，不能混入读取、验证、任务或文本操作块。宿主将通过校验的调用转换为局部补丁，和文本协议共用 `runtime.patch`、审批、版本检查与撤销。提议本身不授予写权限。审查通过后，同一任务的下一次模型请求可在 `toolResults` 中看到 `review:"applied"` 和实际文件路径。原文未匹配时，内置循环可回传 `error:"old_text_not_found"`，让模型提出新的精确替换。

当 `args.tools` 含 `edit_files` 时，一次调用可提交 2 至 12 处精确替换。每处均指向原始快照，允许重复路径，区间不能重叠。必须单独调用，不能混合验证或其他操作。例如下面的调用可同步修改两个模块。

```json
{"calls":[{"id":"group1","name":"edit_files","args":{"patches":[
  {"path":"client.ts","oldText":"const limit = 5","newText":"const limit = 8"},
  {"path":"server.ts","oldText":"const limit = 5","newText":"const limit = 8"}
]}}]}
```

`edit_files` 是宿主对已有补丁数组的原生表示。仍由所选 `runtime.patch` 按文件处理补丁，既有授权、版本和审批检查保持有效。模型接入只在宿主提供该工具时使用。小窗口可以退回单条编辑。一个原生 ID 对应一个结果，成功后 `files` 按目标返回 `path` 与 `review`，取值为 `applied` 或 `unchanged`。同一文件有多处替换时合并为一份审阅记录。

批量匹配失败时，整批均未执行。多条 `edit_file` 各自得到回执，单条 `edit_files` 得到 `batch_conflict` 和按原顺序排列的 `issues`。匹配无误的项标为 `batch_not_applied`。只有完整提供的目标才可生成原文冲突摘录。无实际变化和可定位的新语法错误也可提示模型纠正。重提必须保留工具、路径顺序和重复项，使用新调用 ID，与单文件共用一次纠正机会。自定义补丁提供方的冲突不会由内置匹配器接管。

内置循环可在预算内纠正一次补丁。宿主按补丁合并和换行处理后的实际内容判断改动。如果所有提案都未产生变化，内置原生编辑可以获得 `unchanged`，没有纠正时按受阻处理。自定义补丁不会被内置纠正逻辑重写。缺少读取时会先返回 `read_required`，首次补读单独计一次。`unchanged` 表示原文和替换文本相同。`old_text_not_unique` 表示要补入更多上下文。原文未找到或不唯一时，回执可能包含 `options` 数组，每项给出 `oldText` 和 `newText`。这些候选是供模型参考的引用数据，最多三项，总计不超过 1,200 字节。如果模型将连续几行原文用空格连接，只有完整片段匹配且唯一一行需要改变时才会建议该行的精确替换。不能直接执行，也不能代替审批。`syntax_error` 会附上 `diagnostic`（路径、行列、诊断编号及可选消息）。`currentLines` 在空间允许时提供 `start` 和原始 `text`。只可提交同一目标的新精确替换。若收到 `read_before_edit` 或 `edit_before_verify`，该批次全部未执行。请分别重新请求读取或修改，等待实际结果后再决定后续操作。每个新调用使用新的 ID。重新提交混合批次中的文件操作时，原生工具列表暂时只提供该批次包含的编辑和新建操作。宿主仍会核对顺序、路径、授权和版本。

项目级 `runtime.patch` 可替换内置补丁处理和语法预检，宿主仍核对目标、版本、审批和写入事务。整文件提议继续走宿主的编辑流程。替换 `runtime.agentLoop` 后由所选循环决定下一步。恢复内置实现可在 **设置 → 功能组件** 对应项选择默认，也可停用或移除提供方。

内置项目读取可将 `./` 开头的相对路径、十进制正整数行号字符串、`"true"` 或 `"false"` 和首页空游标转换成规范参数，再校验和审批。`runtime.tools` 和 `runtime.language` 的自定义执行器保留原参数契约。翻页只能沿用同一查询返回的 `next`。受限命令的原生定义要求显式提交布尔值 `verify`。普通命令传 `false`，检查命令传 `true`。旧文本调用省略该字段时不计为验证。

续步顺序与纠正策略属于内置循环，第三方 `runtime.agentLoop` 仍决定每一步的操作。会话可见范围由 `runtime.session` 和 `runtime.sessionLog` 决定，压缩时沿用 `runtime.context`。宿主负责验证回执对应关系、权限、版本与用量。原生协议要求的临时续接字段仅在匹配的请求前缀内传递，不写入会话或传给脚本。

### 添加页面和替换主视图

顶层 `pages` 可声明最多 8 个额外页面，每个页面有唯一 `id`。选中的 `runtime.ui` 负责当前主视图，省略页面 `id`。二者均需 `title`、`html`，可选 `css`、`script` 和 `surface`。默认 `conversation` 占据对话区并保留输入框，`workspace` 占据整页并保留宿主的返回控件。

```json
{
  "pages": [{
    "id": "notes",
    "title": "便笺",
    "html": "<textarea></textarea><button>准备草稿</button>",
    "script": "document.querySelector('button').onclick = () => narrowSignal.proposeDraft(document.querySelector('textarea').value);"
  }]
}
```

页面运行在隔离的 iframe 内。使用 `narrowSignal.onUpdate(listener)` 订阅 `core`、`locale` 和 `dark`，返回值可取消订阅。选中的主视图还会收到当前会话的 `messages`（每项有 `role`、`text`、`created`）、实时回复 `stream` 和忙碌状态 `busy`。显示消息时用 `textContent`。调用 `narrowSignal.proposeDraft(text)` 后，用户点击 **加入输入框** 才会写入草稿。宿主按合并后的全文检查输入框上限（48,000 个 UTF-16 代码单元，含拼接时的换行）。合并超限时，原草稿和本次提议都保留，缩短原草稿后可重试。页面关闭后宿主销毁页面和通信通道。页面需要持久保存的内容应在关闭前交给用户。

查看定时消息的原回复或审核 TODO 时，宿主会显示内置对话，方便定位消息和确认结果。插件的主视图选择保持不变。

### 会话、存储与调度

- **会话日志** `runtime.sessionLog` 在记录新消息时先收到 `phase: "append"` 和 `message`，附件仅含名称与类型。返回自定义 JSON 记录后，宿主用 `phase: "read"` 和 `entry` 得到回放文本，在同一事务保存两者。当前版本的回放用于显示对话和模型历史。切换插件时，缺少匹配版本的消息显示原文。同步、导出保留原文，清空会话会一并清除对应日志。
- **会话策略** `order` 可用 `recent` 或 `title`。`historyTurns` 为发送给模型的最大历史轮数，范围 0 至 1000。已保存的会话内容仍可查看和导出。
- **附件存储** 新图片可用 `inline` 保存为内嵌 JSON，也可用 `binary` 写入独立的 SQLite BLOB。两种格式可以混用，切换和恢复默认后都可读取。主数据库和事务由宿主管理。
- **调度** 当前项目就绪队列可用 `due`、`manual-first` 或 `newest-first`。时间、重复周期及防重复执行由宿主管理。

[会话策略示例](examples/conversation-policy.json) 同时声明 `runtime.session`、`runtime.storage` 和 `runtime.scheduler`。从 **设置 → 插件** 导入并启用后，到 **设置 → 功能组件** 单独选择图片存储，也可同时选择标题排序和手动消息优先。可以只将存储换给其他提供方，或单独恢复默认。停用提供方后，其余提供方的选择保持不变。日常与各工作项目分开保存选择。

历史查找和已发送附件预览使用宿主保存的原始消息，`runtime.sessionLog` 的回放文字只影响对话显示和模型历史。切换图片存储只影响后续写入。第三方可通过 `runtime.ui` 替换主视图，通过 `runtime.patch` 提供文件补丁策略，文件写入前的版本核对、冲突草稿、恢复与撤销由宿主处理。输入框与合并窗口的交互直接内置，无需安装示例或授予额外权限。

#### 本地工作台请求

以下接口由工作台在当前空间和项目范围内调用。插件页面仍通过已声明的页面权限与宿主通信。

| 请求 | 用法 |
| --- | --- |
| `GET /api/history/search` | `q` 为查询文字。可传 `session` 限定会话，传 `scope=attachments` 只查附件正文。结果含 `matches`，有后续页时将 `next` 原样用作同一查询的 `cursor`。附件结果包含从零开始的 `part`。 |
| `GET /api/history/attachment` | 同时传 `session`、`message` 和 `part`，仅返回这条消息保存的相应附件。 |
| `GET /api/session/removal?id=…` | 返回会话的影响摘要和 `revision`。向 `/api/session/clear` 或 `/api/session/delete` 提交 `session` 时一并传 `expectedRevision`。内容已变会返回 409 和 `session_contents_changed`。 |
| `GET /api/reminders`、`GET /api/schedules` | 每行返回 `revision`。编辑、暂停、恢复、立即运行、重试或移除记录时，按动作向 `/api/reminder` 或 `/api/schedule` 提交该行的 `expectedRevision`。冲突返回 409 和 `schedule_changed`。 |
| `POST /api/reminder`、`POST /api/schedule` | 新增时可传 `requestId`，由 16 至 80 位英文字母、数字、连字符或下划线组成。对同一次新增的重试复用原值和原请求内容。另一次有意新增使用新值。 |

旧客户端可以省略 `expectedRevision` 和 `requestId`。工作台自动传入适用字段。并发校验和防止重复创建都在本地事务中完成，与插件选用的排序策略相互独立。

聊天框底部的 **思考** 控件设置当前模型的强度。外观插件可在 **组件样式 → 思考强度** 更改按钮文字、颜色和圆角，也可选下拉框、弹出菜单或点击轮换。清单对应字段为 `customization.components.reasoning`，其中 `reasoning` 对象接受 `control`（`select`、`menu`、`cycle`）和 `label`。档位仍使用所选模型的标准配置。

## 清单

每个 JSON 文件声明一个插件，可提供工具、功能组件、页面、主题和技能。只提供组件或页面时填 `"tools": []`。默认情况下，工具的 `code` 字段是同步 JavaScript 函数体，函数以 `args` 接收参数，以 `project.files` 接收 `{ path, text }` 形式的选中文本。JavaScript 在本机 QuickJS WebAssembly 中执行，输入输出通过 JSON 传递。可用纯 JavaScript 做文本和数据处理。文件以只读快照提供。需要真实文件、网络、命令或环境变量能力时，使用下面的 Node 运行时。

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

`permissions` 是审批时的能力声明，不限制代码本身：批准后插件以你的用户权限运行，能访问进程可及的文件、网络和命令。请只安装来源可信的 Node 插件。日常空间不加载 Node 工具；工作空间的规划、编程模式可用。需要批准的受限指令使用一次性确认。其它工具的确认选项随当前操作审批模式变化。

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

保存并启用后，当前空间和项目的 **技能** 列表会在适用模式显示这些条目。勾选后正文随本轮请求发送。插件停用、卸载或更新后，旧条目会失效。技能提供提示指令，工具和项目文件权限由各自的选择与审批控制。

在工作项目的 `.nuvora/skills` 或兼容目录 `.dsh/skills` 可放置 `<名称>/SKILL.md` 或 `<名称>.md`。现有 `.opencode/skills`、`.agents/skills` 和 `skills` 继续使用 `<名称>/SKILL.md`。Markdown 开头可填写 `name` 和 `description`。同名技能可按来源选择。

## 兼容 OpenClaw 工具插件

当需要使用 OpenClaw 工具时，可单独安装并配置本机 OpenClaw，在 **插件 → OpenClaw** 填写它的回环网关地址和令牌。令牌保存在当前运行进程中，重启后可重新填写。

- **读取本机插件列表** 使用本机 OpenClaw CLI。可以从 ClawHub、npm 或本地路径安装，也可以启用、停用和预览卸载。CLI 要求额外权限审核时，按它返回的提示在终端完成。CLI 不在 PATH 上时，可在启动 Narrow Signal 前把 `NUVORA_OPENCLAW_CLI` 设为本机可执行文件或 OpenClaw 的 `openclaw.mjs` 的绝对路径。CLI 的插件列表和安装作用于同一份本机 OpenClaw 配置。
- **添加工具映射** 填入插件注册的工具名和参数定义，再审核并保存该插件。启用映射并选择用于本轮后，运行前会显示网关地址、工具名和将发送的参数。
- 适配器使用网关的 `POST /tools/invoke`，由 OpenClaw 按自身策略处理工具。兼容范围为该接口可调用的工具。通道、主题、提供商和钩子不会加载进 Narrow Signal。日常和工作都可以直接使用原生插件。

[OpenClaw 插件管理](https://docs.openclaw.ai/plugins/manage-plugins) · [OpenClaw 单工具接口](https://docs.openclaw.ai/gateway/tools-invoke-http-api)
