<div align="center">

# 🖥️ tmuxes

**简体中文** ｜ [English](https://github.com/f1974939505/tmuxes/blob/main/README.en.md)

### 一个浏览器标签页，掌控一整群 CLI coding agent。

**Claude Code · Codex · OpenCode · Hermes**

<p>
<a href="https://www.npmjs.com/package/tmuxes"><img alt="npm" src="https://img.shields.io/npm/v/tmuxes?style=flat-square&logo=npm&color=CB3837"></a>&nbsp;<img alt="tmux 3.x" src="https://img.shields.io/badge/tmux-3.x-1BB91F?style=flat-square&logo=tmux&logoColor=white">
<img alt="Linux, macOS, Windows 11" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows%2011-2b2b2b?style=flat-square">
<br>
<img alt="Node.js 22 / 24" src="https://img.shields.io/badge/Node.js-22%20%7C%2024-339933?style=flat-square&logo=nodedotjs&logoColor=white">&nbsp;<img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black">
<img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white">&nbsp;<img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white">&nbsp;<img alt="xterm.js 6" src="https://img.shields.io/badge/xterm.js-6-1f6feb?style=flat-square">
</p>

<sub>🌐&nbsp;本地 · SSH · WSL　🔔&nbsp;任务提醒　📖&nbsp;公式预览　🔀&nbsp;Git&nbsp;差异</sub>

</div>

```bash
npx --yes tmuxes@latest
```

需要 Node.js 22.x（22.12 起）或 24.x，以及 npm 10+。启动后自动打开 [127.0.0.1:7420](http://127.0.0.1:7420)。

<div align="center">

[快速开始](#-快速开始) · [接入&nbsp;Agent](#-接入-agent) · [阅读与文件](#-阅读与文件) · [Git](#-git-面板) · [终端操作](#-终端操作) · [SSH](#-ssh-连接) · [常见问题](#-常见问题) · [源码运行](#-从源码运行) · [更新日志](#-更新日志) · [关于作者](#-关于作者)

</div>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/fig1.png">
  <img src="https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/demo.gif" width="100%" alt="四个 Agent 并行工作。切到 Claude Code 确认报告内容，回到 Codex 阅读公式，再点击回答中的 PDF 并开启反色。">
</picture>

*19 秒演示 · 从处理 Claude Code 的决策提醒到打开 Codex 生成的 PDF。演示和截图均使用虚构数据。* [查看静态图](https://raw.githubusercontent.com/f1974939505/tmuxes/main/fig/fig1.png)

## 🚀 快速开始

1. **展开目标。** 左栏中的目标默认收起。点击本地机器、WSL 发行版或 SSH 主机。首次使用 SSH 时点击「连接 / 重连」。
2. **打开会话。** 选中已有会话，或点「+ 会话」创建一个。名称可留空。自定义名称最长 64 个字符，可用英文字母、数字、`_` 和 `-`。
3. **进入项目目录。** 在终端里用 `cd` 切到项目，输入平时的命令。右上角的 `codex`、`claude`、`opencode` 和 `hermes` 按钮会把对应命令发到当前窗格并回车，适合在空闲的 shell 中使用。
4. **开启提醒和自动阅读。** 展开目标内「+ 会话」下方的「Agent 状态接入」，选择 Agent，点「安装 / 更新」。只使用普通终端时可跳过这一步。

**关掉网页后，tmux 会话里的任务会继续运行。** 下次打开页面，选中原会话即可接着操作。想收到浏览器提醒，请保留一个打开的标签页。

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

**先看会话旁的提醒，再看圆点。** 例如，截图里的 `claude_review` 亮着绿点，旁边的「决策」说明它正在等你回答。红点表示任务仍在运行、后台工作或确认结束。绿点表示空闲或等候输入，灰点表示状态未知或尚未接入。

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

## 📖 阅读与文件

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
- 对话正文只在传输和显示时进入内存。tmuxes 的状态文件、诊断日志和浏览器持久存储都不保存对话正文。

</details>

保存时需要对所在目录有写权限。其他用户拥有的文件和多重硬链接文件请用目标上的编辑器修改。最近使用的预览会保留，较早的图片和 PDF 标签可能按需重新加载，未保存的文本草稿保留在内存中。

### 🔀 Git 面板

在左栏下方切换到 **Git**，查看当前仓库的并排差异、提交历史和上游新提交。点击文件看差异，点击提交看完整补丁。Git 面板按需刷新，认证沿用目标机器的配置。

- **Commit 会提交整个仓库的改动。** 确认后执行 `git add -A` 和 `git commit`。如需只提交部分文件，请使用终端。
- **Sync** 依次执行 `git fetch --prune`、`git pull --ff-only`，需要时执行 `git push`。也可单独执行这些操作或切换分支。

## 💻 终端操作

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

已有的 tmux 会话名称可以包含中文、空格、括号和加号。不支持的名称会标上「!」，可在 tmux 中重命名后刷新。使用工具栏或右键粘贴时，若在剪贴板读取完成前切换会话，本次粘贴会取消。

对离开即销毁的会话和不支持复用的平台，保留独立附着。如果无法核实客户端，点击「重连」可单独打开当前会话。切到下一个支持复用的会话时会恢复复用。需要全程独立附着时，在启动前设置环境变量 `TMUXES_TERMINAL_MODE=session`。交互终端不会自动重试登录。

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

展开具体目标，在会话列表底部找「+ 会话」下方的折叠栏。Windows 原生终端请改选 WSL 或 SSH 目标。确认已在当前目标安装或更新接入，并选中了实际运行 Agent 的窗格。Codex 可检查标题是否含会话 ID，Claude Code 需要新 hook 事件提供记录路径。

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

启动终端会打印 PID 和日志路径。Windows 默认使用 `%LOCALAPPDATA%\tmuxes\logs\server-<PID>.log`，其他系统使用 `~/.local/state/tmuxes/logs/server-<PID>.log`，可通过 `TMUXES_LOG_DIR` 修改。日志记录连接、超时和退出信息。报告问题时请附上目标类型和发生时间。

若创建会话后初始命令发送失败，已创建的会话仍会保留。重新打开它检查 shell 状态即可。

</details>

## 🔧 从源码运行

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

### 0.2.0（2026-12-13）

- 支持的 Linux 和 WSL 目标可复用当前终端切换会话，确认目标后才接受输入。改进重绘、画面恢复和长文本粘贴。
- 修复延迟粘贴发往其他会话、特殊名称导致切换卡住，以及单次独立附着影响后续会话的问题。
- 保存文件时先写临时文件并核对版本。Git 分开显示暂存和未暂存修改，执行操作前核对仓库和分支。
- 长 PDF 只渲染附近页面。Agent 阅读支持带长段父会话记录的 Claude Code 分叉。请在目标上更新一次接入以使用新版采集器。

[查看 0.1.32 及更早版本](https://github.com/f1974939505/tmuxes/blob/main/CHANGELOG.md)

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
