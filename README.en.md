<div align="center">

# 🖥️ tmuxes

[简体中文](./README.md) ｜ **English**

### Six agents. Which one needs you?

One browser tab for your **tmux sessions** across local, WSL and SSH hosts.<br>
See progress, answer questions and review results. Jump straight to the terminal.

**Claude Code · Codex · OpenCode · Hermes**

<p>
<a href="https://www.npmjs.com/package/tmuxes"><img alt="npm" src="https://img.shields.io/npm/v/tmuxes?style=flat-square&logo=npm&color=CB3837"></a>&nbsp;<img alt="tmux 3.x" src="https://img.shields.io/badge/tmux-3.x-1BB91F?style=flat-square&logo=tmux&logoColor=white">
<img alt="Linux, macOS, Windows 11" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows%2011-2b2b2b?style=flat-square">
<br>
<img alt="Node.js 22 / 24" src="https://img.shields.io/badge/Node.js-22%20%7C%2024-339933?style=flat-square&logo=nodedotjs&logoColor=white">&nbsp;<img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black">
<img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white">&nbsp;<img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white">&nbsp;<img alt="xterm.js 6" src="https://img.shields.io/badge/xterm.js-6-1f6feb?style=flat-square">
</p>

[Quick start](#-quick-start) · [Agent setup](#-agent-setup) · [Workbench](#-workbench) · [Reading&nbsp;&amp;&nbsp;files](#-reading-and-files) · [FAQ](#-faq) · [SSH](#-ssh-connections)

</div>

```bash
npx --yes tmuxes@latest
```

**Terminals, task tracking and alerts need no extra model API.** AI summaries are opt-in.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./fig/workbench.en.png">
  <img src="./fig/workbench.en.gif" width="100%" alt="Five projects in the Workbench. Open the decision on atlas-api, choose to keep the old route in Claude Code, then return to the Workbench and enter focus mode.">
</picture>

*16-second Workbench tour · Answer Claude Code, then switch on focus mode. All demo data is fictional.* [View a still image](./fig/workbench.en.png)

### One task across several terminals

Codex is fixing duplicate charges. Claude Code is writing regression tests in a second session. A benchmark is running on a remote machine.

- **Follow the project.** Group the two sessions in one folder and write “Prevent duplicate charges.” Both sessions can feed one progress summary. Your goal stays above the terminal as you switch.
- **Choose what interrupts you.** Star up to three projects. Focus mode holds completion alerts from the rest while decisions and errors still come through.
- **Review the result.** Open a linked PDF or image, or check the Git diff. When the agents finish their turns, you decide whether to accept the work, keep it open or set it aside.

If tmuxes saves you a few window switches, [give it a ⭐ on GitHub](https://github.com/f1974939505/tmuxes). Have a workflow that still takes too many clicks? [Tell me about it](https://github.com/f1974939505/tmuxes/issues).

## 🚀 Quick start

Use Node.js 22.x (22.12 or later) or 24.x and npm 10+ locally. Install tmux where your sessions run. Bring the agent CLI you already use and sign in as usual.

The command above opens [127.0.0.1:7420](http://127.0.0.1:7420). To switch languages, choose **设置 → 语言 → English** in the lower left. If the Workbench is empty, click **Show sessions**.

1. **Pick a target.** Under **Sessions**, expand your machine, a WSL distribution or an SSH host. Click **Connect / Reconnect** for SSH. On Windows, choose WSL or SSH for the full experience.
2. **Connect an agent.** Below **+ session**, expand **Agent status integration**, choose an agent and click **Install / update** once. Complete any [trust or plugin steps](#-agent-setup). Skip this step for a plain terminal.
3. **Start work.** Open an existing session or click **+ session**. Use `cd` to enter your project, run your installed CLI and give it a task. The top-right shortcuts also work at an idle shell prompt.
4. **Return to the Workbench.** Once tmuxes detects agent activity, star the project and write down the goal in one line. Only detected projects appear here. The full terminal list stays under **Sessions**.

**Your tmux jobs keep running when you close the browser.** Reopen the page and select the same session to pick up where you left off. Keep a tab open for browser alerts.

> **Upgrading an existing Codex setup?** After updating tmuxes, run **Install / update** once on each target where you use Codex. Start your next session with `codex`. To link a session already in progress, enter `/title app-name session-id run-state` in Codex.

### What goes where

| Where you work | What to install |
| --- | --- |
| Linux, including a tmuxes server inside WSL | Install Node.js and tmux there. Linux also needs Python 3 and a C/C++ toolchain to build `node-pty`. |
| macOS | Install tmux with `brew install tmux`. The process launching tmuxes needs tmux on its `PATH`. |
| Windows with WSL | Run the `npx` command on Windows and install tmux inside each distribution. The sidebar discovers distributions automatically. |
| SSH host | Install the OpenSSH client locally and tmux on the remote host. Only the computer running tmuxes needs Node.js. |
| Native Windows shell | Under **Windows (local)**, start PowerShell, cmd or Git Bash if available. Sessions end when the tmuxes server exits. Files, Git and agent integration require a tmux target. |

<details>
<summary>Linux dependencies, global installation and startup flags</summary>

To run tmuxes on Debian or Ubuntu, install the following dependencies. If tmuxes runs on Windows and connects to Ubuntu through WSL, install just `tmux` inside Ubuntu and check `python3` when setting up agents.

```bash
sudo apt-get install -y tmux build-essential python3
```

For a reusable `tmuxes` command, install the package globally.

```bash
npm install -g tmuxes
tmuxes
```

Choose a port with `--port`, suppress automatic browser launch with `--no-open` or list options with `--help`.

```bash
npx --yes tmuxes@latest --port 8080 --no-open
```

</details>

> **Use tmuxes on a trusted workstation.** The server listens only on `127.0.0.1` and has no login prompt. Anyone who can reach it can operate a real shell. Keep it off reverse proxies, tunnels and forwarded ports. [Security policy](https://github.com/f1974939505/tmuxes/blob/main/SECURITY.md)

## 🔔 Agent setup

Install tmux, Python 3.9+ (`python3`) and the agent CLI **on the target where the agent runs**. The installer reads the interactive shell's `PATH` and configuration directories, merges settings and backs up existing files before editing them.

| Agent | After installation | Status and alerts | Automatic reading |
| --- | --- | :---: | :---: |
| Codex | Run `codex` in tmux on Linux (including SSH hosts) or WSL. Review and trust the tmuxes callbacks in `/hooks`. | Yes | Yes |
| Claude Code | Restart `claude`. The next hook event identifies the session. | Yes | Yes |
| OpenCode | Restart `opencode`. The plugin supports v1. | Yes | — |
| Hermes | Run `hermes plugins enable tmuxes-native-observer` and restart. Set up each named profile separately. | Yes | — |

<details>
<summary>See the installation controls, linked panes and a rendered answer</summary>

![The expanded Agent status integration panel lists four linked panes beside an answer with file links and equations](./fig/agent-reading.en.png)

</details>

### Reading the status indicators

**In Sessions, read the badge alongside the dot.** In the screenshot, `claude_review` has a green dot and a **decision** badge because it needs an answer. Red means running, working in the background or verifying completion. Green means idle or waiting for input. Gray means unknown or unlinked.

| Status | What it means |
| --- | --- |
| Running / Background work | The main task, a background command, a monitor, a subagent or a scheduled task is still active. |
| Needs input | The agent explicitly requested a response. A request that persists through the next refresh triggers an alert. |
| Verifying completion / Done | tmuxes checks the current turn and associated work. Codex needs two confirming refreshes. Resuming an old conversation does not announce the previous answer as a new completion. |
| Error | The main task failed. An individual tool can fail and retry while the task continues. |
| Unknown | The pane binding or task evidence is incomplete. A pending Codex approval alone cannot distinguish human review from automatic review. |

**Keep targets expanded to watch them.** Expanded targets refresh about every five seconds. The selected SSH target also refreshes while collapsed. Each session row reflects its active pane.

A session you're watching in the foreground updates quietly. Other sessions can raise a sidebar alert and play a sound. The tab title flashes when the page is in the background. Adjust these under **Settings → Notifications**.

Click an arrow at the top or bottom of a long session list to jump to the nearest unread alert. Collapsed folders show alert counts. Drag sessions into folders to organize them by target.

<details>
<summary>How Codex matches panes, verifies completion and supports embedded mode</summary>

- **Shared mode** queries the existing Codex app server on the target. tmuxes checks the foreground process group, PID and start time, then matches the thread ID in the terminal title to exactly one loaded conversation. The binding follows `/new`, `/resume` and `/fork`. It clears when the UI exits or the match becomes ambiguous.
- **Completion checks** cover the latest turn, background terminals, subagents and goals. A shell command may still be running after the main agent replies. An interruption, a paused goal or incomplete evidence prevents a completion alert.
- **Embedded mode** is available by typing `codex --no-daemon`. Trust the callbacks in `/hooks` for this mode. Basic status and reading in shared mode work without trusted hooks, though hooks help catch short turns between refreshes.
- **Terminal titles** come from `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`). Setup puts `app-name` and `session-id` first in `terminal_title` under `[tui]` and preserves the other fields. Other terminals sharing this config will also display the thread identifier.

</details>

<details>
<summary>Configuration paths and how to disable an integration</summary>

The observer lives in `~/.local/share/tmuxes/observer/` and keeps status metadata in `~/.cache/tmuxes/observations/`. Remove only the relevant tmuxes entries and restart that agent.

- **Codex** · Remove the tmuxes callbacks from `$CODEX_HOME/hooks.json`. To stop shared-mode tracking, restore the previous `terminal_title` field from the neighboring `config.toml.tmuxes-*.bak` file. Remove the field if setup added it.
- **Claude Code** · Remove the tmuxes callbacks from `$CLAUDE_CONFIG_DIR/settings.json` (default `~/.claude/settings.json`).
- **OpenCode** · Remove the global tmuxes plugin from the configuration directory. The installer respects `XDG_CONFIG_HOME`.
- **Hermes** · Run `hermes plugins disable tmuxes-native-observer`. The plugin lives in `$HERMES_HOME/plugins/tmuxes-native-observer/` with `~/.hermes` as the default home.

`TMUXES_NO_AUTOHOOK` affects command detection at launch. Each agent's own configuration controls installed callbacks.

</details>

## 🎯 Workbench

The **Workbench** brings together starred projects, errors and decisions that need your attention, and results ready for review. Open **All projects** to filter by target or status, or search projects, tasks and sessions.

1. **Pick today's priorities.** Star up to three projects. **Focus mode** quietly collects other projects' completion alerts in this tab. Decisions and errors still come through. Choose **End focus and review** to catch up.
2. **Return to a terminal.** The **Tasks** sidebar groups projects by status. Click a project to open its session or choose among several sessions. Switch to **Sessions** for the full tree. Use the collapsible task bar above the terminal to check progress or edit your one-line task. Press Enter or leave the field to save, or Esc to cancel.
3. **Review the result.** Once all detected agents in a project finish their turns, an active task becomes **Ready for review**. Choose **Keep open** to acknowledge this round and get another alert next time. Only **Accept** or **Mark complete** closes the task.

Setting a task aside or completing it frees a star. You can **Resume task** or **Reopen** it later. These actions update local task status only. Agents keep running.

<details>
<summary>Which sessions appear, and how do multiple agents share a project?</summary>

- **When a project appears.** Once tmuxes detects work from an agent bound to a pane, you can write a task even with AI summaries off. Plain terminals, agents awaiting their first task and panes with unknown status stay in **Sessions**. When a project has no detected agents left, find its saved notes and summaries under **All projects → Archived**.
- **Grouping.** On each target, only detected agent sessions in the same immediate sidebar folder share a project. Ungrouped sessions use the full working directory of their active pane and show the original directory name. Equal names on separate paths or targets stay independent. Detected sessions without a reliable directory remain separate.
- **Summaries.** One request combines verified Codex and Claude Code updates from the project. The model summarizes results and the main blocker in one or two sentences, up to 160 English characters. Task edits apply to the next summary. Only you can edit the task line. Earlier session summaries appear in the archive.
- **Read-only monitoring** covers local tmux, running WSL distributions and connected SSH targets. Collapsing the sidebar keeps the overview active. Offline targets pause. The briefing never starts or reconnects SSH. Agent events determine status. The model cannot operate terminals.
- **AI summaries are off by default.** Use **Agent status integration → Install / update** on each target to update the collector when first setting up the feature. Panes without verified transcripts can still show status.

</details>

### Optional AI summaries

**When summaries run.** Only a confirmed end of an agent turn or a transition to background work triggers a read of the project's authorized conversations. Simultaneous events share one request per project, and the model runs only when there is new content. Ongoing work has no periodic summaries. Decisions and errors only raise alerts. Startup and reconnection establish a baseline without replaying old alerts.

Choose a model and targets in **Workbench → Briefing settings**. Once enabled, tmuxes sends your task note, previous progress and conversation excerpts to that model. Charges may apply. For sensitive projects, use a local model or leave the target disabled.

<details>
<summary>Set up a provider, proxy and usage limits, and review costs and privacy</summary>

1. Go to **Workbench → Briefing settings → Model provider**. Choose a preset such as OpenAI, OpenRouter, DeepSeek, Qwen, Kimi, Gemini, Ollama or LM Studio. For a custom service, select its protocol and enter its API base URL. Include `/v1` where required and omit `/models`, `/responses` and `/chat/completions`.
2. Optionally enable **Use local proxy**. The default is `http://127.0.0.1:7897`. You can also enter just `7897`. Use an HTTP or HTTPS proxy on the loopback interface of the machine running tmuxes. Model discovery, connection tests and automatic summaries use the same proxy. Remote requests stop if the proxy fails. Loopback model servers still connect directly. SSH and system proxy settings are unaffected.
3. Enter the **API key**, then click **Fetch models** to search and select a model. You can also enter a model ID manually. Remote services require HTTPS and a key. A server on the tmuxes host may use a loopback address and no key.
4. Click **Test connection** to check that the model can produce a valid briefing. This sends one synthetic example, may incur a charge and leaves your draft unsaved. You can test a manually entered ID even if the provider has no model list.
5. Enable automatic summaries, choose the targets, language and call limits, and save. Changes take effect immediately. You can also save the provider first and turn on summaries later.

**Key management.** Leave the field empty to keep the saved key, enter a new one to replace it, or select **Remove key** and save. Changing the API URL or protocol clears the key from the draft and turns off automatic summaries until you opt back in. Windows protects keys with the current user's DPAPI. macOS and Linux use the system keyring when available. If secure storage is unavailable, the UI warns that the key lasts only until tmuxes exits. Saved keys never return to the browser.

**Usage limits.** Automatic summaries default to 60 calls per local calendar day and 1,000 per month, including failed requests. Manual tests are separate. Check your provider for actual charges.

**Reasoning and costs.** Reasoning effort defaults to `medium`. Select **Auto** in **Briefing settings** to omit the parameter for unsupported models. Supported services and models have built-in prices, including [OpenAI standard rates](https://developers.openai.com/api/docs/pricing). To override the price for subsequent calls to the selected model, enable **Custom rates** and enter USD per million input, cached input and output tokens.

Click **Running cost** for the latest 200 calls and the total since the last reset, including manual tests. Custom prices take precedence, followed by supported provider-reported costs and usage-based estimates. Unpriced calls are marked unknown and excluded from the total. Output already includes reasoning tokens. Earlier requests without usage records cannot be priced retroactively. **Reset billing** clears local cost records only. Tasks, progress, call limits, used quota and provider billing stay intact.

**Privacy.** Once enabled, the server sends the task you wrote, the previous project update and excerpts from authorized sessions to your chosen model, even with the browser closed. Up to 12 recent messages per source share roughly 6,000 characters across the project. Common credentials and code blocks are filtered. Use a trusted local model or exclude sensitive projects. OpenAI requests use `store: false`. Provider retention policies still apply.

Local storage holds model preferences, a protected key or reference, task notes, stars and task status, progress history, call costs, pins, deduplication and quota metadata for up to 300 projects and 20 revisions per task. Expand a project to see member sessions, history and individual charges. Deleting one project's history or clearing all summaries in settings preserves task notes and status. Disabling AI pauses new summaries and keeps existing ones.

</details>

## 📖 Reading and files

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./fig/fig1.en.png">
  <img src="./fig/demo.en.gif" width="100%" alt="Four agents run in parallel. Answer a question in Claude Code, switch back to Codex to read the equations, then open the linked PDF and invert its colors.">
</picture>

*19-second demo of sessions and reading · Answer a question in Claude Code, then open the PDF generated by Codex. All examples and screenshots use fictional data.* [View a still image](./fig/fig1.en.png)

**Read an answer.** Click **Agent reading** above the terminal to see the latest conversation in the active pane. Scroll up to pause following, choose **Load earlier messages** to go back further, or click **Back to latest** to resume. For other agents or an unlinked session, select terminal output and click **Render selection**.

**Open a result.** Click paths such as `report.pdf` or `trace.png` in the terminal or an answer. Wrap paths containing spaces in quotes or backticks. Relative terminal paths resolve against the originating session's working directory at click time. Links inside Markdown files resolve relative to the document. File access stays within the originating session's current working directory and its subdirectories.

**Switch tasks.** Dock the viewer at the bottom or right, or maximize it. File tabs retain their page, zoom and unsaved edits as you switch windows, sessions or targets. Save edits before reloading the browser.

| File type | Controls |
| --- | --- |
| Markdown and text | Markdown opens in preview. Choose **Source** to edit, then **Preview** to render your current draft. Text editing supports save, undo and redo. |
| Images | Fit, view at original size, zoom and pan PNG, JPEG, GIF and WebP images up to 32 MiB. |
| PDF | Scroll continuously, jump to a page, zoom, select text or invert colors. Preview limit is 256 MiB. |
| Downloads | Download the original from the file row or viewer toolbar, including files above preview limits. Save edits first to include them. |

<details>
<summary>See a PDF with inverted colors</summary>

![A report with inverted colors beside the live terminal, with the plot and Markdown still open in their own tabs](./fig/pdf-preview.en.png)

</details>

<details>
<summary>Math, automatic refresh and data handling</summary>

Markdown and Agent reading support tables, code blocks, `$...$`, `$$...$$`, `\(...\)`, `\[...\]`, matrices, `aligned` and equation numbering. Invalid formulas retain their source. External images load on click. The package bundles KaTeX, PDF.js, fonts and the PDF worker.

- A visible file or reading panel checks for changes about every three seconds. Hidden tabs and pages pause. If the file changes elsewhere, the editor keeps your unsaved draft and flags the conflict.
- Automatic reading shows user and agent messages, filtering out tool logs, system instructions and reasoning. Shared Codex uses its paginated API first. Embedded Codex and Claude Code use local records identified by hooks.
- The reader starts with up to 50 messages and keeps a moving window of up to 500 messages or about 8 MiB of text. Page back to reach earlier messages. Individual records over 7 MiB may be skipped. Check the original terminal for the full output.
- tmuxes processes messages in memory and excludes raw conversations from status files, diagnostic logs and persistent browser storage. Opting into AI briefings sends excerpts from the selected targets to the configured model and saves summaries locally.

</details>

Saving needs write access to the containing directory. Use the target's editor for files owned by others or with multiple hard links. Recently opened previews stay warm. Older image and PDF tabs can reload on demand, and drafts stay in memory.

### 🔀 Git panel

Choose **Git** in the lower sidebar to see working tree changes, commit history and incoming commits. Click a file for a side-by-side diff or a commit for the full patch. The panel refreshes on demand and uses the target's existing Git credentials.

- **Commit stages all changes in the repository.** After confirmation, it runs `git add -A` and `git commit`. Use the terminal to commit a subset.
- **Sync** runs `git fetch --prune`, `git pull --ff-only` and, when needed, `git push`. You can also run these actions separately or switch branches.

## 💻 Terminal controls

The top-right `codex`, `claude`, `opencode` and `hermes` buttons type the command into the current pane and press Enter. Use them at an idle shell prompt.

| Task | Default controls |
| --- | --- |
| Select and copy | Drag with the left button. The selection stays after release. Copy with `Ctrl+C`, `Ctrl+Shift+C` or `⌘C` on macOS. With no selection, `Ctrl+C` interrupts the program. |
| Freeze the view | **Select text** opens a snapshot of the current buffer while the task keeps running. Press `Esc` to return to the live terminal. |
| Send a click or drag to tmux or Vim | Hold `Ctrl` while clicking or dragging. On macOS, `⌘` also works. |
| Use a context menu | Right-click for the tmuxes menu, `Shift+right-click` for the terminal application or `Alt+right-click` for the browser menu. |
| Scroll further back | Press `Ctrl+b`, release, then press `[` for tmux copy mode. Use the arrow or page keys to scroll and `q` to exit. |
| Paste | Use the toolbar or context menu. Existing line breaks are preserved. tmuxes sends no extra Enter. |

In **Settings**, adjust the font sizes for the sidebar, terminal and viewer, or change automatic copying and right-click behavior. Drag the divider to resize the session list and file area.

**Switching sessions.** On Linux and WSL with readable process metadata, one browser view reuses one tmux client per target. tmux draws the new session. Separate browser views can operate independently. If you switch inside tmux, the sidebar follows at the next target refresh. Use **Redraw screen** to refresh the current client without sending a keystroke.

When you create a session, leave the name blank or use up to 64 ASCII letters, digits, underscores and hyphens. Existing tmux session names can include Chinese characters, spaces, parentheses and plus signs. A **!** marks unsupported names. Rename those sessions in tmux and refresh the list. Switching sessions cancels a toolbar or context-menu paste if clipboard access is still pending.

Sessions that would be destroyed on detach and unsupported platforms use separate attachments. If the client cannot be verified, use **Reconnect** to open a dedicated terminal for the current session. The next eligible session resumes client reuse. To use dedicated attachments throughout, set `TMUXES_TERMINAL_MODE=session` before starting tmuxes. There is no automatic terminal login retry.

**What happens when I return to a terminal?** While a tab is hidden, tmuxes keeps the screen current locally and shows the latest output when you return. A visible window continues to update even when it loses focus.

If the browser loses its local display connection in the background, the original tab tries once to recover it when it regains focus. The single-use ticket stays in memory and expires within 30 minutes of disconnection. Recovery requires the same terminal, session and, for SSH, management connection. It never logs in to SSH, reattaches tmux or replays input. If recovery fails, click **Connect / Reconnect**.

**Idle attachments.** During regular session refreshes, tmuxes can release tmux clients with no viewers for 30 minutes, or older clients idle for at least a minute when more than three are parked on one target. It can also release an unverified view replaced by a dedicated client. Cleanup requires a matching tmux server and safe detach settings. It never runs a separate SSH check or stops a Windows shell.

## 🌐 SSH connections

tmuxes reads named `Host` entries from `~/.ssh/config` and skips wildcard patterns. Set up keys and host trust in your usual terminal. Expand the target and click **Connect / Reconnect**. You can also specify additional hosts at startup.

```bash
TMUXES_HOSTS="alice@build.example,bob@gpu.example:2222" npx --yes tmuxes@latest
```

```powershell
$env:TMUXES_HOSTS = "alice@build.example,bob@gpu.example:2222"
npx --yes tmuxes@latest
```

**Each SSH destination shares one management connection** across browser tabs, status refreshes, reading and file operations. Expanding or refreshing the list cannot initiate a login. Interactive terminals attach separately and reuse OpenSSH connections where supported.

If a manually established management connection drops because of a transport failure, the server tries to recover once after about five seconds. Reconnect manually after an initial connection failure, authentication or host-key error, command timeout, failed recovery or another drop on the replacement connection. A disconnected interactive terminal also requires a click to reconnect.

## ❓ FAQ

<details>
<summary>Where is Agent status integration, and why is the reader empty?</summary>

Choose **Sessions** in the sidebar, expand the target and look below **+ session** for **Agent status integration**. For native Windows shells, switch to a WSL or SSH target. Check that you updated the integration on this target and selected the pane running the agent. Codex needs the thread ID in the title. Claude Code needs a new hook event to identify its transcript.

</details>

<details>
<summary>Why can't I scroll further back?</summary>

Full-screen applications can capture the mouse wheel. **Select text** only includes the current browser buffer. Press `Ctrl+b` followed by `[` for tmux history. To let tmux handle the wheel, run `tmux set -g mouse on`. Copy mode uses tmux's own buffer. The browser's **Copy** action writes to the system clipboard.

</details>

<details>
<summary>Why do non-ASCII characters appear as underscores?</summary>

On the target, run `locale charmap` and `locale -a`. If the current encoding isn't UTF-8, choose an installed UTF-8 locale and test it in a separate tmux server from a normal login shell. This example assumes `C.UTF-8` is available.

```bash
LC_ALL=C.UTF-8 tmux -L tmuxes-utf8 -u new-session -s check
```

After verifying the display, set `LANG` in your login environment to that locale and check a fresh session. Leave existing jobs running in their original sessions.

</details>

<details>
<summary>Where are the logs for a frozen or disconnected terminal?</summary>

Startup prints the PID and log path. Windows uses `%LOCALAPPDATA%\tmuxes\logs\server-<PID>.log`. Other systems use `~/.local/state/tmuxes/logs/server-<PID>.log`. Set `TMUXES_LOG_DIR` to override the directory. Use timestamps and temporary IDs to trace tab visibility and freezing, display close codes and recovery, missed heartbeats, terminal exits and management recovery attempts. These entries exclude hostnames, commands, terminal text and recovery tickets. Include the target type and time of the incident when reporting a problem.

If sending the initial command fails after session creation, the session stays available. Reopen it to check the shell.

</details>

## 🔧 Run from source

```bash
git clone https://github.com/f1974939505/tmuxes.git
cd tmuxes
```

From the repository root, double-click `start.cmd` on Windows or `start.command` on macOS, or run `./start.sh` on Linux. To start a development server manually, run the following commands.

```bash
npm install
npm run dev
```

Open [localhost:5173](http://localhost:5173) for development. To serve the built client at [127.0.0.1:7420](http://127.0.0.1:7420), stop the development server first, then run the following commands.

```bash
npm test
npm run build
npm start
```

The React client in `client/` uses TypeScript, Vite and xterm.js. The Express server in `server/` exposes session, file, reading and Git APIs. WebSocket and `node-pty` carry terminal input and output. Windows uses ConPTY for native shells and `wsl.exe` for WSL distributions.

If `node-gyp` picks up the wrong Python on Linux or WSL, use `PYTHON=/usr/bin/python3 npm install`.

## 📋 Changelog

### 1.0.1 (2026-12-30)

- Fix a blank Workbench after upgrading on the same port when the browser kept an old copy of the start page.
- Tolerate missed browser heartbeats. If the local display disconnects in the background, try once to restore the latest screen on return without replaying input.
- Apply the same output limits to shared views, dedicated terminals and Windows native shells. Reuse matching attachments and retire idle tmux clients only when safe.
- Log page freezes, display disconnects and recovery separately from interactive SSH exits and management failures. Replacing a management connection invalidates the old terminals for reuse. Returning to the page never starts an SSH login.

[View 1.0.0 and earlier releases](https://github.com/f1974939505/tmuxes/blob/main/CHANGELOG.en.md)

<div align="center">
<sub>Built with React, TypeScript, node-pty &amp; xterm.js — plus a lot of tmux. Happy babysitting. 🤖</sub>
</div>

## 🧑‍🔬 About the author

> Hey, I'm the human behind this thing 👋
>
> A theoretical-physics PhD student at **USTC** (University of Science and Technology of China), spending my days wrestling with an **interpretable many-body-field-theory of Fermi superfluidity** (the stuff we use to study and explain high-Tc superconductivity), plus a small mountain of **high-performance numerical code** ⚛️.
>
> This tool started life as a self-rescue mission — if I'm going to babysit a swarm of CLI agents all day, they might as well have a proper command deck 😎.
>
> If any of that sounds fun (physics or code — either works), or you'd like to hack on this project together, come say hi 📮
>
> **📧 junruwu@mail.ustc.edu.cn**
