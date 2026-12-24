# Decisions

## 2026-12-11: OpenCode runs as the app's own local-only server
- Decision: the app starts its own `opencode serve` on this Mac and does not edit global OpenCode configuration.
- Reason: not recorded.
- Alternatives considered: not recorded.
- Source: README.md, commit 3391f35.

## 2026-12-11: Copilot and Claude Code tool requests are auto-approved by default
- Decision: auto-approve is on by default and can be turned off in Preferences.
- Reason: the owner likes it that way.
- Alternatives considered: not recorded.
- Source: commit 79af2d3, README.md; reason from the owner, 2026-12-23.

## 2026-12-16: Tools panel is collapsed by default
- Decision: the Tools panel starts collapsed.
- Reason: the conversation gets the vertical space.
- Alternatives considered: not recorded.
- Source: commit ee71029.

## 2026-12-17: Chat organisation is stored only in this app
- Decision: pins, archives, renames, unread and detaching never change the agents' own stores.
- Reason: not recorded.
- Alternatives considered: not recorded.
- Source: README.md, commit 183c8ba.

## 2026-12-17: Delete behaves differently for each agent
- Decision: Claude Code transcripts go to the Trash, OpenCode chats are deleted through its server (hidden if that fails), Copilot chats are only hidden.
- Reason: not recorded.
- Alternatives considered: not recorded.
- Source: README.md, commit 183c8ba.

## 2026-12-20: The phone remote is never put on the public internet
- Decision: do not use `tailscale funnel`.
- Reason: anyone with the pairing code can run tools on the Mac.
- Alternatives considered: not recorded.
- Source: README.md, commit 6fa8bf9.

## 2026-12-21: Local network access for phones is opt-in
- Decision: other devices are refused unless the owner turns on local network access.
- Reason: that connection is not encrypted.
- Alternatives considered: not recorded.
- Source: README.md, commit 025ee40.

## 2026-12-23: Keep the phone web page alongside the iPhone app
- Decision: both stay.
- Reason: not recorded.
- Alternatives considered: not recorded.
- Source: the owner, 2026-12-23.

## 2026-12-23: Cross-platform is a later goal
- Decision: the app should become cross-platform, but that is not a priority now.
- Reason: not recorded.
- Alternatives considered: not recorded.
- Source: the owner, 2026-12-23.
