import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AcpClient } from "./acpClient";
import { SessionStore } from "./store";
import type {
  Block,
  ChatMessage,
  ConfigOption,
  PermissionChoice,
  PermissionRequest,
  Provider,
  SessionInfo,
  SessionState,
  SlashCommand,
} from "./types";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

type SessionMeta = {
  directory: string;
  lastChunk: "user" | "assistant" | null;
  legacy: Set<string>;
  waiting: Map<string, (response: Json) => void>;
  loading?: Promise<void>;
};

export type AcpAgentConfig = {
  id: string;
  name: string;
  command: string;
  args: string[];
};

export const copilotAgent: AcpAgentConfig = {
  id: "copilot",
  name: "GitHub Copilot",
  command: "copilot",
  args: ["--acp"],
};

/** Claude Code through the Agent Client Protocol adapter: `npm install -g @agentclientprotocol/claude-agent-acp`. It uses your existing Claude Code login. */
export const claudeAgent: AcpAgentConfig = {
  id: "claude",
  name: "Claude Code",
  command: "claude-agent-acp",
  args: [],
};

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${counter++}`;

function flattenChoices(options: Json[]): { value: string; name: string; description?: string }[] {
  return options.flatMap((item) =>
    Array.isArray(item.options)
      ? flattenChoices(item.options)
      : [{ value: String(item.value), name: String(item.name ?? item.value), description: item.description ?? undefined }],
  );
}

export function parseConfigOptions(raw: Json): ConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((option) => option && option.type === "select" && Array.isArray(option.options))
    .map((option) => ({
      id: String(option.id),
      name: String(option.name ?? option.id),
      description: option.description ?? undefined,
      value: String(option.currentValue ?? ""),
      choices: flattenChoices(option.options),
    }));
}

function legacyOptions(result: Json): { options: ConfigOption[]; legacy: Set<string> } {
  const options: ConfigOption[] = [];
  const legacy = new Set<string>();
  const models = result?.models;
  if (models?.availableModels?.length) {
    legacy.add("model");
    options.push({
      id: "model",
      name: "Model",
      value: String(models.currentModelId ?? ""),
      choices: models.availableModels.map((model: Json) => ({
        value: String(model.modelId),
        name: String(model.name ?? model.modelId),
        description: model.description ?? undefined,
      })),
    });
  }
  const modes = result?.modes;
  if (modes?.availableModes?.length) {
    legacy.add("mode");
    options.push({
      id: "mode",
      name: "Mode",
      value: String(modes.currentModeId ?? ""),
      choices: modes.availableModes.map((mode: Json) => ({
        value: String(mode.id),
        name: String(mode.name ?? mode.id),
        description: mode.description ?? undefined,
      })),
    });
  }
  return { options, legacy };
}

function parseCommands(raw: Json): SlashCommand[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((command) => ({
    name: String(command.name),
    description: String(command.description ?? ""),
    hint: command.input?.hint ?? undefined,
  }));
}

function toolDetail(update: Json): string | undefined {
  const parts: string[] = [];
  if (Array.isArray(update.content)) {
    for (const item of update.content) {
      if (item?.type === "content" && item.content?.type === "text") parts.push(String(item.content.text));
      else if (item?.type === "diff") parts.push(`Changed ${item.path}`);
      else if (item?.type === "terminal") parts.push("Terminal output");
    }
  }
  if (parts.length) return parts.join("\n").trim();
  if (update.rawInput !== undefined && update.rawInput !== null) {
    const raw = update.rawInput;
    return typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
  }
  return undefined;
}

export function appendText(blocks: Block[], type: "text" | "thought", text: string): Block[] {
  const last = blocks.at(-1);
  if (last && last.type === type) {
    return [...blocks.slice(0, -1), { type, text: last.text + text }];
  }
  return [...blocks, { type, text }];
}

export class AcpProvider extends SessionStore implements Provider {
  readonly id: string;
  readonly name: string;
  readonly supportsCancel = true;
  private client: AcpClient;
  private meta = new Map<string, SessionMeta>();

  constructor(
    config: AcpAgentConfig,
    private autoApprove: () => boolean,
  ) {
    super();
    this.id = config.id;
    this.name = config.name;
    this.client = new AcpClient(`acp-${config.id}-${getCurrentWindow().label}`, config.command, config.args);
    this.client.onNotification = (method, params) => this.handleNotification(method, params);
    this.client.onRequest = (method, params) => this.handleRequest(method, params);
    this.client.onExit = () => this.handleExit();
  }

  async connect() {
    await this.client.start();
  }

  private metaFor(sessionId: string, directory = ""): SessionMeta {
    let meta = this.meta.get(sessionId);
    if (!meta) {
      meta = { directory, lastChunk: null, legacy: new Set(), waiting: new Map() };
      this.meta.set(sessionId, meta);
    } else if (directory && !meta.directory) {
      meta.directory = directory;
    }
    return meta;
  }

  async listSessions(directory: string): Promise<SessionInfo[]> {
    await this.connect();
    const sessions: SessionInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result: Json = await this.client.request("session/list", cursor ? { cwd: directory, cursor } : { cwd: directory });
      for (const item of result?.sessions ?? []) {
        if (item.cwd && item.cwd !== directory) continue;
        sessions.push({
          id: String(item.sessionId),
          title: item.title ? String(item.title) : "Untitled chat",
          directory,
          updated: item.updatedAt ? Date.parse(item.updatedAt) || undefined : undefined,
        });
      }
      cursor = result?.nextCursor ?? undefined;
      if (!cursor) break;
    }
    sessions.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    if (this.id === "copilot") {
      const stats = await invoke<Record<string, { title?: string; archived?: boolean; parentId?: string }>>("copilot_session_stats", { ids: sessions.map((item) => item.id) }).catch(() => ({}) as Record<string, { title?: string; archived?: boolean; parentId?: string }>);
      for (const item of sessions) {
        const found = stats[item.id];
        const title = found?.title?.trim();
        if (title) item.title = title;
        if (found?.archived) item.archived = true;
        if (found?.parentId) item.parentId = found.parentId;
      }
      const known = new Set(sessions.map((item) => item.id));
      const archived = await invoke<{ id: string; title: string; updated?: number; parentId?: string }[]>("list_archived_copilot_sessions", { directory }).catch(() => []);
      for (const item of archived) {
        if (!known.has(item.id)) sessions.push({ id: item.id, title: item.title, directory, updated: item.updated, archived: true, parentId: item.parentId });
      }
    }
    return sessions;
  }

  private applySessionSetup(sessionId: string, result: Json) {
    const meta = this.metaFor(sessionId);
    let options = parseConfigOptions(result?.configOptions);
    meta.legacy = new Set();
    if (options.length === 0) {
      const converted = legacyOptions(result);
      options = converted.options;
      meta.legacy = converted.legacy;
    }
    if (options.length) this.update(sessionId, (state) => ({ ...state, options }));
  }

  async createSession(directory: string): Promise<SessionInfo> {
    await this.connect();
    const result: Json = await this.client.request("session/new", { cwd: directory, mcpServers: [] });
    const id = String(result.sessionId);
    this.metaFor(id, directory);
    this.update(id, (state) => ({ ...state, loaded: true }));
    this.applySessionSetup(id, result);
    return { id, title: "New chat", directory, updated: Date.now() };
  }

  async openSession(directory: string, sessionId: string) {
    await this.connect();
    const meta = this.metaFor(sessionId, directory);
    if (this.getState(sessionId).loaded) return;
    // Coming back to a chat that is still loading must not load it twice, which would repeat its messages.
    meta.loading ??= this.load(directory, sessionId, meta).finally(() => (meta.loading = undefined));
    return meta.loading;
  }

  private async load(directory: string, sessionId: string, meta: SessionMeta) {
    meta.lastChunk = null;
    this.update(sessionId, (state) => ({ ...state, messages: [], subagents: [], loaded: false }));
    const result: Json = await this.client.request("session/load", { sessionId, cwd: directory, mcpServers: [] });
    this.applySessionSetup(sessionId, result);
    this.update(sessionId, (state) => ({ ...state, loaded: true }));
  }

  closeSession() {}

  async send(directory: string, sessionId: string, text: string) {
    const meta = this.metaFor(sessionId, directory);
    this.update(sessionId, (state) => ({ ...state, busy: true, failed: false }));
    try {
      // The agent may have stopped since this chat was opened; this starts it again and reloads the chat.
      await this.openSession(directory, sessionId);
    } catch (error) {
      this.update(sessionId, (state) => ({ ...state, busy: false, failed: true }));
      throw error;
    }
    const user: ChatMessage = {
      id: nextId("user"),
      role: "user",
      time: Date.now(),
      blocks: [{ type: "text", text }],
    };
    meta.lastChunk = "user";
    this.update(sessionId, (state) => ({ ...state, busy: true, failed: false, messages: [...state.messages, user] }));
    try {
      const result: Json = await this.client.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      });
      const reason = result?.stopReason;
      if (reason === "cancelled") this.addNote(sessionId, "Stopped.");
      else if (reason === "max_tokens") this.addNote(sessionId, "The reply stopped because it reached the length limit.");
      else if (reason === "refusal") this.addNote(sessionId, "The agent declined to continue.");
    } catch (error) {
      this.addNote(sessionId, `Error: ${error instanceof Error ? error.message : String(error)}`);
      this.update(sessionId, (state) => ({ ...state, failed: true }));
      throw error;
    } finally {
      meta.lastChunk = null;
      this.update(sessionId, (state) => ({ ...state, busy: false }));
    }
  }

  async cancel(sessionId: string) {
    const meta = this.metaFor(sessionId);
    for (const resolve of meta.waiting.values()) resolve({ outcome: { outcome: "cancelled" } });
    meta.waiting.clear();
    this.update(sessionId, (state) => ({ ...state, permissions: [] }));
    await this.client.notify("session/cancel", { sessionId });
  }

  async setOption(sessionId: string, optionId: string, value: string) {
    const meta = this.metaFor(sessionId);
    let result: Json;
    if (meta.legacy.has(optionId)) {
      const method = optionId === "model" ? "session/set_model" : "session/set_mode";
      const key = optionId === "model" ? "modelId" : "modeId";
      result = await this.client.request(method, { sessionId, [key]: value });
    } else {
      result = await this.client.request("session/set_config_option", { sessionId, configId: optionId, value });
    }
    const fromAgent = parseConfigOptions(result?.configOptions);
    this.update(sessionId, (state) => ({
      ...state,
      options: fromAgent.length
        ? fromAgent
        : state.options.map((option) => (option.id === optionId ? { ...option, value } : option)),
    }));
  }

  async respondPermission(sessionId: string, permissionId: string, choiceId: string) {
    const meta = this.metaFor(sessionId);
    const resolve = meta.waiting.get(permissionId);
    meta.waiting.delete(permissionId);
    this.update(sessionId, (state) => ({
      ...state,
      permissions: state.permissions.filter((permission) => permission.id !== permissionId),
    }));
    resolve?.({ outcome: { outcome: "selected", optionId: choiceId } });
  }

  private addNote(sessionId: string, text: string) {
    this.update(sessionId, (state) => this.withAssistantBlocks(state, sessionId, (blocks) => [...blocks, { type: "note", text }]));
  }

  /** Apply a change to the assistant message being built, creating it when a new reply begins. */
  private withAssistantBlocks(state: SessionState, sessionId: string, change: (blocks: Block[]) => Block[]): SessionState {
    const meta = this.metaFor(sessionId);
    const last = state.messages.at(-1);
    if (meta.lastChunk === "assistant" && last && last.role === "assistant") {
      const messages = state.messages.slice(0, -1);
      messages.push({ ...last, blocks: change(last.blocks) });
      return { ...state, messages };
    }
    meta.lastChunk = "assistant";
    const message: ChatMessage = {
      id: nextId("assistant"),
      role: "assistant",
      time: state.loaded ? Date.now() : undefined,
      blocks: change([]),
    };
    return { ...state, messages: [...state.messages, message] };
  }

  private withUserText(state: SessionState, sessionId: string, text: string): SessionState {
    const meta = this.metaFor(sessionId);
    const last = state.messages.at(-1);
    if (meta.lastChunk === "user" && last && last.role === "user") {
      const messages = state.messages.slice(0, -1);
      messages.push({ ...last, blocks: appendText(last.blocks, "text", text) });
      return { ...state, messages };
    }
    meta.lastChunk = "user";
    return {
      ...state,
      messages: [...state.messages, { id: nextId("user"), role: "user", blocks: [{ type: "text", text }] }],
    };
  }

  /** Updates tagged with a subagent's id (or the call that launches one) go to that subagent instead of the main reply. */
  private routeSubagent(state: SessionState, update: Json): SessionState | null {
    const kind = update.sessionUpdate;
    const tagged: string | undefined = update._meta?.["github.com/copilot"]?.agentId;
    const raw = update.rawInput;
    if (kind === "tool_call" && raw?.agent_type) {
      const launched = {
        id: String(update.toolCallId),
        name: String(raw.name ?? update.title ?? "Subagent"),
        type: String(raw.agent_type),
        prompt: String(raw.prompt ?? ""),
        status: String(update.status ?? "pending"),
        tools: [],
        output: "",
      };
      return { ...state, subagents: [...state.subagents.filter((item) => item.id !== launched.id), launched] };
    }
    if (kind === "tool_call_update" && state.subagents.some((item) => item.id === String(update.toolCallId))) {
      const status = update.status ? String(update.status) : undefined;
      return {
        ...state,
        subagents: state.subagents.map((item) => (item.id === String(update.toolCallId) && status ? { ...item, status } : item)),
      };
    }
    if (!tagged || !["agent_message_chunk", "tool_call", "tool_call_update"].includes(kind)) return tagged && kind === "agent_thought_chunk" ? state : null;
    let index = state.subagents.findIndex((item) => item.agentId === tagged);
    if (index < 0) index = state.subagents.findIndex((item) => !item.agentId && item.status !== "completed" && item.status !== "failed");
    let subagents = state.subagents;
    if (index < 0) {
      subagents = [...subagents, { id: tagged, name: "Subagent", type: "", prompt: "", status: "in_progress", tools: [], output: "" }];
      index = subagents.length - 1;
    }
    const current = subagents[index];
    const next = { ...current, agentId: tagged };
    if (kind === "agent_message_chunk" && update.content?.type === "text") next.output += String(update.content.text);
    if (kind === "tool_call") next.tools = [...next.tools.filter((tool) => tool.id !== String(update.toolCallId)), { id: String(update.toolCallId), title: String(update.title ?? "Tool"), status: String(update.status ?? "pending") }];
    if (kind === "tool_call_update") next.tools = next.tools.map((tool) => (tool.id === String(update.toolCallId) ? { ...tool, title: update.title ? String(update.title) : tool.title, status: update.status ? String(update.status) : tool.status } : tool));
    return { ...state, subagents: subagents.map((item, i) => (i === index ? next : item)) };
  }

  private handleNotification(method: string, params: Json) {
    if (method !== "session/update" || !params?.sessionId) return;
    const sessionId = String(params.sessionId);
    const update = params.update;
    if (!update) return;
    const loaded = this.getState(sessionId).loaded;

    const routed = this.routeSubagent(this.getState(sessionId), update);
    if (routed) {
      this.update(sessionId, () => routed);
      // A tagged update belongs only to the subagent; the launching call still shows in the main reply.
      if (!(update.sessionUpdate === "tool_call" && update.rawInput?.agent_type) && update.sessionUpdate !== "tool_call_update") return;
      if (update.sessionUpdate === "tool_call_update" && (update._meta?.["github.com/copilot"]?.agentId)) return;
    } else if (update._meta?.["github.com/copilot"]?.agentId && update.sessionUpdate === "agent_thought_chunk") return;

    switch (update.sessionUpdate) {
      case "user_message_chunk":
        // While a prompt is running the user's message is already in the transcript.
        if (loaded) return;
        if (update.content?.type === "text") {
          this.update(sessionId, (state) => this.withUserText(state, sessionId, String(update.content.text)));
        }
        break;
      case "agent_message_chunk":
        if (update.content?.type === "text") {
          const text = String(update.content.text);
          this.update(sessionId, (state) =>
            this.withAssistantBlocks(state, sessionId, (blocks) => appendText(blocks, "text", text)),
          );
        }
        break;
      case "agent_thought_chunk":
        if (update.content?.type === "text") {
          const text = String(update.content.text);
          this.update(sessionId, (state) =>
            this.withAssistantBlocks(state, sessionId, (blocks) => appendText(blocks, "thought", text)),
          );
        }
        break;
      case "tool_call":
      case "tool_call_update": {
        const id = String(update.toolCallId);
        this.update(sessionId, (state) =>
          this.withAssistantBlocks(state, sessionId, (blocks) => {
            const index = blocks.findIndex((block) => block.type === "tool" && block.id === id);
            const previous = index >= 0 ? (blocks[index] as Extract<Block, { type: "tool" }>) : undefined;
            const next: Block = {
              type: "tool",
              id,
              title: update.title ? String(update.title) : previous?.title ?? "Tool",
              status: update.status ? String(update.status) : previous?.status ?? "pending",
              detail: toolDetail(update) ?? previous?.detail,
            };
            if (index >= 0) return blocks.map((block, i) => (i === index ? next : block));
            return [...blocks, next];
          }),
        );
        break;
      }
      case "plan": {
        const entries = Array.isArray(update.entries)
          ? update.entries.map((entry: Json) => ({ content: String(entry.content), status: String(entry.status ?? "pending") }))
          : [];
        this.update(sessionId, (state) =>
          this.withAssistantBlocks(state, sessionId, (blocks) => {
            const index = blocks.findIndex((block) => block.type === "plan");
            const next: Block = { type: "plan", entries };
            return index >= 0 ? blocks.map((block, i) => (i === index ? next : block)) : [...blocks, next];
          }),
        );
        break;
      }
      case "available_commands_update":
        this.update(sessionId, (state) => ({ ...state, commands: parseCommands(update.availableCommands) }));
        break;
      case "config_option_update": {
        const options = parseConfigOptions(update.configOptions);
        if (options.length) this.update(sessionId, (state) => ({ ...state, options }));
        break;
      }
      case "current_mode_update":
        this.update(sessionId, (state) => ({
          ...state,
          options: state.options.map((option) =>
            option.id === "mode" ? { ...option, value: String(update.currentModeId) } : option,
          ),
        }));
        break;
      case "usage_update":
        if (typeof update.used === "number" && typeof update.size === "number") {
          this.update(sessionId, (state) => ({ ...state, usage: { used: update.used, size: update.size } }));
        }
        break;
      default:
        break;
    }
  }

  private async handleRequest(method: string, params: Json): Promise<Json> {
    if (method !== "session/request_permission") {
      throw Object.assign(new Error(`Method not supported: ${method}`), { code: -32601 });
    }
    const sessionId = String(params.sessionId);
    const choices: PermissionChoice[] = (params.options ?? []).map((option: Json) => ({
      id: String(option.optionId),
      name: String(option.name ?? option.optionId),
      kind: String(option.kind ?? ""),
    }));
    if (this.autoApprove()) {
      const allow =
        choices.find((choice) => choice.kind === "allow_always") ?? choices.find((choice) => choice.kind === "allow_once");
      if (allow) return { outcome: { outcome: "selected", optionId: allow.id } };
    }
    const id = nextId("permission");
    const request: PermissionRequest = {
      id,
      title: String(params.toolCall?.title ?? "Permission needed"),
      detail: toolDetail(params.toolCall ?? {}),
      choices,
    };
    const meta = this.metaFor(sessionId);
    return new Promise((resolve) => {
      meta.waiting.set(id, resolve);
      this.update(sessionId, (state) => ({ ...state, permissions: [...state.permissions, request] }));
    });
  }

  private handleExit() {
    for (const [sessionId, meta] of this.meta) {
      meta.waiting.clear();
      this.update(sessionId, (state) => ({ ...state, busy: false, permissions: [], loaded: false }));
    }
  }
}
