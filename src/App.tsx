import { invoke } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";

type Project = {
  name: string;
  directory: string;
};

type Session = {
  id: string;
  title?: string;
  directory?: string;
  location?: { directory: string };
  time?: { created?: number; updated?: number; busy?: number };
  model?: { id: string; providerID: string };
  agent?: string;
};

type Agent = {
  id: string;
  name: string;
  mode?: string;
  hidden?: boolean;
};

type Model = {
  id: string;
  providerID: string;
  name: string;
  enabled?: boolean;
  variants?: { id: string; name?: string }[];
};

type PermissionRequest = {
  id: string;
  action: string;
  resources: string[];
  message?: string;
};

type Message = {
  info?: {
    id?: string;
    role?: string;
    time?: { created?: number };
    agent?: string;
  };
  id?: string;
  type?: string;
  time?: { created?: number };
  agent?: string;
  text?: string;
  content?: Record<string, unknown>[];
  parts?: Record<string, unknown>[];
};

type ToolCategory = "mode" | "model" | "permissions" | "instructions";

const categories: { id: ToolCategory; label: string }[] = [
  { id: "mode", label: "Mode" },
  { id: "model", label: "Model" },
  { id: "permissions", label: "Permissions" },
  { id: "instructions", label: "Project instructions" },
];

function dataOf<T>(value: unknown): T {
  if (Array.isArray(value)) return value as T;
  if (value && typeof value === "object" && "data" in value) {
    return (value as { data: T }).data;
  }
  return value as T;
}

function projectName(directory: string) {
  return directory.split("/").filter(Boolean).at(-1) || directory;
}

function encodeDirectory(directory: string) {
  return encodeURIComponent(directory);
}

function readableTime(timestamp?: number) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatValue(value: unknown) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function MessagePart({ part }: { part: Record<string, unknown> }) {
  const type = String(part.type ?? "activity");
  if (type === "text" && typeof part.text === "string") {
    const html = DOMPurify.sanitize(marked.parse(part.text) as string);
    return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  if (type === "tool") {
    const state = part.state as Record<string, unknown> | undefined;
    const title = String(part.tool ?? "Tool");
    const status = String(state?.status ?? "activity");
    const detail = state?.title ?? state?.output ?? state?.input;
    return (
      <details className="activity">
        <summary>{title} — {status}</summary>
        {detail != null && <pre>{formatValue(detail)}</pre>}
      </details>
    );
  }
  if (type === "reasoning") {
    return <p className="muted">Reasoning activity</p>;
  }
  if (type === "file" || type === "patch") {
    const name = part.filename ?? part.file ?? part.hash;
    return <p className="muted">{type === "file" ? "File" : "Change"}: {formatValue(name)}</p>;
  }
  if (type === "step-start" || type === "step-finish") return null;
  const summary = part.message ?? part.title ?? part.name;
  return summary == null ? null : <p className="muted">{formatValue(summary)}</p>;
}

export default function App() {
  const [serverReady, setServerReady] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedSession, setSelectedSession] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadedMessageSession, setLoadedMessageSession] = useState("");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [category, setCategory] = useState<ToolCategory>("mode");
  const [instructions, setInstructions] = useState("");
  const [instructionsDirty, setInstructionsDirty] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Starting OpenCode…");
  const [announcement, setAnnouncement] = useState("");

  const projectSelect = useRef<HTMLSelectElement>(null);
  const sessionSelect = useRef<HTMLSelectElement>(null);
  const conversationRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  const shouldFocusConversation = useRef(false);
  const lastAnnouncedMessage = useRef("");

  const request = useCallback(async <T,>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> => invoke<T>("api_request", { path, method, body: body ?? null }), []);

  const loadProjects = useCallback(async () => {
    const [remoteResult, savedResult] = await Promise.all([
      request<unknown>("/api/project"),
      invoke<Project[]>("list_saved_projects"),
    ]);
    const remote = dataOf<Record<string, unknown>[]>(remoteResult) ?? [];
    const merged = new Map<string, Project>();
    for (const project of remote) {
      const directory = String(project.canonical ?? project.directory ?? "");
      if (directory) {
        merged.set(directory, {
          name: String(project.name ?? projectName(directory)),
          directory,
        });
      }
    }
    for (const project of savedResult) {
      merged.set(project.directory, project);
    }
    const next = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
    setProjects(next);
    setSelectedProject((current) =>
      current && next.some((project) => project.directory === current)
        ? current
        : next[0]?.directory ?? "",
    );
  }, [request]);

  const loadSessions = useCallback(async (directory: string) => {
    if (!directory) {
      setSessions([]);
      setSelectedSession("");
      return;
    }
    const response = await request<unknown>(
      `/api/session?directory=${encodeDirectory(directory)}&limit=100&order=desc`,
    );
    const next = (dataOf<Session[]>(response) ?? []).filter((session) => session.id);
    setSessions(next);
    setSelectedSession((current) =>
      current && next.some((session) => session.id === current)
        ? current
        : next[0]?.id ?? "",
    );
  }, [request]);

  const loadMessages = useCallback(async (sessionId: string) => {
    const response = await request<unknown>(
      `/api/session/${encodeURIComponent(sessionId)}/message?limit=200&order=asc`,
    );
    const next = (dataOf<Message[]>(response) ?? []).filter((message) => message.info || message.id);
    setMessages(next);
    const latest = next.at(-1);
    const latestId = String(latest?.info?.id ?? "");
    if (
      latestId &&
      latestId !== lastAnnouncedMessage.current &&
      (latest?.info?.role ?? latest?.type) === "assistant" &&
      lastAnnouncedMessage.current
    ) {
      setAnnouncement("A new OpenCode response is available in the conversation.");
    }
    if (latestId) lastAnnouncedMessage.current = latestId;
  }, [request]);

  const loadToolData = useCallback(async (directory: string) => {
    if (!directory) return;
    const location = `location%5Bdirectory%5D=${encodeDirectory(directory)}`;
    const [agentResult, modelResult] = await Promise.all([
      request<unknown>(`/api/agent?${location}`),
      request<unknown>(`/api/model?${location}`),
    ]);
    setAgents(dataOf<Agent[]>(agentResult) ?? []);
    setModels((dataOf<Model[]>(modelResult) ?? []).filter((model) => model.enabled !== false));
  }, [request]);

  const loadPermissions = useCallback(async (sessionId: string) => {
    if (!sessionId) {
      setPermissions([]);
      return;
    }
    const response = await request<unknown>(
      `/api/session/${encodeURIComponent(sessionId)}/permission`,
    );
    setPermissions(dataOf<PermissionRequest[]>(response) ?? []);
  }, [request]);

  useEffect(() => {
    let active = true;
    invoke<string>("ensure_server")
      .then(async () => {
        if (!active) return;
        setServerReady(true);
        setStatus("OpenCode is connected.");
        await loadProjects();
      })
      .catch((error: unknown) => {
        if (active) setStatus(String(error));
      });
    return () => {
      active = false;
    };
  }, [loadProjects]);

  useEffect(() => {
    if (!serverReady || !selectedProject) return;
    let active = true;
    setStatus("Loading chats and project settings…");
    Promise.all([
      loadSessions(selectedProject),
      loadToolData(selectedProject),
      invoke<string>("read_project_instructions", { directory: selectedProject }).then((text) => {
        if (active) {
          setInstructions(text);
          setInstructionsDirty(false);
        }
      }),
    ])
      .then(() => active && setStatus("Project ready."))
      .catch((error: unknown) => active && setStatus(String(error)));
    return () => {
      active = false;
    };
  }, [serverReady, selectedProject, loadSessions, loadToolData]);

  useEffect(() => {
    setMessages([]);
    setLoadedMessageSession("");
    setPermissions([]);
    lastAnnouncedMessage.current = "";
    shouldFocusConversation.current = true;
    if (!selectedSession) return;
    let active = true;
    const refresh = async () => {
      try {
        await Promise.all([loadMessages(selectedSession), loadPermissions(selectedSession)]);
        if (active) setLoadedMessageSession(selectedSession);
      } catch (error) {
        if (active) setStatus(String(error));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1800);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedSession, loadMessages, loadPermissions]);

  useEffect(() => {
    if (!shouldFocusConversation.current || loadedMessageSession !== selectedSession) return;
    const target = conversationRef.current?.querySelector<HTMLElement>(".message:last-child h3");
    if (target) {
      target.focus();
      target.scrollIntoView({ block: "start" });
      shouldFocusConversation.current = false;
    } else if (selectedSession) {
      conversationRef.current?.focus();
      shouldFocusConversation.current = false;
    }
  }, [messages, selectedSession, loadedMessageSession]);

  useEffect(() => {
    let rightOptionDown = false;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.code === "AltRight" || (event.key === "Alt" && event.location === 2)) {
        rightOptionDown = true;
        return;
      }
      if (rightOptionDown && event.altKey && /^Digit[1-5]$/.test(event.code)) {
        event.preventDefault();
        event.stopPropagation();
        const key = Number(event.code.slice(-1));
        if (key === 1) projectSelect.current?.focus();
        if (key === 2) sessionSelect.current?.focus();
        if (key === 3) {
          const latest = conversationRef.current?.querySelector<HTMLElement>(".message:last-child h3");
          (latest ?? conversationRef.current)?.focus();
          (latest ?? conversationRef.current)?.scrollIntoView({ block: "start" });
        }
        if (key === 4) composerRef.current?.focus();
        if (key === 5) {
          toolsRef.current
            ?.querySelector<HTMLElement>(`[role="tab"][data-category="${category}"]`)
            ?.focus();
        }
      }
    };
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (event.code === "AltRight" || (event.key === "Alt" && event.location === 2)) {
        rightOptionDown = false;
      }
    };
    const onBlur = () => {
      rightOptionDown = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [category]);

  const activeSession = sessions.find((session) => session.id === selectedSession);

  async function addProject() {
    try {
      const directory = await invoke<string | null>("select_folder");
      if (!directory) return;
      const saved = await invoke<Project>("save_project", { directory });
      setProjects((current) =>
        [...current.filter((project) => project.directory !== saved.directory), saved].sort(
          (a, b) => a.name.localeCompare(b.name),
        ),
      );
      setSelectedProject(saved.directory);
      setStatus("Project folder saved. Creating its first chat…");
      const created = await request<unknown>("/api/session", "POST", {
        location: { directory: saved.directory },
        title: "New chat",
      });
      const session = dataOf<Session>(created);
      if (session?.id) {
        setSessions((current) => [session, ...current]);
        setSelectedSession(session.id);
        setStatus(`${saved.name} added. Its first chat is ready.`);
      } else {
        setStatus(`${saved.name} saved as a project, but OpenCode did not return a chat.`);
      }
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function createChat() {
    if (!selectedProject) return;
    setBusy(true);
    try {
      const created = await request<unknown>("/api/session", "POST", {
        location: { directory: selectedProject },
        title: "New chat",
      });
      const session = dataOf<Session>(created);
      if (!session?.id) throw new Error("OpenCode did not return the new chat.");
      setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
      setSelectedSession(session.id);
      setStatus("New chat created.");
    } catch (error) {
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !selectedSession || busy) return;
    setBusy(true);
    try {
      await request(
        `/api/session/${encodeURIComponent(selectedSession)}/prompt`,
        "POST",
        { text },
      );
      setDraft("");
      setAnnouncement("Message sent. OpenCode is working.");
      setStatus("Message sent. Waiting for OpenCode…");
      await loadMessages(selectedSession);
    } catch (error) {
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function changeAgent(agentId: string) {
    if (!selectedSession) return;
    try {
      await request(`/api/session/${encodeURIComponent(selectedSession)}/agent`, "POST", {
        agent: agentId,
      });
      setSessions((current) =>
        current.map((session) =>
          session.id === selectedSession ? { ...session, agent: agentId } : session,
        ),
      );
      setStatus(`Mode changed to ${agents.find((agent) => agent.id === agentId)?.name ?? agentId}.`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function changeModel(model: Model) {
    if (!selectedSession) return;
    try {
      await request(`/api/session/${encodeURIComponent(selectedSession)}/model`, "POST", {
        model: { id: model.id, providerID: model.providerID },
      });
      setSessions((current) =>
        current.map((session) =>
          session.id === selectedSession
            ? { ...session, model: { id: model.id, providerID: model.providerID } }
            : session,
        ),
      );
      setStatus(`Model changed to ${model.name}.`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function respondToPermission(permission: PermissionRequest, decision: "once" | "always" | "reject") {
    if (!selectedSession) return;
    try {
      await request(
        `/api/session/${encodeURIComponent(selectedSession)}/permission/${encodeURIComponent(permission.id)}/reply`,
        "POST",
        { decision },
      );
      setStatus(`Permission ${decision === "reject" ? "rejected" : `approved ${decision === "always" ? "always" : "once"}`}.`);
      await loadPermissions(selectedSession);
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function saveInstructions() {
    if (!selectedProject) return;
    try {
      await invoke("write_project_instructions", {
        directory: selectedProject,
        contents: instructions,
      });
      setInstructionsDirty(false);
      setStatus("Project instructions saved to AGENTS.md.");
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function retryConnection() {
    setStatus("Connecting to OpenCode…");
    try {
      await invoke<string>("ensure_server");
      setServerReady(true);
      await loadProjects();
      setStatus("OpenCode is connected.");
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function refreshProjects() {
    try {
      await loadProjects();
      setStatus("Project list refreshed.");
    } catch (error) {
      setStatus(String(error));
    }
  }

  function chooseCategory(next: ToolCategory) {
    setCategory(next);
    window.requestAnimationFrame(() => {
      toolsRef.current
        ?.querySelector<HTMLElement>(`[role="tab"][data-category="${next}"]`)
        ?.focus();
    });
  }

  function onToolsKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      toolsButtonRef.current?.focus();
      return;
    }
    const target = event.target as HTMLElement;
    const editingText = ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !editingText
    ) {
      event.preventDefault();
      const currentIndex = categories.findIndex((item) => item.id === category);
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const next = categories[(currentIndex + delta + categories.length) % categories.length];
      chooseCategory(next.id);
      return;
    }
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
    ) {
      const items = [...(toolsRef.current?.querySelectorAll<HTMLElement>(
        '[role="tabpanel"] button:not(:disabled), [role="tabpanel"] textarea:not(:disabled)',
      ) ?? [])];
      const current = items.indexOf(target);
      if (items.length && current !== -1) {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        items[(current + delta + items.length) % items.length].focus();
      }
    }
  }

  const visibleAgents = agents.filter(
    (agent) => !agent.hidden && (agent.mode === "primary" || agent.mode === "all"),
  );
  const currentAgent = activeSession?.agent ?? "";
  const currentModel = activeSession?.model;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>OpenCode Accessible</h1>
          <p>Local OpenCode, with keyboard and screen-reader-friendly controls</p>
        </div>
        <p className="connection" aria-label="OpenCode connection status">
          <span className={serverReady ? "status-dot connected" : "status-dot"} aria-hidden="true" />
          {serverReady ? "Connected" : "Connecting"}
        </p>
        {!serverReady && (
          <button type="button" className="secondary-button" onClick={() => void retryConnection()}>
            Retry connection
          </button>
        )}
      </header>

      <p className="shortcut-help">
        Right Option + 1–5 moves to Projects, Chats, Conversation, Message, and Tools.
      </p>

      <div className="workspace">
        <aside className="sidebar" aria-label="Project and chat navigation">
          <section aria-labelledby="projects-heading">
            <div className="section-title">
              <h2 id="projects-heading">1. Projects</h2>
              <button type="button" className="secondary-button" onClick={addProject}>
                Add folder…
              </button>
            </div>
            <label className="visually-hidden" htmlFor="project-list">Projects</label>
            <select
              ref={projectSelect}
              id="project-list"
              size={Math.max(3, Math.min(7, projects.length || 3))}
              value={selectedProject}
              onChange={(event) => setSelectedProject(event.target.value)}
              aria-describedby="project-help"
            >
              {projects.length === 0 && <option value="">No projects yet</option>}
              {projects.map((project) => (
                <option
                  key={project.directory}
                  value={project.directory}
                  aria-label={`${project.name}, ${project.directory}`}
                >
                  {project.name}
                </option>
              ))}
            </select>
            <p id="project-help" className="help-text">
              Add a folder to save it in this app and create its first OpenCode chat.
            </p>
          </section>

          <section aria-labelledby="chats-heading" className="chat-navigation">
            <div className="section-title">
              <h2 id="chats-heading">2. Chats</h2>
              <button
                type="button"
                className="secondary-button"
                onClick={createChat}
                disabled={!selectedProject || !serverReady || busy}
              >
                New chat
              </button>
            </div>
            <label className="visually-hidden" htmlFor="chat-list">Chats in this project</label>
            <select
              ref={sessionSelect}
              id="chat-list"
              size={Math.max(5, Math.min(10, sessions.length || 5))}
              value={selectedSession}
              onChange={(event) => setSelectedSession(event.target.value)}
              disabled={!sessions.length}
            >
              {sessions.length === 0 && <option value="">No chats in this project</option>}
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.title || "Untitled chat"}{session.time?.updated ? ` — ${readableTime(session.time.updated)}` : ""}
                </option>
              ))}
            </select>
          </section>
          <p className="help-text navigation-tip">
            Use Right Option + 1 or 2 to focus either list. Use arrow keys to choose.
          </p>
        </aside>

        <div className="main-column">
          <section
            className="conversation-panel"
            aria-labelledby="conversation-heading"
            ref={conversationRef}
            tabIndex={-1}
          >
            <div className="conversation-header">
              <div>
                <h2 id="conversation-heading">3. Conversation</h2>
                <p className="help-text">
                  {activeSession?.title ?? (selectedSession ? "OpenCode chat" : "Choose or create a chat")}
                </p>
              </div>
              <button type="button" className="secondary-button" onClick={() => void refreshProjects()}>
                Refresh projects
              </button>
            </div>
            <div className="conversation-content" aria-label="Conversation messages">
              {!selectedSession && (
                <p className="empty-state">
                  Choose a project and chat, or create a new chat to begin.
                </p>
              )}
              {selectedSession && messages.length === 0 && (
                <p className="empty-state">This chat is empty. Write a message below to start.</p>
              )}
              {messages.map((message, index) => {
                const messageType = message.info?.role ?? message.type;
                const role = messageType === "user" ? "You" : "OpenCode";
                const timestamp = readableTime(message.info?.time?.created ?? message.time?.created);
                const key = message.info?.id ?? message.id ?? `message-${index}`;
                const parts = message.parts ?? message.content ?? [];
                return (
                  <article className={`message ${messageType === "user" ? "user-message" : "assistant-message"}`} key={key}>
                    <h3 tabIndex={-1}>
                      {role}{message.info?.agent ?? message.agent ? ` — ${message.info?.agent ?? message.agent}` : ""}
                      {timestamp && <span className="message-time">, {timestamp}</span>}
                    </h3>
                    <div className="message-body">
                      {message.text && <MessagePart part={{ type: "text", text: message.text }} />}
                      {parts.map((part, partIndex) => (
                        <MessagePart key={String(part.id ?? partIndex)} part={part} />
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <form className="composer" onSubmit={(event) => void sendMessage(event)}>
            <label htmlFor="message-draft">
              <span className="composer-heading">4. Message</span>
              <span className="help-text">Enter sends. Shift + Enter adds a new line.</span>
            </label>
            <textarea
              ref={composerRef}
              id="message-draft"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="Write a message to OpenCode…"
              rows={3}
              disabled={!selectedSession || !serverReady}
            />
            <div className="composer-actions">
              <span className="help-text">Your OpenCode permission rules remain in effect.</span>
              <button type="submit" disabled={!selectedSession || !draft.trim() || busy}>
                {busy ? "Working…" : "Send message"}
              </button>
            </div>
          </form>

          <section className="tools-panel" aria-labelledby="tools-heading" ref={toolsRef} onKeyDown={onToolsKeyDown}>
            <div className="tools-header">
              <h2 id="tools-heading">
                <button ref={toolsButtonRef} type="button" className="tools-toggle" onClick={() => chooseCategory(category)}>
                  5. Tools and settings
                </button>
              </h2>
              <p className="help-text">Left/right changes category; up/down moves between actions; Enter activates; Escape returns here.</p>
            </div>
            <div className="tool-tabs" role="tablist" aria-label="Tools categories">
              {categories.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  id={`tab-${item.id}`}
                  aria-selected={category === item.id}
                  aria-controls={`panel-${item.id}`}
                  tabIndex={category === item.id ? 0 : -1}
                  data-category={item.id}
                  onClick={() => setCategory(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <section
              id={`panel-${category}`}
              role="tabpanel"
              aria-labelledby={`tab-${category}`}
              tabIndex={-1}
              className="tool-content"
            >
              {category === "mode" && (
                <div className="choice-list" aria-label="Available modes">
                  {visibleAgents.length === 0 && <p className="help-text">No modes are available for this project.</p>}
                  {visibleAgents.map((agent) => (
                    <button
                      type="button"
                      key={agent.id}
                      className="choice-button"
                      aria-pressed={currentAgent === agent.id}
                      disabled={!selectedSession}
                      onClick={() => void changeAgent(agent.id)}
                    >
                      <span>{agent.name}</span>
                      {currentAgent === agent.id && <span className="selected-label">Current</span>}
                    </button>
                  ))}
                </div>
              )}
              {category === "model" && (
                <div className="choice-list" aria-label="Available models">
                  {models.length === 0 && <p className="help-text">No models are available. Check your OpenCode provider setup.</p>}
                  {models.map((model) => {
                    const selected = currentModel?.id === model.id && currentModel.providerID === model.providerID;
                    return (
                      <button
                        type="button"
                        key={`${model.providerID}/${model.id}`}
                        className="choice-button"
                        aria-pressed={selected}
                        disabled={!selectedSession}
                        onClick={() => void changeModel(model)}
                      >
                        <span>{model.name}</span>
                        <span className="help-text">{model.providerID}{selected ? " — Current" : ""}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {category === "permissions" && (
                <div className="permission-list" aria-label="OpenCode permission requests">
                  {!selectedSession && <p className="help-text">Choose a chat to see its pending requests.</p>}
                  {selectedSession && permissions.length === 0 && (
                    <p className="help-text">No pending permission requests. OpenCode will ask before protected actions.</p>
                  )}
                  {permissions.map((permission) => (
                    <article className="permission-card" key={permission.id}>
                      <h3>Permission needed: {permission.action}</h3>
                      {permission.message && <p>{permission.message}</p>}
                      <ul>{permission.resources.map((resource) => <li key={resource}>{resource}</li>)}</ul>
                      <div className="permission-actions">
                        <button type="button" onClick={() => void respondToPermission(permission, "once")}>Allow once</button>
                        <button type="button" className="secondary-button" onClick={() => void respondToPermission(permission, "always")}>Always allow</button>
                        <button type="button" className="danger-button" onClick={() => void respondToPermission(permission, "reject")}>Reject</button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
              {category === "instructions" && (
                <div className="instructions-editor">
                  <p className="help-text">
                    These instructions are saved only in the selected project’s <code>AGENTS.md</code>.
                    They are not written to your global OpenCode configuration.
                  </p>
                  <label htmlFor="project-instructions">Project-specific OpenCode instructions</label>
                  <textarea
                    id="project-instructions"
                    value={instructions}
                    onChange={(event) => {
                      setInstructions(event.target.value);
                      setInstructionsDirty(true);
                    }}
                    rows={5}
                    disabled={!selectedProject}
                  />
                  <button type="button" onClick={() => void saveInstructions()} disabled={!selectedProject || !instructionsDirty}>
                    Save AGENTS.md
                  </button>
                </div>
              )}
            </section>
          </section>
        </div>
      </div>

      <footer className="statusbar">
        <p role="status" aria-live="polite">{status}</p>
        <p className="visually-hidden" aria-live="polite">{announcement}</p>
      </footer>
    </main>
  );
}
