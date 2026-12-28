# TodeX Desktop

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/renderer/assets/brand/t-icon-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="src/renderer/assets/brand/t-icon-light.png" />
    <img src="src/renderer/assets/brand/t-icon-dark.png" alt="TodeX" width="120" height="120" />
  </picture>
</p>

<p align="center">
  <strong>One desktop workspace for every coding agent you run: Codex, Claude Code, Pi, Grok Build, OpenCode and more, on this computer or on any backend you pair with.</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

![TodeX Desktop home](docs/screenshots/home-en.png)

TodeX Desktop is the desktop client of TodeX. It connects to one or more TodeX backends (`todex-agentd`), which run the agent CLIs on their machine, and gives you one place to start conversations, follow agents live, approve their actions, review their changes and manage the machines they work on. It runs on macOS, Windows and Linux, in light and dark themes, in English, 简体中文, 日本語 and 한국어.

## Contents

- [Home at a glance](#home-at-a-glance)
- [Conversations](#conversations)
- [Models, reasoning and work modes](#models-reasoning-and-work-modes)
- [Plans and the task board](#plans-and-the-task-board)
- [Private conversations and scheduled send](#private-conversations-and-scheduled-send)
- [Workbench, terminal and SSH](#workbench-terminal-and-ssh)
- [Agent desktop tools: browser and Computer Use](#agent-desktop-tools-browser-and-computer-use)
- [Backends, groups and config sync](#backends-groups-and-config-sync)
- [Agent CLI management](#agent-cli-management)
- [Agent Calling](#agent-calling)
- [Usage profile](#usage-profile)
- [Local backend and TodeX containers](#local-backend-and-todex-containers)
- [Web access](#web-access)
- [Security and privacy](#security-and-privacy)
- [Install and get started](#install-and-get-started)
- [Development](#development)

## Home at a glance

The home page shows what needs you right now: conversations that are running, conversations waiting for your reply or approval, today's conversations and token usage, and each agent's plan limits (for example Claude Code's 5-hour and 7-day windows) with their reset times. **Customize layout** adds, removes and rearranges the cards.

| Light | Dark |
| :---: | :---: |
| ![Home, light](docs/screenshots/home-en.png) | ![Home, dark](docs/screenshots/home-dark-en.png) |

## Conversations

The sidebar groups workspaces into folders and lists their conversations with live status (running, waiting, planning, done). Open one to follow the agent as it works:

- Streaming answers with Markdown, highlighted code and math. Each run's steps fold into one line ("Edited 1 file · Ran 1 command") that expands to the commands, file diffs and tool calls.
- Approval cards for commands, file edits and tool calls, answered once or for the whole conversation.
- The header shows the agent, Git branch, worktree and the size of the change.
- Rename, pin, fork (also from any reply), archive and delete conversations.
- The composer takes images and files by paste or drag and drop, and has three quick menus: `@` references a file, folder, another conversation, a skill, an MCP server, an SSH host or an app for Computer Use; `/` runs the agent's slash commands; `#` suggests skills and MCP servers. A pick becomes an inline chip (Backspace removes it whole, Cmd+Z brings it back); the prompt still carries the same `@path`, `/command` and `#server` text.
- Voice input: the microphone button turns speech into text in your draft, using OpenAI, Gemini or DeepSeek transcription. Pick the service and enter its API key in Settings → Voice input; the key stays on the backend.
- Messages you send while the agent is busy wait in a queue. Conversations keep running when you close the window, because the backend runs them, and every paired device sees the same state.

| Light | Dark |
| :---: | :---: |
| ![Conversation, light](docs/screenshots/conversation-en.png) | ![Conversation, dark](docs/screenshots/conversation-dark-en.png) |

While an agent works, its plan checklist and its goal stay above the composer, so you can see how far it has come without scrolling.

| Plan steps of a running turn | Agent goal |
| :---: | :---: |
| ![Plan steps](docs/screenshots/plan-steps-en.png) | ![Goal](docs/screenshots/goal-en.png) |

## Models, reasoning and work modes

Pick the model from a searchable list and drag the reasoning effort; Codex also offers Fast mode. Each conversation has a work mode: **Implement**, **Plan** (the agent proposes a plan for you to review first) or, for Claude Code and Pi, **Smart**: plan with one model and an optional skill, then, once you approve the plan, switch to an execution model that carries it out (with auto-approval in Claude Code, with full access in Pi). Set the models up per agent under **Settings › Smart work mode**.

| Model and reasoning effort | Work modes |
| :---: | :---: |
| ![Model picker](docs/screenshots/model-card-en.png) | ![Work modes](docs/screenshots/work-mode-en.png) |

## Plans and the task board

**Plan** is a task board per workspace: tasks with priority, due date and status, pinned to the conversations that work on them. Switch between the board and a calendar.

| Board | Calendar |
| :---: | :---: |
| ![Task board](docs/screenshots/task-board-en.png) | ![Plan calendar](docs/screenshots/plan-calendar-en.png) |

**Schedule** places the Plan's waiting tasks on a calendar of the next seven days, in the backend's time zone: drop a task at any time and a new conversation sends its draft then; drag a card to move it. Starts snap to the half hour, and tasks at the same time run in parallel. A task takes up 15 minutes unless you right-click its card and pick 30 minutes, 1 hour or 2 hours; this only sizes the card and spaces out Auto, it never stops a run. **Auto** places everything one after another between 07:00 and midnight, as a draft that only **Apply** schedules. The **Scheduled** list below collects every scheduled send on that backend, with send now, cancel and open.

## Private conversations and scheduled send

Right-click or hold the Send button to choose how the message goes; the choice shows beside Send (click it to cancel), and pressing Send applies it.

- **Private conversation** (also ⇧⌘P): the message starts a new private conversation in the same workspace, with the current agent, model and settings. Its content is kept only in the backend's memory: nothing goes into history, and it is gone after a restart (changes the agent makes to workspace files are kept as usual). It cannot take attachments.
- **Scheduled send**: pick a time, and the message is sent then, even while the app is closed, with the conversation's agent, model and settings. Until then the backend holds anything else sent in the conversation and sends it at the same time. A backend restart drops the held messages and marks the schedule interrupted.

![Private conversation](docs/screenshots/private-conversation-en.png)

## Workbench, terminal and SSH

The workbench opens beside the conversation as tabs: the Git diff of the working tree, terminals on the backend machine, workspace files, a browser for local dev servers (with an element picker that adds a reference to your message), and live views of what the agent is doing.

Terminals keep up with heavy output: a terminal that falls far behind (a `cat` of a huge file) skips ahead to the backend's snapshot of the current screen instead of replaying everything in between, so typing and Ctrl-C stay responsive. Recently shown terminals keep their GPU renderer, so switching back is immediate.

A **Chat** tab runs a second conversation beside the main one, in parallel. A new side chat follows the main conversation live: each message it sends names a transcript file of the main conversation that TodeX keeps current on the backend, so its agent can reread the latest state at any time. Click the side chat's title to show another conversation of the workspace there instead. Side chats are ordinary conversations and stay in the conversation list after their tab is closed.

The **Terminal** page manages the backend machine's SSH hosts (read from `~/.ssh/config`, added by hand or imported, plus a built-in `Local` host), SSH keys (list, import, generate), FTP sites, open connections and port forwarding. Hosts open as terminals or SFTP/FTP file browsers in the workbench. Turn on **Agent access** for a host to let agents run commands there, approved per conversation or per command.

![Terminal hosts](docs/screenshots/terminal-hosts-en.png)

## Agent desktop tools: browser and Computer Use

Turn on agent desktop tools for a backend and agents can work on that backend's computer:

- **Agent browser**: the agent drives a real browser tab there (so `localhost` is that computer), with its own browser profile per workspace. You watch it live; any paired device approves a conversation's first use, and sites beyond the local machine need approval, once or always.
- **Computer Use**: the agent sees and operates that computer's apps. Someone at that computer confirms each conversation's first use, and a live view with a **Stop** button appears in the app, as a workbench tab or above the composer.

| Live view of Computer Use | Settings |
| :---: | :---: |
| ![Computer Use live view](docs/screenshots/computer-live-en.png) | ![Agent desktop tools settings](docs/screenshots/settings-agent-desktop-en.png) |

## Backends, groups and config sync

TodeX Desktop stays connected to every backend you add, so switching workspaces never reconnects. Pairing a backend takes only its address and a code you compare with the backend before approving; there are no tokens or keys to copy.

**Backend groups** join devices and backends into one group: approve a new device by comparing its code, invite one with a QR code, and reach a backend through another member of the group when its own address doesn't answer (relayed traffic stays end-to-end encrypted). Mark a backend with a public address as the group's **hub**: the other backends and devices reach it first for everyone's latest address and relay through it, then switch to a direct connection as soon as one works. **Config sync** compares two backends side by side and copies the agent accounts, settings, MCP servers and skills you tick; nothing on the target is deleted and secrets stay hidden.

| Backend connections | Backend groups |
| :---: | :---: |
| ![Backend connections](docs/screenshots/settings-backends-en.png) | ![Backend groups](docs/screenshots/settings-mesh-en.png) |

![Config sync](docs/screenshots/config-sync-en.png)

## Agent CLI management

See every agent CLI on a backend with its installed and latest version, update it in one click, and install the ones that are missing. Switch between an agent's provider accounts, and export or import them as a file to move them between machines (the file holds keys in plain text). Shared MCP servers, skills and `AGENTS.md` presets live on the same page.

![CLI management](docs/screenshots/settings-cli-en.png)

## Agent Calling

Agents can call each other: an agent in a conversation hands a task to another agent and model in a child conversation of the same workspace. You choose which agents and models can be called and how their permission requests are answered. The same scope applies to scripts and services that call agents through the backend's external API with an API key, which you also create here.

![Agent Calling](docs/screenshots/settings-agent-calling-en.png)

**Agent presets** (Settings › Agent presets) are named sub-agents with their own system prompt. Any agent session can launch one through Agent Calling's `agent_run` tool; the child runs with the preset's system prompt. An agent, model or reasoning effort set in the preset is locked, so the calling agent cannot change it; empty fields are left to the caller. Claude Code and Codex receive the prompt as a real system prompt; other agents get it as an instruction block in their first message. Presets need Agent Calling's MCP entry turned on, and config sync copies them between backends by name.

## Usage profile

The profile page adds up token usage per agent and model: input, output, cache reads and writes, cache hit rate, an activity heatmap, active hours and active conversations per month.

![Profile](docs/screenshots/profile-en.png)

## Local backend and TodeX containers

You don't need a terminal to run a backend:

- **Settings › Local backend** downloads the backend release that matches this app, verifies it and starts it on this computer. The app talks to it over a local socket and approves its own pairing. The page mirrors the backend's console: listen address and port, workspace roots, start at login, the pairing QR code, and approving or revoking devices. You can turn the network listener off so that only this app can reach the backend. In release builds, if the backend was running when you last used the app and you didn't stop it from Settings, the app starts it again at launch.
- **Settings › TodeX Container** runs agents in [TodeX containers](https://github.com/youtonghy/TodeX_container) on this machine's Docker: check the Docker setup; create, start, stop, upgrade and delete containers; and create a **container workspace** from a host folder, with setup commands (suggested from the folder's lockfiles). A new container starts without your agent config: before a conversation's first message, TodeX installs that conversation's agent if the container lacks it and copies that agent's accounts, CLI settings and instructions, MCP servers and skills from this computer's backend, so the conversation runs in the container with the same setup (turn this off in the same settings page). Idle containers can freeze automatically and wake up when you use them again.

## Web access

**Settings › Web access** lets phones, tablets and other computers on the same network use this app in a browser. It is off by default, and nothing listens until you turn it on.

1. Turn on **Allow access from browsers**. The page shows the address (port 7360 unless you change it) and its QR code.
2. Open the address on the other device. The connection is encrypted with a certificate this computer signs itself, so the browser warns the first time; you can compare the fingerprint shown in Settings before you continue.
3. Click **Request access**. This computer asks whether to allow the browser; both screens show the same match code.

An authorization lasts 7 days, after which the browser requests approval on this computer again. Removing a browser, turning web access off or quitting the app disconnects it at once. Web access works only while the app is running, and only for devices with a private network address.

A signed-in browser can do the work this app does: read and send conversations, edit files, run agents and use terminals, all on the computers your backends run on. Allow only devices you trust. Changing CLI management, SSH, agent tools, Agent Calling, smart mode and voice, or cleaning up history stays closed until you open each one under **Settings browsers may change**; reload the page in the browser to see newly opened ones. Backend connections, the recovery key, backend groups, the local backend, containers, updates and web access itself can only be changed on this computer. Device keys never leave it; the browser gets the history key while it is signed in, to decrypt conversations, and does not store it.

## Security and privacy

- **Device verification**: each device pairs once by comparing a code with the backend. The backend's key is pinned at the same time, and every request is signed by this device.
- **Encrypted transport**: every call to a paired backend is encrypted (X25519 or post-quantum ML-KEM-768), even on the same machine. If the backend's key changes, the app asks you to pair again instead of falling back to plaintext.
- **End-to-end encrypted history**: conversation history is always encrypted with keys your devices hold. Set a recovery key in Settings; a new device gets access when another device approves it.
- The app connects only to backends you added, keeps device and history keys in the system keychain, and opens web pages in isolated views that can't reach the app's data.

Details: [device verification](docs/device-verification.md).

## Install and get started

Download the installer for your platform from [Releases](https://github.com/youtonghy/TodeX_desktop/releases): Windows x64 and ARM64, macOS (Apple Silicon) and Linux x64 (AppImage), with SHA-256 checksums. The app checks for updates and installs a verified one; see [automatic updates](docs/automatic-updates.md). Windows builds are unsigned, so SmartScreen may ask you to confirm the first launch.

Then open **Settings › Local backend** to deploy a backend on this computer, or add an existing one under **Settings › Backend connections** (default address `http://127.0.0.1:7345`) and approve the pairing on that backend.

On first launch a short tour points out these entries in the sidebar (Settings, new workspace, new conversation, terminal and plans, search). It shows once per device, is skipped for a device already paired with a backend, and can be replayed from **Settings › General**.

| What you see | Likely cause | What to do |
| :--- | :--- | :--- |
| Backend unreachable | The backend isn't running, or the address or port is wrong. | Start `todex-agentd` and check the address. |
| Encrypted pairing required | A remote backend that hasn't been paired, or its encryption changed. | Run device verification (**Re-pair**) in Settings. |
| WebSocket failure | Requests work but the live connection doesn't. | Check firewalls and proxies; if the backend's key changed, pair again. |
| Another device cannot open the web access address | A firewall blocks the port, or the devices are on different networks. | Allow incoming connections for TodeX and check that both are on the same network. |
| Agent unavailable | The agent CLI isn't installed or signed in on the backend. | Install it from **CLI management** and sign in on the backend machine. |

## Development

The app needs a [TodeX_protocol](https://github.com/youtonghy/TodeX_protocol) checkout and a TodeX_boardui checkout next to this repository, Node.js 22+ and pnpm 11+.

Both sibling checkouts are pinned to exact commits in `ci/sibling-revisions.json`; CI checks them out at those commits and runs `pnpm run check:siblings` to verify the checkouts match. When you update either sibling, bump its commit in `ci/sibling-revisions.json` in the same change and run `pnpm run check:siblings` locally.

BoardUI, the licensed component library behind the interface, is not part of this repository. Its source, with the TodeX changes, lives in the private `youtonghy/TodeX_boardui` repository; the renderer still imports it as `@/components/base/…`, `@/components/application/…`, `@/components/foundations/…`, `@/utils/…` and `@/hooks/…`, and `electron.vite.config.ts` and `tsconfig.web.json` resolve those into `../TodeX_boardui/src`. CI checks it out with a read-only fine-grained personal access token that can read it (the `BOARDUI_REPO_TOKEN` secret); checkouts never persist the token in `.git/config`.

The icons come in four styles the user picks in Settings > Appearance: the original Remix set and three HugeIcons Pro styles. Both come from BoardUI (`components/foundations/icons`), which carries the HugeIcons drawings it needs, so building needs no HugeIcons registry access.

```bash
pnpm install
pnpm run dev            # run the app in development mode
pnpm run dev:demo       # preview the interface with demo data in a browser (the screenshots above come from it)
pnpm run typecheck
pnpm run test:visual    # screenshot tests of the main screens
pnpm run test:electron  # smoke tests of the desktop shell
pnpm run bench:terminal # terminal throughput, echo latency and switching (TODEX_BENCH_GPU=0: DOM renderer)
pnpm run package        # build installers
```

The demo preview counts the first-run tour as seen; add `&tour=1` to the demo URL to show it. Screenshot baselines are rendered only in CI; see [AGENTS.md](AGENTS.md#ui-tests-and-visual-regression-ci) for how to refresh them. Development builds (`DEV0.0.0`) write a detailed log to `userData/logs/todex-desktop-debug.log` (override with `TODEX_DESKTOP_LOG_PATH`), with tokens, keys and attachment contents redacted. App icon assets: [docs/app-icons.md](docs/app-icons.md).

## Related repositories

- [TodeX Backend](https://github.com/youtonghy/TodeX_backend): the `todex-agentd` backend that runs the agents
- [TodeX Web](https://github.com/youtonghy/TodeX_web): the same experience in a browser
- [TodeX Native](https://github.com/youtonghy/TodeX_native): the mobile app
- [TodeX Container](https://github.com/youtonghy/TodeX_container): a Docker image with the backend and agent CLIs
- [TodeX Protocol](https://github.com/youtonghy/TodeX_protocol): the client library shared by the desktop and web clients

## License

MIT License.
