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
      const detail = state?.title ?? state?.output ?? state?.input;
      blocks.push({
        type: "tool",
        id: String(part.id ?? part.callID ?? index),
        title: String(part.tool ?? "Tool"),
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

type Meta = { directory: string; agent?: string; model?: { id: string; providerID: string }; timer?: ReturnType<typeof setInterval> };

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
    this.meta.set(id, { ...existing, directory, agent: session.agent ?? existing?.agent, model: session.model ?? existing?.model });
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
    const response = await this.request<unknown>(`/api/session/${encodeURIComponent(sessionId)}/message?limit=200&order=asc`);
    const incoming = (dataOf<Json[]>(response) ?? []).filter((message) => message.info || message.id).map(toChatMessage);
    const permissions = dataOf<Json[]>(await this.request<unknown>(`/api/session/${encodeURIComponent(sessionId)}/permission`)) ?? [];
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
      return { ...state, messages: same ? state.messages : messages, permissions: requests, loaded: true };
    });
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
    const meta = this.meta.get(sessionId) ?? { directory };
    this.meta.set(sessionId, meta);
    if (meta.timer) clearInterval(meta.timer);
    await Promise.all([this.refresh(sessionId), this.loadOptions(sessionId, directory).catch(() => undefined)]);
    meta.timer = setInterval(() => void this.refresh(sessionId).catch(() => undefined), 1800);
  }

  closeSession(sessionId: string) {
    const meta = this.meta.get(sessionId);
    if (meta?.timer) clearInterval(meta.timer);
    if (meta) meta.timer = undefined;
  }

  async deleteSession(sessionId: string) {
    await this.request(`/api/session/${encodeURIComponent(sessionId)}`, "DELETE");
  }

  async send(_directory: string, sessionId: string, text: string) {
    this.update(sessionId, (state) => ({ ...state, busy: true, failed: false }));
    try {
      await this.request(`/api/session/${encodeURIComponent(sessionId)}/prompt`, "POST", { text });
      await this.refresh(sessionId);
    } catch (error) {
      this.update(sessionId, (state) => ({ ...state, failed: true }));
      throw error;
    } finally {
      this.update(sessionId, (state) => ({ ...state, busy: false }));
    }
  }

  readonly supportsCancel = false;

  async cancel() {}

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
