# OpenCode Accessible: spec

## Purpose

An accessible desktop interface for coding agents, for screen reader users (especially
VoiceOver) and the owner.

## Scope

- Chat with GitHub Copilot, Claude Code and OpenCode; each project folder uses one agent.
- Keyboard and VoiceOver use throughout.
- Phone remote for the first window, as a web page and a native iPhone app.
- macOS now. Becoming cross-platform is wanted later, but is not a priority.

## Out of scope

TODO

## Architecture

- Tauri 2 (Rust) shell with a React 19, TypeScript and Vite UI.
- Copilot and Claude Code run as child processes speaking the Agent Client Protocol.
- OpenCode runs as the app's own local-only `opencode serve` process.
- The phone remote is an HTTP server in the app, on port 8787.

## Components

- `src/`: desktop UI. `src/providers/`: agent adapters.
- `src-tauri/`: Rust commands, agent processes, phone server and phone web page.
- `ios/`: native iPhone app; its logic is in `ios/RemoteCore/`.

## Interfaces

- Agents: Agent Client Protocol over standard input and output; OpenCode's HTTP API.
- Phone: `GET /api/state` and `POST /api/command`, both needing the pairing code.

## Open questions

TODO
