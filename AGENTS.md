# Agent guide

Read this first if you are an AI coding session (or a new human) working in this repository. Keep it short and current; update it when something here stops being true.

## What this is

OpenCode Accessible: a macOS desktop front end for an existing local OpenCode install. Tauri 2 (Rust) shell with a React 19 + TypeScript + Vite UI. On launch it starts its own loopback-only `opencode serve` with a fresh in-memory password and stops it on exit.

## Who it is for

Screen reader users, especially VoiceOver on macOS, and the owner, Jonathan. Accessibility is the whole point; every change must keep the app fully usable by keyboard and VoiceOver.

## Layout

- `src/App.tsx` is the whole UI; `src/main.tsx` mounts it; `src/styles.css` is the styling.
- `src-tauri/src/lib.rs` (commands, spawning and supervising OpenCode) and `main.rs`; config in `src-tauri/tauri.conf.json` and `src-tauri/capabilities/`.
- `src-tauri/src/remote.rs` (phone remote server), `src-tauri/remote/` (the phone page) and `src/remote.tsx` (what the desktop shares with it). Devices other than this Mac are refused unless the owner turns on local network access.
- `ios/` is the native iPhone app; `ios/RemoteCore/Sources/RemoteCore/Models.swift` must match what `src/remote.tsx` sends and accepts.
- `README.md` documents keyboard shortcuts (Right Option + 1-5 focuses Projects, Chats, Conversation, Message, Tools).
- `dist/`, `node_modules/`, `src-tauri/target/` are generated. Do not edit or commit them.

## Commands

- `npm install`
- `npm run tauri dev`: run the app.
- `npm run build`: type-check (`tsc -b`) and build the web part.
- `npm run tauri build`: build the `.app` under `src-tauri/target/release/bundle/macos/`.
- There is no test suite yet. Verify with `npm run build` and `cargo check` in `src-tauri/`.

## Rules

- Keep the heading structure of the conversation, explicit permission prompts (allow once, always allow, reject), and the Right Option focus chords working.
- Never pre-approve OpenCode permission requests.
- Markdown from the model is sanitised with DOMPurify; keep it that way.
- Project instructions are read from and saved only to that project's own `AGENTS.md`.
- VoiceOver behaviour and the key chords cannot be verified from code alone. Say they need a manual check on a Mac.
