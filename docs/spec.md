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

## Ideas from the earlier chat client spec

From "Accessible AI chat client", version 0.1 (December 2026), a draft for a native AppKit
chat app. These are ideas, not decisions, and have not been checked one by one against what
the app already does. The app's current keys (Right Option) stay unless the owner decides
otherwise. "Layer key" below means whichever key is chosen; the draft proposed Right Command.

### Reading cursor
- A cursor in the transcript, separate from the message field's caret. Moving it never moves
  focus, so you can read, select and copy without leaving the message field.
- Units: character, word, sentence, line, paragraph, message. Layer key + [ and ] change the
  unit, which is spoken.
- Layer key + Left/Right: previous or next unit. Up/Down: previous or next message.
  Home/End: first or latest message. Space: repeat. Return: read continuously until any key.
  Period: stop speech. I: where am I (message number, author, position).
  R: start of the latest reply.
- Messages are introduced by author, or by a short sound.
- Speech goes through VoiceOver announcements, with the app's own speech as an option and a
  fallback. Announcements wait while you type, so they never cut off typing echo.

### Selecting and copying from the reading cursor
- Layer key + M: set the start, then the end, of a selection. Shift + Left/Right: extend it
  by the current unit.
- Layer key + C: copy the selection, or the current unit. Q: insert it in the message field
  as a quote ("> "). V: insert it as plain text at the caret.

### Regions
- Region key pressed again announces where you are ("Transcript, message 12 of 30").
- Each region remembers its last focused item, each project its last chat, and each chat its
  draft and reading position.
- Every shortcut can be remapped in a plain text keymap file.

### Transcript and streaming
- Markdown symbols are not read by default; a setting reads them.
- Blocks are announced by type ("code block, Swift, 14 lines"), and code is read by line.
- Table mode: move by cell; the column header is spoken when the column changes.
- Layer key + L: list the links in the current message.
- "Reply started" and "Reply done, N paragraphs", configurable. Optional live reading of
  sentences as they complete. The reading cursor stays put unless follow mode is on.

### Chats
- Layer key + K: quick switcher across all chats, by title or content. Return opens the chat
  with focus in the message field.

### Backends, attachments and storage
- Any OpenAI-compatible HTTP API (OpenAI, OpenRouter, Ollama, LM Studio, Azure OpenAI), and
  the Anthropic API through its own adapter. Keys are kept in the macOS Keychain.
- Default backend and model per project, which a chat can override.
- Attach text, Markdown, PDF text and images. System prompt per project. MCP tools later.
- One folder per project and one Markdown file per chat, with a small JSON file for metadata,
  so other apps can open and edit chats.
- Not in the draft's first version: image generation, voice chat, a plugin marketplace, and
  sync between devices.

### Region Mirror
- Publish the transcript over the Region Mirror protocol, so the phone gets clean message
  boundaries without Accessibility or OCR.

### Checks with VoiceOver
- Focus never leaves the message field unexpectedly, typing echo is never cut off, the
  reading cursor stays put through streaming, and restarting VoiceOver loses nothing.

### Questions from the draft
- Is Right Command a good default layer key? Confirm after a week of real use.
- Should sentences follow VoiceOver's rules or the app's own?
