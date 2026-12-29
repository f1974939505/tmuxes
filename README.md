<div align="center">

# 🖥️ tmuxes

**简体中文** ｜ [English](https://github.com/f1974939505/tmuxes/blob/main/README.en.md)

### 6 个 Agent，谁在等你？

一个浏览器标签页，汇总本机、WSL 和 SSH 上的 **tmux 会话**。<br>
看进展、处理决策、验收结果，点一下回到对应终端。

**Claude Code · Codex · OpenCode · Hermes**

<p>
<a href="https://www.npmjs.com/package/tmuxes"><img alt="npm" src="https://img.shields.io/npm/v/tmuxes?style=flat-square&logo=npm&color=CB3837"></a>&nbsp;<img alt="tmux 3.x" src="https://img.shields.io/badge/tmux-3.x-1BB91F?style=flat-square&logo=tmux&logoColor=white">
<img alt="Linux, macOS, Windows 11" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows%2011-2b2b2b?style=flat-square">
<br>
<img alt="Node.js 22 / 24" src="https://img.shields.io/badge/Node.js-22%20%7C%2024-339933?style=flat-square&logo=nodedotjs&logoColor=white">&nbsp;<img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black">
<img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white">&nbsp;<img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white">&nbsp;<img alt="xterm.js 6" src="https://img.shields.io/badge/xterm.js-6-1f6feb?style=flat-square">
</p>

[快速开始](#-快速开始) · [接入 Agent](#-接入-agent) · [个人工作台](#-个人工作台) · [阅读与文件](#-阅读与文件) · [常见问题](#-常见问题) · [SSH](#-ssh-连接)

</div>

```bash
npx --yes tmuxes@latest
```

**终端、任务管理和状态提醒无需额外的模型 API。** AI 简报按需开启。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/workbench.png">
  <img src="https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/workbench.gif" width="100%" alt="个人工作台中有五个项目。点击 atlas-api 的待决策提醒，在 Claude Code 中选择保留旧接口，再回到工作台开启专注模式。">
</picture>

*16 秒看懂工作台 · 回答 Claude Code 的问题，再开启专注模式。演示使用虚构数据。* [查看静态图](https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/workbench.png)

### 一个项目，几个终端，一行任务

假设 Codex 在修复重复扣款，Claude Code 在给同一个项目补测试，远端还跑着一组性能基准。

- **看项目进展。** 把两个会话放到同一个文件夹，写下「修复重复扣款」。两边的进展可以合并成一份简报，切换终端时，目标仍在上方。
- **只在需要时打断你。** 关注最多 3 个项目。专注期间，其他项目的完成提醒先收起来，决策和错误仍然提示。
- **亲自验收。** Agent 本轮结束后，点开回答里的 PDF 和图片，或在 Git 面板检查改动。你来决定验收、继续跟进，还是先搁置。

如果它帮你少切了几次窗口，欢迎[在 GitHub 给 tmuxes 点个 Star ⭐](https://github.com/f1974939505/tmuxes)。也欢迎[告诉我你最想省掉哪一步](https://github.com/f1974939505/tmuxes/issues)。

## 🚀 快速开始

本机需要 Node.js 22.x（22.12 起）或 24.x 和 npm 10+。在运行会话的环境安装 tmux。Agent 沿用你已安装并登录的 CLI。

运行上面的命令后，浏览器会自动打开 [127.0.0.1:7420](http://127.0.0.1:7420)。第一次进入工作台可能是空的，点击 **查看会话** 就能开始。

1. **选目标。** 在左栏「会话」里展开本机、WSL 或 SSH 主机。SSH 需要你手动点「连接 / 重连」。Windows 用户想体验完整功能，建议选择 WSL 或 SSH。
2. **接入 Agent。** 在「+ 会话」下方展开「Agent 状态接入」，选好 Agent，点一次「安装 / 更新」。按[接入说明](#-接入-agent)完成信任或插件启用。只用普通终端可跳过。
3. **照常工作。** 打开已有会话，或点「+ 会话」新建。用 `cd` 进入项目，启动你已安装的 CLI，给它一个任务。空闲 shell 中也可点右上角的启动按钮。
4. **回到工作台。** 检测到 Agent 开始工作后，点项目旁的星标，写一句你要达成的目标。工作台只列出已识别的项目，完整终端列表始终在「会话」里。

**关掉网页后，tmux 里的任务会继续运行。** 下次打开页面选中原会话即可。要接收浏览器提醒，请保留一个打开的标签页。

> **从旧版升级 Codex 接入**　更新 tmuxes 后，在每个使用 Codex 的目标上执行一次「安装 / 更新」。下次直接运行 `codex`。若当前对话还在进行，可在 Codex 里执行 `/title app-name session-id run-state`，让本次会话立即显示标识。

### 在哪里安装

| 使用方式 | 准备工作 |
| --- | --- |
| Linux 本机，或在 WSL 内运行 tmuxes | 在该环境安装 Node.js 和 tmux。Linux 还需要 Python 3 和 C/C++ 工具链来编译 `node-pty`。 |
| macOS 本机 | 用 `brew install tmux` 安装 tmux，确保启动 tmuxes 的进程能在 `PATH` 中找到它。 |
| Windows 访问 WSL | 在 Windows 运行上面的 `npx` 命令，在各发行版内安装 tmux。侧栏会自动列出发行版。 |
| SSH 主机 | 本机需要 OpenSSH 客户端，远端需要 tmux。Node.js 只需装在运行 tmuxes 的机器上。 |
| Windows 原生终端 | 在「Windows (local)」创建 PowerShell、cmd 或可用的 Git Bash 会话。会话随 tmuxes 服务退出而结束。文件、Git 和 Agent 接入需要 tmux 目标。 |

<details>
<summary>Linux 依赖、全局安装和启动参数</summary>

在 Debian / Ubuntu 上运行 tmuxes 时，可安装以下依赖。若从 Windows 访问 Ubuntu，只需在 Ubuntu 里安装 `tmux`，接入 Agent 时再检查 `python3`。

```bash
sudo apt-get install -y tmux build-essential python3
```

希望直接使用 `tmuxes` 命令时，可全局安装。

```bash
npm install -g tmuxes
tmuxes
```

用 `--port` 指定端口，`--no-open` 关闭自动打开浏览器，`--help` 查看全部参数。

```bash
npx --yes tmuxes@latest --port 8080 --no-open
```

</details>

> **仅供可信的本机用户使用。** 服务只监听 `127.0.0.1`，没有登录验证。能访问页面的人可以操作真实 shell。请勿用反向代理、隧道或端口转发共享服务。[安全说明](https://github.com/f1974939505/tmuxes/blob/main/SECURITY.md)

## 🔔 接入 Agent

请在运行 Agent 的机器上准备好 tmux、Python 3.9+（`python3`）和对应 CLI。安装器读取交互式 shell 的 `PATH` 和配置目录，合并配置并备份改动前的文件。

| Agent | 安装后怎么用 | 状态与提醒 | 自动阅读 |
| --- | --- | :---: | :---: |
| Codex | 在 Linux（含 SSH 主机）或 WSL 的 tmux 中运行 `codex`。建议用 `/hooks` 审查并信任 tmuxes 回调。 | 支持 | 支持 |
| Claude Code | 重启 `claude`，等下一次 hook 事件关联会话。 | 支持 | 支持 |
| OpenCode | 重启 `opencode`，当前插件适用于 v1。 | 支持 | — |
| Hermes | 运行 `hermes plugins enable tmuxes-native-observer` 后重启。命名 profile 需要分别接入。 | 支持 | — |

<details>
<summary>查看安装入口、已关联的窗格和渲染后的回答</summary>

![展开 Agent 状态接入后可见安装按钮、四条窗格记录，以及带文件链接和公式的 Agent 阅读面板](https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/agent-reading.png)

</details>

### 怎么看状态

**在「会话」里先看提醒，再看圆点。** 例如，截图里的 `claude_review` 亮着绿点，旁边的「决策」说明它正在等你回答。红点表示任务仍在运行、后台工作或确认结束。绿点表示空闲或等候输入，灰点表示状态未知或尚未接入。

| 状态 | 含义 |
| --- | --- |
| 运行中 / 后台工作 | 主任务还在执行，或仍有后台命令、监控任务、子 Agent 或定时任务。 |
| 等待决策 | Agent 明确请求用户输入。请求持续到下一次刷新时才提醒。 |
| 确认结束中 / 完成 | 核对当前回合和关联任务。Codex 需要连续两次刷新确认，恢复旧对话时不会把旧回答当成新完成。 |
| 错误 | 主任务最终失败。单次工具失败后仍在重试时，任务可以继续运行。 |
| 未知 | 缺少可靠的会话关联或任务证据。Codex 仅报告等待审批时，无法区分人工审批和自动审核。 |

**想持续收到提醒，请保持目标展开。** 展开的目标约每 5 秒刷新一次，当前选中的 SSH 目标收起后也会继续刷新。会话行显示该会话当前活动窗格的状态。

正在前台查看的会话会静默更新。其他会话可触发侧栏提醒和提示音。页面在后台时，标签页标题也会闪动。可在「设置 → 提醒」调整。

会话多时，点击列表上沿或下沿的箭头跳到最近的未读提醒。折叠的文件夹会汇总提醒。会话可拖入文件夹，分组按目标保存。

<details>
<summary>Codex 如何关联窗格、确认完成和兼容旧模式</summary>

- **共享模式**使用目标机已有的 Codex 后台服务。采集器核验前台进程组、PID 和启动时间，再用终端标题中的会话 ID 唯一匹配已加载的对话。`/new`、`/resume` 和 `/fork` 会更新关联。退出界面或匹配有歧义时解除关联。
- **完成判断**会检查最近回合、后台终端、子 Agent 和目标（goal）。主对话已输出回答时，后台命令仍可能在执行。中断、暂停的目标和证据不完整的记录都不会触发完成提醒。
- **兼容模式**可手动输入 `codex --no-daemon`，并在 `/hooks` 中信任回调。共享模式的基本状态和阅读可独立工作，回调有助于捕获两次刷新之间的短任务。
- **标题变化**来自 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）。安装器把 `app-name` 和 `session-id` 放在 `[tui]` 下的 `terminal_title` 开头，保留其他标题项。共用该配置的终端也会显示会话标识。

</details>

<details>
<summary>配置位置与停用方式</summary>

采集器安装在 `~/.local/share/tmuxes/observer/`，状态元数据在 `~/.cache/tmuxes/observations/`。停用某个 Agent 时，只移除对应的 tmuxes 配置，然后重启该 Agent。

- **Codex** · 从 `$CODEX_HOME/hooks.json` 删除 tmuxes 回调。要停用共享模式关联，从同目录 `config.toml.tmuxes-*.bak` 恢复原来的 `terminal_title` 字段。原本没有该字段时可将其删除。
- **Claude Code** · 从 `$CLAUDE_CONFIG_DIR/settings.json`（默认 `~/.claude/settings.json`）移除 tmuxes 回调。
- **OpenCode** · 移除配置目录中 tmuxes 安装的全局插件。该目录遵循 `XDG_CONFIG_HOME`。
- **Hermes** · 运行 `hermes plugins disable tmuxes-native-observer`。插件位于 `$HERMES_HOME/plugins/tmuxes-native-observer/`，默认根目录是 `~/.hermes`。

`TMUXES_NO_AUTOHOOK` 只影响启动时的命令识别。已经安装的回调由各 Agent 的配置管理。

</details>

## 🎯 个人工作台

**个人工作台**集中显示当前关注的项目、需要处理的异常和决策，以及等待验收的结果。打开「全局总览」可按目标、状态筛选，或搜索项目、任务和会话。

1. **选出今天的重点。** 点击星标，最多关注 3 个项目。开启「专注模式」后，当前标签页静默收取其他项目的完成提醒，仍提示决策和异常。点「退出专注并查看」集中验收。
2. **回到终端。** 左栏「任务」按状态列出项目，点击即可打开会话。有多个成员时先展开选择。切到「会话」可查看完整会话树。终端上方的任务栏可折叠，支持查看进展和编辑一句话任务。按 Enter 或移开焦点保存，按 Esc 取消。
3. **验收结果。** 项目内所有已识别的 Agent 都结束本轮后，进行中的任务进入「等待验收」。选「继续跟进」只确认已读本轮，下一轮结束后会再次提醒。只有你点击「验收完成」或「标记完成」，任务才会完成。

搁置或完成任务会释放星标名额。之后可「恢复推进」或「重新打开」。这些操作只更新本地任务状态，Agent 继续照常运行。

<details>
<summary>哪些会话会出现？多个 Agent 怎样合并成一个项目？</summary>

- **何时出现**　tmuxes 检测到与窗格可靠关联的 Agent 开始工作后，便可填写任务，无需开启 AI 摘要。普通终端、尚未工作的 Agent 和状态未知的窗格留在「会话」。项目不再有已识别的成员时，已保存的任务和摘要可在「全局总览 → 历史项目」查看。
- **如何分组**　同一目标上，只合并左栏同一文件夹内已识别的 Agent 会话。未分组的会话按当前活动窗格的完整工作目录合并，显示目录原名。同名但不同路径或目标的项目保持独立。无法确定目录时单列已识别的会话。
- **如何总结**　每次将同一项目内已验证的 Codex 和 Claude Code 新进展合并为一次请求。模型围绕你写的任务，用一两句话提炼结论与关键阻碍，中文最多 72 字。修改任务说明会在下次生成简报时生效。任务文字始终由你控制。旧版单会话摘要仅在历史项目中显示。
- **只读监测**　覆盖本机 tmux、运行中的 WSL 和已连接的 SSH。收起左栏后仍会更新。离线时暂停，不发起 SSH 登录或重连。决策、异常和运行状态来自 Agent 事件，模型不能操作终端。
- **AI 摘要默认关闭。** 首次使用时，在需要总结的目标上通过「Agent 状态接入 → 安装 / 更新」更新采集器。没有可靠对话绑定的窗格仍可显示状态。

</details>

### 可选的 AI 简报

**触发时机**　只有检测到某个会话的 Agent **本轮结束**或**转入后台**，才会读取已授权的项目对话来生成简报。同一批触发合并为每个项目一次，有新内容才调用模型。持续运行或持续后台不会定时生成摘要，决策和异常只提醒。启动或重连时以当前状态为准，不补发旧提醒。

在「个人工作台 → 简报设置」中选择模型和目标。开启后，tmuxes 会向所选模型发送任务说明、上次进展和相关会话的消息片段，可能产生费用。敏感项目可用本机模型，或不启用该目标。

<details>
<summary>设置模型、代理和用量限制，了解费用与数据范围</summary>

1. 打开 **个人工作台 → 简报设置 → 模型服务**。选择 OpenAI、OpenRouter、DeepSeek、通义千问、Kimi、Gemini、Ollama、LM Studio 等预设，或选择「自定义」并填写 API 根地址和接口协议。按服务商要求保留 `/v1`，无需追加 `/models`、`/responses` 或 `/chat/completions`。
2. 如果需要代理，勾选 **使用本机代理**。默认地址为 `http://127.0.0.1:7897`，也可以直接填端口号 `7897`。代理必须运行在启动 tmuxes 的机器上，支持 HTTP 或 HTTPS 回环地址。获取模型、测试连接和自动摘要共用该设置。代理失败时远端请求不会改为直连。本机回环地址上的模型仍直连，SSH 和系统代理设置保持不变。
3. 输入 **API Key**，点击「获取模型」搜索并选择模型。也可手动填写模型 ID。远端服务要求 HTTPS 和密钥。运行在 tmuxes 主机上的本地服务可用回环地址并留空密钥。
4. 点击「测试连接」验证所选模型能否生成符合格式的示例简报。测试只发送虚构样例，可能产生一次调用费用，不会保存草稿或使用真实会话。模型列表不可用时仍可手动输入模型测试。
5. 勾选「自动生成 AI 摘要」及允许的目标，选择摘要语言、设置调用上限并保存。设置立即生效。也可先只保存模型，稍后开启摘要。

**密钥管理**　保存后输入框留空即可沿用当前密钥。可输入新值替换，或点击「移除密钥」再保存。切换 API 地址或协议时不会沿用旧密钥，请重新确认自动摘要。Windows 使用当前用户的 DPAPI，macOS 和 Linux 优先使用系统钥匙串。系统安全存储不可用时，页面会提示密钥仅在本次运行期间有效。tmuxes 不会将已保存的密钥发回浏览器。

**用量限制**　自动摘要默认每天最多 60 次、每月 1,000 次，按本地日历计算，失败请求也计入。手动测试不计入自动摘要上限，实际费用以服务商账单为准。

**思考强度与费用**　默认思考强度为 `medium`。可在「简报设置」调整，模型不支持时选「自动」省略该参数。已识别的服务和模型按内置单价计费，例如 [OpenAI 标准价](https://developers.openai.com/api/docs/pricing)。也可勾选「自定义单价」，按每百万 token 填写普通输入、缓存输入和输出的美元价格。只影响该模型后续的调用。

点击「累计费用」查看最近 200 次调用的用量及费用，累计金额从上次重置算起，包括手动连接测试。优先使用用户自定义价、已支持服务商返回的费用或根据用量估算。缺少单价或用量时显示未知，不计入金额。推理 token 已包含在输出中。旧版未记录用量的请求不补算。重置计费会清空本地消费统计和明细，保留任务、进展、调用上限和已用次数，不改变服务商账单。

**数据边界。** 启用后，即使网页关闭，服务端仍会向所选模型发送你的任务说明、上次项目进展与已授权会话的消息片段。每个来源最多选取近期 12 条消息，所有来源合计约 6,000 字符。常见密钥与代码块会被过滤，敏感项目请使用可信本地模型或关闭该目标。OpenAI 请求使用 `store: false`，服务商仍可能按其政策保留数据。

本机保存模型设置、受保护的密钥或其引用、任务说明、星标与任务状态、进展历史、调用费用、关联、置顶、去重和额度等元数据，最多 300 个项目、每项 20 版。展开项目可查看成员、历史和单次费用。可单独删除历史或在设置中清空全部摘要，保留任务说明和状态。关闭 AI 会停止生成新摘要，保留已存摘要。

</details>

## 📖 阅读与文件

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/fig1.png">
  <img src="https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/demo.gif" width="100%" alt="四个 Agent 并行工作。切到 Claude Code 确认报告内容，回到 Codex 阅读公式，再点击回答中的 PDF 并开启反色。">
</picture>

*19 秒演示，展示会话与阅读视图 · 从处理 Claude Code 的决策提醒到打开 Codex 生成的 PDF。演示和截图均使用虚构数据。* [查看静态图](https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/fig1.png)

**读回答。** 点击终端上方的「Agent 阅读」，从当前窗格的最新问答开始。向上滚动暂停跟随，用「加载更早消息」查看历史，点击「回到最新」恢复跟随。其他 Agent 或暂时无法关联的会话，也可以直接拖选输出，点击「渲染选中文本」。

**打开结果。** 在终端或回答中点击 `report.pdf`、`trace.png` 这样的路径即可预览。带空格的路径可用引号或反引号包裹。终端相对路径按点击时原会话的工作目录解析，Markdown 文件内的链接相对文档目录解析。文件访问范围限于来源会话当前工作目录及其子目录。

**切换任务。** 预览区可以放在底部、右侧或最大化。切换窗口、会话或目标后，已打开的文件仍在原标签里，保留页码、缩放和未保存编辑。刷新网页前请保存编辑。

| 类型 | 可用操作 |
| --- | --- |
| Markdown 和文本 | Markdown 默认预览，切到「源码」编辑，切回「预览」查看当前草稿。支持保存、撤销和重做。 |
| 图片 | PNG、JPEG、GIF、WebP 支持适应面板、原始大小、缩放和拖动，预览上限 32 MiB。 |
| PDF | 连续滚动、跳页、缩放、选择文字和反色阅读，预览上限 256 MiB。 |
| 下载 | 文件行和预览工具栏都可下载目标上的原始文件，包括超出预览上限的文件。要包含编辑内容，请先保存。 |

<details>
<summary>查看 PDF 反色效果</summary>

![报告在右侧反色显示，终端仍可交互，图片和 Markdown 标签保留在上方](https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/pdf-preview.png)

</details>

<details>
<summary>公式、自动刷新和数据范围</summary>

Markdown 和 Agent 阅读支持表格、代码块、`$...$`、`$$...$$`、`\(...\)`、`\[...\]`、矩阵、`aligned` 和公式编号。渲染失败时保留公式源码。外部图片在点击后加载，KaTeX、PDF.js、字体和 PDF worker 随包提供。

- 可见文件和阅读面板约每 3 秒检查一次更新。隐藏标签或页面暂停读取。文件在外部发生变化时，编辑器会保留未保存的草稿并提示冲突。
- 自动阅读只展示用户和 Agent 的消息，过滤工具日志、系统指令和推理过程。Codex 共享模式优先用分页接口，兼容模式和 Claude Code 使用回调关联的本地记录。
- 首次最多加载 50 条消息，浏览器保留最多 500 条或约 8 MiB 文本。更早的消息可继续翻页查看。超过 7 MiB 的单条记录可能被跳过，完整内容可在原终端查看。
- tmuxes 仅在内存中处理对话正文，不把原始对话写入状态文件、诊断日志或浏览器持久存储。启用 AI 简报时会发送所选目标的对话片段并在本机保存摘要。

</details>

保存时需要对所在目录有写权限。其他用户拥有的文件和多重硬链接文件请用目标上的编辑器修改。最近使用的预览会保留，较早的图片和 PDF 标签可能按需重新加载，未保存的文本草稿保留在内存中。

### 🔀 Git 面板

在左栏下方切换到 **Git**，查看当前仓库的并排差异、提交历史和上游新提交。点击文件看差异，点击提交看完整补丁。Git 面板按需刷新，认证沿用目标机器的配置。

- **Commit 会提交整个仓库的改动。** 确认后执行 `git add -A` 和 `git commit`。如需只提交部分文件，请使用终端。
- **Sync** 依次执行 `git fetch --prune`、`git pull --ff-only`，需要时执行 `git push`。也可单独执行这些操作或切换分支。

## 💻 终端操作

右上角的 `codex`、`claude`、`opencode` 和 `hermes` 按钮会把对应命令发到当前窗格并按回车。请在空闲的 shell 中使用。

| 想做什么 | 默认操作 |
| --- | --- |
| 选择和复制 | 左键拖选，松开后选区保留。按 `Ctrl+C`、`Ctrl+Shift+C` 或 macOS 的 `⌘C` 复制。无选区时 `Ctrl+C` 中断程序。 |
| 暂时固定输出 | 点击「选择文本」查看当前缓冲区快照。任务继续运行，按 `Esc` 返回交互。 |
| 操作 tmux 或 Vim | 按住 `Ctrl` 再单击或拖动，macOS 也可用 `⌘`。 |
| 使用右键 | 右键打开 tmuxes 菜单，`Shift+右键` 交给终端程序，`Alt+右键` 打开浏览器菜单。 |
| 查看更早输出 | 按 `Ctrl+b`，松开后按 `[` 进入 tmux 复制模式。用方向键或翻页键滚动，按 `q` 退出。 |
| 粘贴 | 使用工具栏或右键菜单。粘贴会保留原文中的换行，tmuxes 不额外发送回车。 |

在「设置」里可以调整侧栏、终端和查看器的字号、选中自动复制和右键行为。拖动分隔条可调整会话列表和文件区的高度。

**切换会话。** 在允许读取进程信息的 Linux 和 WSL 目标上，同一个浏览器视图可在同一目标复用一个 tmux 客户端。切换时由 tmux 重绘，不同浏览器视图可以独立操作。在 tmux 内部切换会话后，侧栏会在目标下次刷新时跟随。右键「重绘屏幕」可刷新当前客户端，无需发送按键。

新建会话时名称可留空，或使用最多 64 个英文字母、数字、`_` 和 `-`。已有的 tmux 会话名称可以包含中文、空格、括号和加号。不支持的名称会标上「!」，可在 tmux 中重命名后刷新。使用工具栏或右键粘贴时，若在剪贴板读取完成前切换会话，本次粘贴会取消。

对离开即销毁的会话和不支持复用的平台，保留独立附着。如果无法核实客户端，点击「重连」可单独打开当前会话。切到下一个支持复用的会话时会恢复复用。需要全程独立附着时，在启动前设置环境变量 `TMUXES_TERMINAL_MODE=session`。交互终端不会自动重试登录。

**切回终端时会发生什么？** 页面隐藏时，tmuxes 在本机维护终端画面，切回来时显示最新一屏。窗口仍可见但失去焦点时，输出照常显示。

如果后台断开了浏览器与本机的显示连接，原页面重新获得焦点时会尝试恢复一次。恢复凭据只保存在内存里，断开后最长有效 30 分钟。原终端和会话必须仍然匹配，SSH 管理连接也必须是原来那条。恢复不会登录 SSH、重新附着 tmux 或重放输入。若恢复失败，请点击「连接 / 重连」。

**闲置连接。** 正常刷新会话时，tmuxes 会检查是否可以释放无人查看满 30 分钟的 tmux 客户端。同一目标闲置超过 3 个时，较早闲置且已满 1 分钟的客户端可以提前释放。由独立终端接替的未验证视图也可以释放。只有确认 tmux 服务身份和脱离保护设置都安全才会回收，不额外发起 SSH 检查，不停止 Windows 原生 shell。

## 🌐 SSH 连接

tmuxes 从 `~/.ssh/config` 读取具体的 `Host` 别名，跳过通配符。先在系统终端配置好密钥和主机信任，再展开对应目标，点击「连接 / 重连」。也可以在启动时指定额外主机。

```bash
TMUXES_HOSTS="alice@build.example,bob@gpu.example:2222" npx --yes tmuxes@latest
```

```powershell
$env:TMUXES_HOSTS = "alice@build.example,bob@gpu.example:2222"
npx --yes tmuxes@latest
```

**每个 SSH 目的地共用一条管理连接。** 多个浏览器页面、状态刷新、阅读和文件操作都复用它。展开列表或反复刷新不会触发新的登录。交互终端独立附着，在系统支持时复用 OpenSSH 连接。

手动建立的管理连接遇到传输中断，服务端约 5 秒后尝试恢复一次。首次连接失败、认证或主机密钥错误、命令超时、替代连接失败或再次中断时，都需要手动重连。交互终端断开后也需要点击重连。

## ❓ 常见问题

<details>
<summary>为什么找不到「Agent 状态接入」或看不到回答？</summary>

在左栏切到「会话」，展开具体目标，在「+ 会话」下方找「Agent 状态接入」。Windows 原生终端请改选 WSL 或 SSH 目标。确认已在当前目标安装或更新接入，并选中了实际运行 Agent 的窗格。Codex 可检查标题是否含会话 ID，Claude Code 需要新 hook 事件提供记录路径。

</details>

<details>
<summary>为什么滚轮翻不到更早的输出？</summary>

全屏应用可能接管滚轮。「选择文本」只包含浏览器当前持有的缓冲。用 `Ctrl+b` 再按 `[` 查看 tmux 历史。若希望 tmux 处理滚轮，可执行 `tmux set -g mouse on`。复制模式使用 tmux 自己的缓冲，网页「复制」写入系统剪贴板。

</details>

<details>
<summary>中文变成下划线怎么办？</summary>

在目标机上运行 `locale charmap` 和 `locale -a`。若当前编码不是 UTF-8，在普通登录终端选择一个已安装的 UTF-8 locale，先用独立的 tmux 服务验证。下面假设可用的名称为 `C.UTF-8`。

```bash
LC_ALL=C.UTF-8 tmux -L tmuxes-utf8 -u new-session -s check
```

验证中文显示后，将可用的 locale 设为登录环境的 `LANG`，在新会话里确认。保留正在运行任务的原有会话。

</details>

<details>
<summary>终端卡顿或连接中断时，去哪里看日志？</summary>

启动终端会打印 PID 和日志路径。Windows 默认使用 `%LOCALAPPDATA%\tmuxes\logs\server-<PID>.log`，其他系统使用 `~/.local/state/tmuxes/logs/server-<PID>.log`，可通过 `TMUXES_LOG_DIR` 修改。可以按时间和临时编号对照页面隐藏与冻结、显示连接关闭码、画面恢复、心跳超时、终端退出和管理连接恢复记录。新增记录不含主机名、命令、终端正文或恢复凭据。报告问题时请附上目标类型和发生时间。

若创建会话后初始命令发送失败，已创建的会话仍会保留。重新打开它检查 shell 状态即可。

</details>

## 🔧 从源码运行

```bash
git clone https://github.com/f1974939505/tmuxes.git
cd tmuxes
```

进入仓库根目录后，Windows 用户可双击 `start.cmd`，macOS 用户可双击 `start.command`，Linux 可运行 `./start.sh`。也可以手动执行以下命令。

```bash
npm install
npm run dev
```

开发页面位于 [localhost:5173](http://localhost:5173)。若要在 [127.0.0.1:7420](http://127.0.0.1:7420) 运行构建后的应用，先停止开发服务，再执行以下命令。

```bash
npm test
npm run build
npm start
```

前端位于 `client/`，使用 React、TypeScript、Vite 和 xterm.js。`server/` 使用 Express 提供会话、文件、阅读和 Git 接口，通过 WebSocket 与 `node-pty` 传输终端输入输出。Windows 用 ConPTY 运行原生 shell，通过 `wsl.exe` 访问各发行版。

若 Linux 或 WSL 的 `node-gyp` 选错了 Python，可用 `PYTHON=/usr/bin/python3 npm install` 指定解释器。

## 📋 更新日志

### 1.0.1（2026-12-30）

- 修复在同一端口升级后，浏览器沿用旧首页导致工作台白屏的问题。
- 浏览器偶尔漏回心跳时保留连接。如果后台断开了本机显示连接，切回原页面时尝试恢复一次，显示最新画面，不重放输入。
- 共享终端、独立终端和 Windows 原生终端统一限制输出积压。复用匹配的独立终端，确认安全后回收闲置的 tmux 客户端。
- 日志分开记录页面冻结、显示连接关闭与恢复、交互式 SSH 退出和管理连接异常。管理连接更换后不再复用旧终端，返回页面不会触发 SSH 登录。

[查看 1.0.0 及更早版本](https://github.com/f1974939505/tmuxes/blob/main/CHANGELOG.md)

<div align="center">
<sub>用 React、TypeScript、node-pty &amp; xterm.js 打造 —— 外加大量 tmux。盯娃愉快。🤖</sub>
</div>

## 🧑‍🔬 关于作者

> 嗨，我是这个项目的作者 👋
>
> 中国科学技术大学（USTC）理论物理在读博士，白天的日常是和**多体场论可解释的费米超流理论**（这玩意是用来研究和解释高温超导的），还有一大坨**高性能数值计算**代码贴身肉搏 ⚛️。
>
> 这个小工具其实是被一堆 agent 终端搞到头大之后的「自救产物」—— 既然每天都要盯一群 CLI agent 干活，那干脆给它们造个顺手的指挥台 😎。
>
> 如果你也对这些感兴趣（物理也好、代码也好），或者想一起折腾这个开源项目，随时来找我玩 📮
>
> **📧 junruwu@mail.ustc.edu.cn**
