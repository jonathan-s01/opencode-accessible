import type { ThemeSettings } from "../theme";
import { defaultTheme } from "../theme";

export type Block =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | { type: "tool"; id: string; title: string; status: string; detail?: string }
  | { type: "plan"; entries: { content: string; status: string }[] }
  | { type: "note"; text: string };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  label?: string;
  time?: number;
  blocks: Block[];
};

export type SessionInfo = {
  id: string;
  title: string;
  directory: string;
  updated?: number;
  archived?: boolean;
  parentId?: string;
  /** Set by the app from its own overrides and the live session state. */
  pinned?: boolean;
  hidden?: boolean;
  unread?: boolean;
  status?: ChatStatus;
  /** Archived in the provider's own app, which this app can't change. */
  archivedByProvider?: boolean;
  archivedHere?: boolean;
};

export type ChatStatus = "working" | "waiting" | "done" | "idle" | "error";

/** This app's own per-chat overrides; the providers' stores are never written. */
export type ChatOverride = {
  pinned?: boolean;
  archived?: boolean;
  hidden?: boolean;
  unread?: boolean;
  title?: string;
  /** Empty string detaches the chat from its parent. */
  parentId?: string;
};

export type ConfigChoice = { value: string; name: string; description?: string };

export type ConfigOption = {
  id: string;
  name: string;
  description?: string;
  value: string;
  choices: ConfigChoice[];
};

export type SlashCommand = { name: string; description: string; hint?: string };

export type PermissionChoice = {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
};

export type PermissionRequest = {
  id: string;
  title: string;
  detail?: string;
  choices: PermissionChoice[];
};

export type Subagent = {
  /** Tool call that launched it. */
  id: string;
  /** The agent's own id, learned from its first tagged update. */
  agentId?: string;
  name: string;
  type: string;
  prompt: string;
  status: string;
  tools: { id: string; title: string; status: string }[];
  output: string;
};

export type SessionState = {
  messages: ChatMessage[];
  subagents: Subagent[];
  busy: boolean;
  /** The last turn ended in an error. */
  failed?: boolean;
  loaded: boolean;
  options: ConfigOption[];
  commands: SlashCommand[];
  permissions: PermissionRequest[];
  usage?: { used: number; size: number };
};

export type Project = {
  name: string;
  directory: string;
  provider: string;
};

export type Settings = {
  autoApprove: boolean;
  showThoughts: boolean;
  showToolDetails: boolean;
  theme: ThemeSettings;
  /** App to open each kind of target with; blank means the in-app view for Markdown and the system default otherwise. */
  openers: Record<OpenerKind, string>;
  /** Play a sound when a chat finishes, needs you, or fails. */
  sounds: boolean;
  /** Overrides keyed by provider and chat id, as `provider:id`. */
  chats: Record<string, ChatOverride>;
};

export type OpenerKind = "link" | "markdown" | "pdf" | "other";

export const defaultSettings: Settings = {
  autoApprove: true,
  showThoughts: false,
  showToolDetails: false,
  theme: defaultTheme,
  openers: { link: "", markdown: "", pdf: "", other: "" },
  sounds: true,
  chats: {},
};

export const emptySessionState: SessionState = {
  messages: [],
  subagents: [],
  busy: false,
  loaded: false,
  options: [],
  commands: [],
  permissions: [],
};

export interface Provider {
  id: string;
  name: string;
  supportsCancel: boolean;
  /** Start the backend. Safe to call repeatedly. */
  connect(): Promise<void>;
  /** Projects the backend already knows about, if it keeps any. */
  discoverProjects?(): Promise<{ name: string; directory: string }[]>;
  listSessions(directory: string): Promise<SessionInfo[]>;
  createSession(directory: string): Promise<SessionInfo>;
  /** Load history and start keeping the session current. */
  openSession(directory: string, sessionId: string): Promise<void>;
  closeSession(sessionId: string): void;
  /** Really delete a chat in the backend, when it supports that. */
  deleteSession?(sessionId: string): Promise<void>;
  getState(sessionId: string): SessionState;
  send(directory: string, sessionId: string, text: string): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  setOption(sessionId: string, optionId: string, value: string): Promise<void>;
  respondPermission(sessionId: string, permissionId: string, choiceId: string): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export type CopilotStats = {
  title?: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  nanoAiu: number;
  contextTokens?: number;
  contextLimit?: number;
  archived?: boolean;
  parentId?: string;
};
