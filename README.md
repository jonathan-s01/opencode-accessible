# OpenCode Accessible

A desktop interface for coding agents, built with Tauri 2, Rust, React, and TypeScript. It supports:

- **GitHub Copilot** through the Copilot CLI's Agent Client Protocol mode (`copilot --acp`). It uses your existing `copilot login`.
- **Claude Code** through the Agent Client Protocol adapter (`claude-agent-acp`, from `npm install -g @agentclientprotocol/claude-agent-acp`). It uses your existing Claude Code login.
- **OpenCode** through its local server.
- Any other ACP agent can be added as a command plus arguments in `src/providers/acp.ts`.

Each project folder is tied to one agent, chosen when the folder is added.

## Run

Requirements: Node.js, Rust, the Copilot CLI (`copilot`), the Claude Code adapter (`claude-agent-acp`) and/or OpenCode on `PATH` (or installed in `/opt/homebrew/bin`, `/usr/local/bin`, `~/.opencode/bin`, or `~/.bun/bin`).

```sh
npm install
npm run tauri dev
```

The app starts its own loopback-only `opencode serve` process when opened and stops that process when the app exits. It uses a fresh in-memory password for that server process and the OpenCode installation's existing provider setup; it does not edit global OpenCode configuration. Project folders added in the app are saved in the app's own application-data directory.

## Build the macOS app

```sh
npm run tauri build
```

The `.app` bundle is written under `src-tauri/target/release/bundle/macos/`.

## Phone remote

See and control the app from a phone. It shows the first window: projects, chats, the last 40 messages, permission requests, model and mode, and slash commands. Choosing a project or chat on the phone changes it on the Mac too. The Mac must be awake with the app open.

1. Install Tailscale on the Mac and phone, signed in to the same account.
2. In the Mac app, open Preferences and turn on Phone remote.
3. In Terminal, run `tailscale serve --bg 8787` and note the `https://…ts.net` address it prints.
4. Install the iPhone app (below), open it, and enter that address and the pairing code.

### iPhone app

The native app is in `ios/`. It needs Xcode, [XcodeGen](https://github.com/yonaskolb/XcodeGen) and an Apple Account signed in to Xcode.

```sh
cd ios
DEVELOPMENT_TEAM=<your team id> xcodegen generate
open AgentRemote.xcodeproj   # choose your iPhone, then press Command-R
```

With a free account the app stops opening after 7 days; installing it again fixes that and keeps the pairing. Test its logic with `swift test` in `ios/RemoteCore`.

The same address also serves a web version, which does not expire: open it in Safari, choose Share, then Add to Home Screen.

The server listens on this Mac only; Tailscale makes it reachable inside your tailnet. Do not use `tailscale funnel`, which would put it on the public internet: anyone with the pairing code can run tools on the Mac.

## Keyboard and VoiceOver

Right Option + 1–6 focuses Projects, Chats, Conversation, Message, Tools, and Settings while this app is focused. Command or Control + Period stops a running reply. The conversation is a read-only text editor: arrow keys move a caret, Shift+arrows select, and Command/Control+C copies. In the conversation, Option+H, K, I, L, T, Q, C and M jump to the next heading, link, list item, list, table, quote, code block or message (add Shift for previous), Command+Option+Right/Left select the next or previous paragraph so it is read in full, and Command+Enter opens the link, or the file path at the caret or in the selection. Web links and files open with the apps chosen in Preferences, Open with (system default otherwise); text and Markdown files open in a tab beside the conversation, which only appears while something is open. Command+O picks a file, Command+[ and ] or Command+1–9 switch tabs, Command+E toggles editing, Command+S saves, Subagents launched by Copilot appear as read-only tabs while a chat has any (their prompt, tool activity and output). Command+W closes a tab. Command+T opens a new app tab, Command+Option+N a new window, and Control+1–9 switch app tabs; each has its own agent connection, and a chat can be open in only one of them. In Tools, Left/Right moves between categories, Up/Down moves between available actions, Enter activates the focused control, and Escape returns to the Tools heading. The conversation uses heading-structured messages and sanitized Markdown. Tools lists every Copilot option (mode, model, reasoning effort, permissions), slash commands, and permission requests. Copilot and Claude Code tool requests are auto-approved by default; turn that off in Settings to be asked instead.

Project instructions are read from and saved only to that project's `AGENTS.md`. VoiceOver interaction and the Right Option key chord still need manual verification on a Mac.
