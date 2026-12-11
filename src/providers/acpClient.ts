import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

type Pending = { resolve: (value: Json) => void; reject: (error: Error) => void };

type LinePayload = { id: string; generation: number; line: string };
type ExitPayload = { id: string; generation: number; code: number | null };

export class AcpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

/** Minimal JSON-RPC 2.0 client for an Agent Client Protocol agent running as a child process. */
export class AcpClient {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private generation = 0;
  private starting: Promise<Json> | null = null;
  private listening: Promise<void> | null = null;
  stderr: string[] = [];
  initializeResult: Json = null;

  onNotification: (method: string, params: Json) => void = () => {};
  onRequest: (method: string, params: Json) => Promise<Json> = async (method) => {
    throw new AcpError(`Method not supported: ${method}`, -32601);
  };
  onExit: () => void = () => {};

  constructor(
    readonly agentId: string,
    readonly command: string,
    readonly args: string[],
  ) {}

  private listenOnce() {
    this.listening ??= (async () => {
      await listen<LinePayload>("agent-line", (event) => {
        if (event.payload.id !== this.agentId) return;
        if (this.generation && event.payload.generation !== this.generation) return;
        this.handleLine(event.payload.line);
      });
      await listen<LinePayload>("agent-stderr", (event) => {
        if (event.payload.id !== this.agentId) return;
        this.stderr = [...this.stderr.slice(-30), event.payload.line];
      });
      await listen<ExitPayload>("agent-exit", (event) => {
        if (event.payload.id !== this.agentId) return;
        if (this.generation && event.payload.generation !== this.generation) return;
        this.handleExit();
      });
    })();
    return this.listening;
  }

  start(): Promise<Json> {
    this.starting ??= this.begin().catch((error) => {
      this.starting = null;
      throw error;
    });
    return this.starting;
  }

  private async begin() {
    await this.listenOnce();
    this.generation = await invoke<number>("agent_start", {
      id: this.agentId,
      command: this.command,
      args: this.args,
      cwd: null,
    });
    this.initializeResult = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "accessible-agent-chat", title: "Accessible Agent Chat", version: "0.1.0" },
    });
    return this.initializeResult;
  }

  async stop() {
    this.starting = null;
    this.generation = 0;
    await invoke("agent_stop", { id: this.agentId });
    this.rejectAll(new AcpError("The agent was stopped."));
  }

  private handleExit() {
    this.starting = null;
    this.generation = 0;
    const detail = this.stderr.at(-1);
    this.rejectAll(new AcpError(`The agent stopped unexpectedly.${detail ? ` ${detail}` : ""}`));
    this.onExit();
  }

  private rejectAll(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  request(method: string, params?: Json): Promise<Json> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params }).catch((error) => {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  notify(method: string, params?: Json) {
    return this.write({ jsonrpc: "2.0", method, params });
  }

  private write(message: Json) {
    return invoke("agent_send", { id: this.agentId, line: JSON.stringify(message) });
  }

  private handleLine(line: string) {
    if (!line.trim()) return;
    let message: Json;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const hasId = message.id !== undefined && message.id !== null;
    if (message.method && hasId) {
      void this.answerRequest(message);
    } else if (message.method) {
      this.onNotification(message.method, message.params);
    } else if (hasId) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new AcpError(message.error.message ?? "The agent returned an error.", message.error.code));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  private async answerRequest(message: Json) {
    try {
      const result = await this.onRequest(message.method, message.params);
      await this.write({ jsonrpc: "2.0", id: message.id, result: result ?? null });
    } catch (error) {
      const code = error instanceof AcpError && error.code ? error.code : -32603;
      const text = error instanceof Error ? error.message : String(error);
      await this.write({ jsonrpc: "2.0", id: message.id, error: { code, message: text } }).catch(() => {});
    }
  }
}
