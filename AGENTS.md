# Agent guide

OpenCode Accessible: a macOS desktop app for coding agents (GitHub Copilot and
Claude Code over ACP, OpenCode over its local server), built with Tauri 2 (Rust),
React 19, TypeScript and Vite. A phone remote shows and controls the first window.
For screen reader users, especially VoiceOver, and the owner, Jonathan.

## Commands
- `npm install`
- `npm run tauri dev`: run the app
- `npm run build`: type-check and build the web part
- `cargo test` (in `src-tauri/`): Rust tests
- `npm run tauri build`: `.app` in `src-tauri/target/release/bundle/macos/`
- iPhone app: see `ios/AGENTS.md`

## Layout
- `src/`: UI (`App.tsx` is the main component); `src/providers/`: agent adapters
- `src-tauri/src/`: `lib.rs` commands and OpenCode server, `agent.rs` ACP processes,
  `remote.rs` phone server; `src-tauri/remote/`: phone web page

## Rules
- Accessibility is the point: everything stays usable by keyboard and VoiceOver.
- Keep the conversation's heading structure, the permission prompts (allow once,
  always allow, reject) and the Right Option focus chords working.
- Never pre-approve OpenCode permission requests.
- Sanitise model Markdown with DOMPurify.
- Project instructions are read from and saved only to that project's `AGENTS.md`.
- Chat pins, renames and archives stay in this app's settings, not the agents' stores.
- The phone server refuses other devices unless the owner allows local network access.
- Phone data changes must match in `src/remote.tsx`, `src/App.tsx` (`useRemote`),
  `src-tauri/remote/app.js` and `ios/RemoteCore/Sources/RemoteCore/Models.swift`.
- VoiceOver and key chords can't be verified from code; say they need a manual check.
- Don't edit or commit `dist/`, `node_modules/` or `src-tauri/target/`.

## Where things are
- Full spec: `docs/spec.md`
- Decisions: `docs/decisions.md`
- Current work: `docs/handoff.md`
- Plans: `docs/plans/`

## Working rules
- Before any medium or large change, write a plan to `docs/plans/<short-name>.md`
  and wait for approval.
- When a design decision is settled, add a dated entry to `docs/decisions.md` with
  the reason.
- At the end of a session, or when asked for a handoff, overwrite `docs/handoff.md`
  with: current goal, done, in progress, next steps, open questions, files touched.
- After a change, run the relevant tests or build, and report the result before
  saying the work is done.
- Never invent facts about this project. If something is unknown, ask.
- Never put account, credential, token or personal-workflow rules in this file or
  any project file.
