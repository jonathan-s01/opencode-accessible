# OpenCode Accessible

A macOS desktop interface for an existing local OpenCode installation, built with Tauri 2, Rust, React, and TypeScript.

## Run

Requirements: macOS, Node.js, Rust, and OpenCode on `PATH` (or installed in `/opt/homebrew/bin`, `/usr/local/bin`, `~/.opencode/bin`, or `~/.bun/bin`).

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

## Keyboard and VoiceOver

Right Option + 1–5 focuses Projects, Chats, Conversation, Message, and Tools while this app is focused. In Tools, Left/Right moves between categories, Up/Down moves between available actions, Enter activates the focused control, and Escape returns to the Tools heading. The conversation uses heading-structured messages and sanitized Markdown. Permission requests are shown as explicit allow-once, always-allow, or reject actions; none are pre-approved.

Project instructions are read from and saved only to that project's `AGENTS.md`. VoiceOver interaction and the Right Option key chord still need manual verification on a Mac.
