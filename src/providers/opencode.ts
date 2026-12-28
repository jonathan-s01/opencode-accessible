import { invoke } from "@tauri-apps/api/core";
import { SessionStore } from "./store";
import type { Block, ChatMessage, ConfigOption, PermissionRequest, Provider, SessionInfo } from "./types";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function dataOf<T>(value: unknown): T {
  if (Array.isArray(value)) return value as T;
  if (value && typeof value === "object" && "data" in value) return (value as { data: T }).data;
  return value as T;
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** What a tool returned, or why it failed, or else what it was asked to do. */
function toolDetail(state: Json): unknown {
  const output = (Array.isArray(state?.content) ? state.content : [])
    .map((item: Json) => (item?.type === "text" ? item.text : item?.name ? `File: ${item.name}` : ""))
    .filter(Boolean)
    .join("\n");
  return [state?.error?.message, output].filter(Boolean).join("\n") || (state?.title ?? state?.output ?? state?.input);
}

function toBlocks(message: Json): Block[] {
  const blocks: Block[] = [];
  if (typeof message.text === "string" && message.text) blocks.push({ type: "text", text: message.text });
  const parts: Json[] = message.parts ?? message.content ?? [];
  parts.forEach((part, index) => {
    const type = String(part.type ?? "activity");
    if (type === "text" && typeof part.text === "string") {
      blocks.push({ type: "text", text: part.text });
    } else if (type === "tool") {
      const state = part.state as Json | undefined;
      const detail = toolDetail(state);
      blocks.push({
        type: "tool",
        id: String(part.id ?? part.callID ?? index),
        title: String(part.name ?? part.tool ?? "Tool"),
        status: String(state?.status ?? "activity"),
        detail: detail == null ? undefined : formatValue(detail),
      });
    } else if (type === "reasoning") {
      blocks.push({ type: "thought", text: typeof part.text === "string" ? part.text : "Reasoning activity" });
    } else if (type === "file" || type === "patch") {
      blocks.push({ type: "note", text: `${type === "file" ? "File" : "Change"}: ${formatValue(part.filename ?? part.file ?? part.hash)}` });
    } else if (type !== "step-start" && type !== "step-finish") {
      const summary = part.message ?? part.title ?? part.name;
      if (summary != null) blocks.push({ type: "note", text: formatValue(summary) });
    }
  });
  // Stopping a reply is also reported as an error; the turn's own "Stopped." covers that.
  if (message.error?.message && message.error.type !== "aborted") blocks.push({ type: "note", text: `Error: ${message.error.message}` });
  return blocks;
}

function toChatMessage(message: Json, index: number): ChatMessage {
  const role = message.info?.role ?? message.type;
  return {
    id: String(message.info?.id ?? message.id ?? `message-${index}`),
    role: role === "user" ? "user" : "assistant",
    label: message.info?.agent ?? message.agent ?? undefined,
    time: message.info?.time?.created ?? message.time?.created ?? undefined,
    blocks: toBlocks(message),
  };
}

/** OpenCode's list also holds bookkeeping, such as model switches and the end of each turn; only what was said is shown. */
export function toChatMessages(raw: Json[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  raw.forEach((item, index) => {
    const kind = item.info?.role ?? item.type;
    const last = messages.at(-1);
    if (kind === "user" || kind === "assistant") messages.push(toChatMessage(item, index));
    else if (kind === "idle" && item.outcome === "interrupted" && last?.role === "assistant") last.blocks.push({ type: "note", text: "Stopped." });
  });
  return messages;
}

type Meta = { directory: string; agent?: string; model?: { id: string; providerID: string }; timer?: ReturnType<typeof setInterval>; open?: boolean; prompting?: boolean; sendFailed?: boolean; asked: number; shown: number };

export class OpenCodeProvider extends SessionStore implements Provider {
  readonly id = "opencode";
  readonly name = "OpenCode";
  private meta = new Map<string, Meta>();
  private connecting: Promise<void> | null = null;

  private request<T>(path: string, method = "GET", body?: unknown) {
    return invoke<T>("api_request", { path, method, body: body ?? null });
  }

  connect() {
    this.connecting ??= invoke<string>("ensure_server")
      .then(() => undefined)
      .catch((error) => {
        this.connecting = null;
        throw error;
      });
    return this.connecting;
  }

  async discoverProjects() {
    await this.connect();
    const result = await this.request<unknown>("/api/project");
    return (dataOf<Json[]>(result) ?? [])
      .map((project) => {
        const directory = String(project.canonical ?? project.directory ?? "");
        return { name: String(project.name ?? directory.split("/").filter(Boolean).at(-1) ?? directory), directory };
      })
      .filter((project) => project.directory);
  }

  private remember(session: Json, directory: string): SessionInfo {
    const id = String(session.id);
    const existing = this.meta.get(id);
    this.meta.set(id, { asked: 0, shown: 0, ...existing, directory, agent: session.agent ?? existing?.agent, model: session.model ?? existing?.model });
    return {
      id,
      title: session.title || "Untitled chat",
      directory,
      updated: session.time?.updated ?? session.time?.created ?? undefined,
    };
  }

  async listSessions(directory: string) {
    await this.connect();
    const response = await this.request<unknown>(`/api/session?directory=${encodeURIComponent(directory)}&limit=100&order=desc`);
    return (dataOf<Json[]>(response) ?? []).filter((session) => session.id).map((session) => this.remember(session, directory));
  }

  async createSession(directory: string) {
    await this.connect();
    const created = await this.request<unknown>("/api/session", "POST", { location: { directory }, title: "New chat" });
    const session = dataOf<Json>(created);
    if (!session?.id) throw new Error("OpenCode did not return the new chat.");
    return this.remember(session, directory);
  }

  private async refresh(sessionId: string) {
    const meta = this.metaFor(sessionId);
    const turn = ++meta.asked;
    // Asked first, so a turn that ends while the rest loads is seen as finished only once its last message is here.
    const active = dataOf<Json>(await this.request<unknown>("/api/session/active")) ?? {};
    // The server returns at most 200, so ask for the newest and put them back in order.
    const response = await this.request<unknown>(`/api/session/${encodeURIComponent(sessionId)}/message?limit=200&order=desc`);
    const newestFirst = (dataOf<Json[]>(response) ?? []).filter((message) => message.info || message.id);
    const incoming = toChatMessages([...newestFirst].reverse());
    const permissions = dataOf<Json[]>(await this.request<unknown>(`/api/session/${encodeURIComponent(sessionId)}/permission`)) ?? [];
    // A slower, older answer must not replace a newer one.
    if (turn <= meta.shown) return;
    meta.shown = turn;
    const busy = !!meta.prompting || sessionId in active;
    const lastTurn = newestFirst.find((message) => message.type === "idle" || message.type === "user");
    const failed = !busy && (!!meta.sendFailed || lastTurn?.outcome === "failed");
    this.update(sessionId, (state) => {
      const previous = new Map(state.messages.map((message) => [message.id, message]));
      const messages = incoming.map((message) => {
        const before = previous.get(message.id);
        return before && JSON.stringify(before) === JSON.stringify(message) ? before : message;
      });
      const same = messages.length === state.messages.length && messages.every((message, i) => message === state.messages[i]);
      const requests: PermissionRequest[] = permissions.map((permission) => ({
        id: String(permission.id),
        title: `${permission.action}`,
        detail: [permission.message, ...(permission.resources ?? [])].filter(Boolean).join("\n") || undefined,
        choices: [
          { id: "once", name: "Allow once", kind: "allow_once" },
          { id: "always", name: "Always allow", kind: "allow_always" },
          { id: "reject", name: "Reject", kind: "reject_once" },
        ],
      }));
      return { ...state, messages: same ? state.messages : messages, permissions: requests, busy, failed, loaded: true };
    });
    // A chat that is no longer on screen is followed only until its reply ends.
    if (!meta.open && !busy) this.stopPolling(meta);
  }

  private metaFor(sessionId: string, directory = ""): Meta {
    let meta = this.meta.get(sessionId);
    if (!meta) this.meta.set(sessionId, (meta = { directory, asked: 0, shown: 0 }));
    return meta;
  }

  private stopPolling(meta: Meta) {
    if (meta.timer) clearInterval(meta.timer);
    meta.timer = undefined;
  }

  private async loadOptions(sessionId: string, directory: string) {
    const location = `location%5Bdirectory%5D=${encodeURIComponent(directory)}`;
    const [agentResult, modelResult] = await Promise.all([
      this.request<unknown>(`/api/agent?${location}`),
      this.request<unknown>(`/api/model?${location}`),
    ]);
    const agents = (dataOf<Json[]>(agentResult) ?? []).filter((agent) => !agent.hidden && (agent.mode === "primary" || agent.mode === "all"));
    const models = (dataOf<Json[]>(modelResult) ?? []).filter((model) => model.enabled !== false);
    const meta = this.meta.get(sessionId);
    const options: ConfigOption[] = [];
    if (agents.length) {
      options.push({
        id: "agent",
        name: "Mode",
        value: meta?.agent ?? "",
        choices: agents.map((agent) => ({ value: String(agent.id), name: String(agent.name) })),
      });
    }
    if (models.length) {
      options.push({
        id: "model",
        name: "Model",
        value: meta?.model ? `${meta.model.providerID}/${meta.model.id}` : "",
        choices: models.map((model) => ({
          value: `${model.providerID}/${model.id}`,
          name: String(model.name),
          description: String(model.providerID),
        })),
      });
    }
    this.update(sessionId, (state) => ({ ...state, options }));
  }

  async openSession(directory: string, sessionId: string) {
    await this.connect();
    const meta = this.metaFor(sessionId, directory);
    meta.open = true;
    this.stopPolling(meta);
    await Promise.all([this.refresh(sessionId), this.loadOptions(sessionId, directory).catch(() => undefined)]);
    this.stopPolling(meta);
    meta.timer = setInterval(() => void this.refresh(sessionId).catch(() => undefined), 1800);
  }

  closeSession(sessionId: string) {
    const meta = this.metaFor(sessionId);
    meta.open = false;
    if (!this.getState(sessionId).busy) this.stopPolling(meta);
  }

  async deleteSession(sessionId: string) {
    await this.request(`/api/session/${encodeURIComponent(sessionId)}`, "DELETE");
    const meta = this.metaFor(sessionId);
    meta.open = false;
    this.stopPolling(meta);
  }

  async send(_directory: string, sessionId: string, text: string) {
    const meta = this.metaFor(sessionId);
    meta.prompting = true;
    meta.sendFailed = false;
    this.update(sessionId, (state) => ({ ...state, busy: true, failed: false }));
    try {
      // Answers once the message is queued; from then on `refresh` tells when the reply has ended.
      await this.request(`/api/session/${encodeURIComponent(sessionId)}/prompt`, "POST", { text });
    } catch (error) {
      meta.prompting = false;
      meta.sendFailed = true;
      this.update(sessionId, (state) => ({ ...state, busy: false, failed: true }));
      throw error;
    }
    meta.prompting = false;
    meta.shown = meta.asked; // answers asked for before the message was queued would say nothing is running
    // The message is on its way, so a failed look at the chat is not a failed send; polling tries again.
    await this.refresh(sessionId).catch(() => undefined);
  }

  readonly supportsCancel = true;

  async cancel(sessionId: string) {
    await this.request(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, "POST");
    await this.refresh(sessionId).catch(() => undefined);
  }

  async setOption(sessionId: string, optionId: string, value: string) {
    const meta = this.meta.get(sessionId);
    if (optionId === "agent") {
      await this.request(`/api/session/${encodeURIComponent(sessionId)}/agent`, "POST", { agent: value });
      if (meta) meta.agent = value;
    } else if (optionId === "model") {
      const [providerID, ...rest] = value.split("/");
      const id = rest.join("/");
      await this.request(`/api/session/${encodeURIComponent(sessionId)}/model`, "POST", { model: { id, providerID } });
      if (meta) meta.model = { id, providerID };
    }
    this.update(sessionId, (state) => ({
      ...state,
      options: state.options.map((option) => (option.id === optionId ? { ...option, value } : option)),
    }));
  }

  async respondPermission(sessionId: string, permissionId: string, choiceId: string) {
    await this.request(
      `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(permissionId)}/reply`,
      "POST",
      { decision: choiceId },
    );
    await this.refresh(sessionId);
  }
}
