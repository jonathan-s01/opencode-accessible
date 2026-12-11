import type { SessionState } from "./types";
import { emptySessionState } from "./types";

/** Per-session state with change notifications batched so streaming does not re-render on every chunk. */
export class SessionStore {
  private states = new Map<string, SessionState>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  getState(sessionId: string): SessionState {
    return this.states.get(sessionId) ?? emptySessionState;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  protected update(sessionId: string, change: (state: SessionState) => SessionState) {
    this.states.set(sessionId, change(this.getState(sessionId)));
    this.schedule();
  }

  protected hasState(sessionId: string) {
    return this.states.has(sessionId);
  }

  protected schedule() {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.listeners.forEach((listener) => listener());
    }, 50);
  }
}
