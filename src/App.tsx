import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { Transcript } from "./Transcript";
import type { TranscriptHandle } from "./Transcript";
import { AcpProvider, copilotAgent } from "./providers/acp";
import { OpenCodeProvider } from "./providers/opencode";
import { defaultSettings, emptySessionState } from "./providers/types";
import type { Project, Provider, SessionInfo, Settings } from "./providers/types";

const regionCount = 6;

function projectKey(project: { provider: string; directory: string }) {
  return `${project.provider}|${project.directory}`;
}

function readableTime(timestamp?: number) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function sortProjects(projects: Project[]) {
  return [...projects].sort((a, b) => a.name.localeCompare(b.name) || a.provider.localeCompare(b.provider));
}

const noop = () => undefined;

export default function App() {
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const providers = useMemo<Record<string, Provider>>(
    () => ({
      copilot: new AcpProvider(copilotAgent, () => settingsRef.current.autoApprove),
      opencode: new OpenCodeProvider(),
    }),
    [],
  );
  const providerList = Object.values(providers);

  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState("");
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [selectedSession, setSelectedSession] = useState("");
  const [newFolderProvider, setNewFolderProvider] = useState("copilot");
  const [category, setCategory] = useState("");
  const [instructions, setInstructions] = useState("");
  const [instructionsDirty, setInstructionsDirty] = useState(false);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("Starting…");
  const [announcement, setAnnouncement] = useState("");

  const project = projects.find((item) => projectKey(item) === selectedProject);
  const provider = project ? providers[project.provider] : undefined;
  const directory = project?.directory ?? "";

  const subscribe = useCallback((listener: () => void) => provider?.subscribe(listener) ?? noop, [provider]);
  const state = useSyncExternalStore(subscribe, () =>
    provider && selectedSession ? provider.getState(selectedSession) : emptySessionState,
  );

  const projectSelect = useRef<HTMLSelectElement>(null);
  const sessionSelect = useRef<HTMLSelectElement>(null);
  const transcriptRef = useRef<TranscriptHandle>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  const settingsRegionRef = useRef<HTMLElement>(null);
  const focusWhenLoaded = useRef("");

  const categories = useMemo(
    () => [
      ...state.options.map((option) => ({ id: `option:${option.id}`, label: option.name })),
      { id: "commands", label: "Commands" },
      { id: "permissions", label: state.permissions.length ? `Permission requests (${state.permissions.length})` : "Permission requests" },
      { id: "instructions", label: "Project instructions" },
    ],
    [state.options, state.permissions.length],
  );
  const activeCategory = categories.some((item) => item.id === category) ? category : categories[0].id;

  useEffect(() => {
    let active = true;
    invoke<Partial<Settings>>("load_settings")
      .then((saved) => active && setSettings({ ...defaultSettings, ...saved }))
      .catch(() => undefined);
    (async () => {
      const saved = (await invoke<Project[]>("list_saved_projects").catch(() => [])) as Project[];
      if (!active) return;
      setProjects(sortProjects(saved));
      setSelectedProject((current) => current || (saved[0] ? projectKey(saved[0]) : ""));
      setStatus(saved.length ? "Ready." : "Ready. Add a folder to begin.");
      if (await invoke<boolean>("agent_available", { command: "opencode" }).catch(() => false)) {
        providers.opencode
          .discoverProjects?.()
          .then((found) => {
            if (!active) return;
            setProjects((current) => {
              const map = new Map(current.map((item) => [projectKey(item), item]));
              for (const item of found) {
                const entry = { ...item, provider: "opencode" };
                if (!map.has(projectKey(entry))) map.set(projectKey(entry), entry);
              }
              return sortProjects([...map.values()]);
            });
          })
          .catch(() => undefined);
      }
    })();
    return () => {
      active = false;
    };
  }, [providers]);

  useEffect(() => {
    if (!provider || !directory) {
      setSessions([]);
      setSelectedSession("");
      return;
    }
    let active = true;
    setStatus(`Loading chats from ${provider.name}…`);
    provider
      .listSessions(directory)
      .then((next) => {
        if (!active) return;
        setSessions(next);
        setSelectedSession((current) => (next.some((item) => item.id === current) ? current : next[0]?.id ?? ""));
        setStatus(`${next.length} ${next.length === 1 ? "chat" : "chats"}.`);
      })
      .catch((error: unknown) => active && setStatus(String(error)));
    invoke<string>("read_project_instructions", { directory })
      .then((text) => {
        if (active) {
          setInstructions(text);
          setInstructionsDirty(false);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [provider, directory]);

  useEffect(() => {
    if (!provider || !directory || !selectedSession) return;
    let active = true;
    provider.openSession(directory, selectedSession).catch((error: unknown) => active && setStatus(String(error)));
    return () => {
      active = false;
      provider.closeSession(selectedSession);
    };
  }, [provider, directory, selectedSession]);

  useEffect(() => {
    if (state.loaded && focusWhenLoaded.current === selectedSession) {
      focusWhenLoaded.current = "";
      transcriptRef.current?.focusLatest();
    }
  }, [state.loaded, selectedSession]);

  const wasBusy = useRef(false);
  useEffect(() => {
    if (state.busy !== wasBusy.current) {
      setAnnouncement(state.busy ? "Reply started." : "Reply done.");
      wasBusy.current = state.busy;
    }
  }, [state.busy]);

  const lastPermissionCount = useRef(0);
  useEffect(() => {
    if (state.permissions.length > lastPermissionCount.current) {
      setAnnouncement(`Permission needed: ${state.permissions.at(-1)?.title}. Open Tools, Permission requests to answer.`);
    }
    lastPermissionCount.current = state.permissions.length;
  }, [state.permissions]);

  const stop = useCallback(() => {
    if (provider && selectedSession && state.busy && provider.supportsCancel) {
      void provider.cancel(selectedSession);
      setStatus("Stopping…");
    }
  }, [provider, selectedSession, state.busy]);

  useEffect(() => {
    let rightOptionDown = false;
    const isRightOption = (event: globalThis.KeyboardEvent) =>
      event.code === "AltRight" || (event.key === "Alt" && event.location === 2);
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isRightOption(event)) {
        rightOptionDown = true;
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.code === "Period") {
        event.preventDefault();
        stop();
        return;
      }
      const match = /^Digit([1-9])$/.exec(event.code);
      if (!rightOptionDown || !event.altKey || !match || Number(match[1]) > regionCount) return;
      event.preventDefault();
      event.stopPropagation();
      switch (Number(match[1])) {
        case 1:
          projectSelect.current?.focus();
          break;
        case 2:
          sessionSelect.current?.focus();
          break;
        case 3:
          transcriptRef.current?.focusLatest();
          break;
        case 4:
          composerRef.current?.focus();
          break;
        case 5:
          toolsRef.current?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')?.focus();
          break;
        case 6:
          settingsRegionRef.current?.querySelector<HTMLElement>("input")?.focus();
          break;
      }
    };
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (isRightOption(event)) rightOptionDown = false;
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
  }, [stop]);

  function changeSettings(change: Partial<Settings>) {
    const next = { ...settings, ...change };
    setSettings(next);
    invoke("save_settings", { settings: next }).catch((error: unknown) => setStatus(String(error)));
  }

  function addSession(session: SessionInfo) {
    focusWhenLoaded.current = session.id;
    setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
    setSelectedSession(session.id);
  }

  async function addProject() {
    try {
      const picked = await invoke<string | null>("select_folder");
      if (!picked) return;
      const saved = await invoke<Project>("save_project", { directory: picked, provider: newFolderProvider });
      const target = providers[saved.provider];
      setProjects((current) => sortProjects([...current.filter((item) => projectKey(item) !== projectKey(saved)), saved]));
      setSelectedProject(projectKey(saved));
      setStatus(`${saved.name} added. Creating its first chat…`);
      await target.connect();
      addSession(await target.createSession(saved.directory));
      setStatus(`${saved.name} added with its first chat.`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function createChat() {
    if (!provider || !directory) return;
    try {
      addSession(await provider.createSession(directory));
      setStatus("New chat created.");
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !provider || !selectedSession || state.busy) return;
    setDraft("");
    try {
      await provider.send(directory, selectedSession, text);
    } catch (error) {
      setDraft((current) => current || text);
      setStatus(String(error));
    }
  }

  async function chooseOption(optionId: string, value: string, name: string) {
    if (!provider || !selectedSession) return;
    try {
      await provider.setOption(selectedSession, optionId, value);
      setStatus(`${name} selected.`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function answerPermission(permissionId: string, choiceId: string, name: string) {
    if (!provider || !selectedSession) return;
    try {
      await provider.respondPermission(selectedSession, permissionId, choiceId);
      setStatus(`${name}.`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  function insertCommand(name: string) {
    setDraft((current) => (current.trim() ? current : `/${name} `));
    composerRef.current?.focus();
  }

  async function saveInstructions() {
    if (!directory) return;
    try {
      await invoke("write_project_instructions", { directory, contents: instructions });
      setInstructionsDirty(false);
      setStatus("Project instructions saved to AGENTS.md.");
    } catch (error) {
      setStatus(String(error));
    }
  }

  function chooseCategory(next: string) {
    setCategory(next);
    window.requestAnimationFrame(() => {
      toolsRef.current?.querySelector<HTMLElement>(`[role="tab"][data-category="${CSS.escape(next)}"]`)?.focus();
    });
  }

  function onToolsKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      toolsButtonRef.current?.focus();
      return;
    }
    const target = event.target as HTMLElement;
    const editing = ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !editing) {
      event.preventDefault();
      const index = categories.findIndex((item) => item.id === activeCategory);
      const delta = event.key === "ArrowRight" ? 1 : -1;
      chooseCategory(categories[(index + delta + categories.length) % categories.length].id);
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !editing) {
      const items = [
        ...(toolsRef.current?.querySelectorAll<HTMLElement>(
          '[role="tabpanel"] button:not(:disabled), [role="tabpanel"] textarea:not(:disabled)',
        ) ?? []),
      ];
      const current = items.indexOf(target);
      if (items.length && current !== -1) {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        items[(current + delta + items.length) % items.length].focus();
      }
    }
  }

  const providerName = provider?.name ?? "Agent";
  const activeOption = state.options.find((option) => `option:${option.id}` === activeCategory);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>Accessible Agent Chat</h1>
          <p>GitHub Copilot and OpenCode, with keyboard and screen-reader-friendly controls</p>
        </div>
      </header>

      <p className="shortcut-help">
        Right Option + 1–6 moves to Projects, Chats, Conversation, Message, Tools, and Settings. Command or Control + Period stops a running reply.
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
            <label htmlFor="new-folder-provider" className="help-text">Agent for new folders</label>
            <select
              id="new-folder-provider"
              value={newFolderProvider}
              onChange={(event) => setNewFolderProvider(event.target.value)}
            >
              {providerList.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
            <label className="visually-hidden" htmlFor="project-list">Projects</label>
            <select
              ref={projectSelect}
              id="project-list"
              size={Math.max(3, Math.min(7, projects.length || 3))}
              value={selectedProject}
              onChange={(event) => setSelectedProject(event.target.value)}
            >
              {projects.length === 0 && <option value="">No projects yet</option>}
              {projects.map((item) => (
                <option key={projectKey(item)} value={projectKey(item)} aria-label={`${item.name}, ${providers[item.provider]?.name ?? item.provider}, ${item.directory}`}>
                  {item.name} — {providers[item.provider]?.name ?? item.provider}
                </option>
              ))}
            </select>
          </section>

          <section aria-labelledby="chats-heading" className="chat-navigation">
            <div className="section-title">
              <h2 id="chats-heading">2. Chats</h2>
              <button type="button" className="secondary-button" onClick={createChat} disabled={!project}>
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
              onKeyDown={(event) => {
                if (event.key === "Enter" && selectedSession) {
                  event.preventDefault();
                  if (state.loaded) transcriptRef.current?.focusLatest();
                  else focusWhenLoaded.current = selectedSession;
                }
              }}
              disabled={!sessions.length}
            >
              {sessions.length === 0 && <option value="">No chats in this project</option>}
              {sessions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}{item.updated ? ` — ${readableTime(item.updated)}` : ""}
                </option>
              ))}
            </select>
            <p className="help-text">Arrow keys choose a chat. Enter opens it in the conversation.</p>
          </section>
        </aside>

        <div className="main-column">
          <section className="conversation-panel" aria-labelledby="conversation-heading">
            <div className="conversation-header">
              <div>
                <h2 id="conversation-heading">3. Conversation</h2>
                <p className="help-text">
                  {sessions.find((item) => item.id === selectedSession)?.title ?? "Choose or create a chat"}
                  {state.usage ? ` — context ${Math.round((state.usage.used / state.usage.size) * 100)}% used` : ""}
                </p>
              </div>
            </div>
            <div className="conversation-content">
              {!selectedSession ? (
                <p className="empty-state">Choose a project and chat, or create a new chat to begin.</p>
              ) : (
                <>
                  <Transcript ref={transcriptRef} messages={state.messages} providerName={providerName} settings={settings} />
                  {state.messages.length === 0 && state.loaded && (
                    <p className="empty-state">This chat is empty. Write a message below to start.</p>
                  )}
                </>
              )}
            </div>
          </section>

          <form className="composer" onSubmit={(event) => void sendMessage(event)} aria-labelledby="composer-heading">
            <label htmlFor="message-draft">
              <span className="composer-heading" id="composer-heading">4. Message</span>
              <span className="help-text">Enter sends. Shift + Enter adds a new line.</span>
            </label>
            <textarea
              ref={composerRef}
              id="message-draft"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder={`Write a message to ${providerName}…`}
              rows={3}
              disabled={!selectedSession}
            />
            <div className="composer-actions">
              <span className="help-text">
                {settings.autoApprove ? "Auto-approve is on: tool requests are approved automatically." : "Auto-approve is off: you will be asked before tools run."}
              </span>
              <div>
                {state.busy && provider?.supportsCancel && (
                  <button type="button" className="danger-button" onClick={stop}>Stop</button>
                )}{" "}
                <button type="submit" disabled={!selectedSession || !draft.trim() || state.busy}>
                  {state.busy ? "Working…" : "Send message"}
                </button>
              </div>
            </div>
          </form>

          <section className="tools-panel" aria-labelledby="tools-heading" ref={toolsRef} onKeyDown={onToolsKeyDown}>
            <div className="tools-header">
              <h2 id="tools-heading">
                <button ref={toolsButtonRef} type="button" className="tools-toggle" onClick={() => chooseCategory(activeCategory)}>
                  5. Tools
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
                  aria-selected={activeCategory === item.id}
                  aria-controls="tools-panel-content"
                  tabIndex={activeCategory === item.id ? 0 : -1}
                  data-category={item.id}
                  onClick={() => setCategory(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <section id="tools-panel-content" role="tabpanel" aria-labelledby={`tab-${activeCategory}`} tabIndex={-1} className="tool-content">
              {activeOption && (
                <div className="choice-list" aria-label={activeOption.name}>
                  {activeOption.description && <p className="help-text">{activeOption.description}</p>}
                  {activeOption.choices.map((choice) => {
                    const selected = activeOption.value === choice.value;
                    return (
                      <button
                        type="button"
                        key={choice.value}
                        className="choice-button"
                        aria-pressed={selected}
                        onClick={() => void chooseOption(activeOption.id, choice.value, choice.name)}
                      >
                        <span>{choice.name}</span>
                        {(choice.description || selected) && (
                          <span className="help-text">{[choice.description, selected ? "Current" : ""].filter(Boolean).join(" — ")}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
              {activeCategory === "commands" && (
                <div className="choice-list" aria-label="Slash commands">
                  {state.commands.length === 0 && (
                    <p className="help-text">No slash commands are available for this chat.</p>
                  )}
                  {state.commands.map((command) => (
                    <button type="button" key={command.name} className="choice-button" onClick={() => insertCommand(command.name)}>
                      <span>/{command.name}{command.hint ? ` ${command.hint}` : ""}</span>
                      <span className="help-text">{command.description}</span>
                    </button>
                  ))}
                </div>
              )}
              {activeCategory === "permissions" && (
                <div className="permission-list" aria-label="Permission requests">
                  {state.permissions.length === 0 && (
                    <p className="help-text">No pending permission requests.</p>
                  )}
                  {state.permissions.map((permission) => (
                    <article className="permission-card" key={permission.id}>
                      <h3>Permission needed: {permission.title}</h3>
                      {permission.detail && <p>{permission.detail}</p>}
                      <div className="permission-actions">
                        {permission.choices.map((choice) => (
                          <button
                            type="button"
                            key={choice.id}
                            className={choice.kind.startsWith("reject") ? "danger-button" : choice.kind === "allow_always" ? "secondary-button" : undefined}
                            onClick={() => void answerPermission(permission.id, choice.id, choice.name)}
                          >
                            {choice.name}
                          </button>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              )}
              {activeCategory === "instructions" && (
                <div className="instructions-editor">
                  <p className="help-text">
                    Saved only in the selected project’s <code>AGENTS.md</code>, which both Copilot and OpenCode read.
                  </p>
                  <label htmlFor="project-instructions">Project-specific instructions</label>
                  <textarea
                    id="project-instructions"
                    value={instructions}
                    onChange={(event) => {
                      setInstructions(event.target.value);
                      setInstructionsDirty(true);
                    }}
                    rows={5}
                    disabled={!project}
                  />
                  <button type="button" onClick={() => void saveInstructions()} disabled={!project || !instructionsDirty}>
                    Save AGENTS.md
                  </button>
                </div>
              )}
            </section>
          </section>

          <section className="tools-panel" aria-labelledby="settings-heading" ref={settingsRegionRef}>
            <h2 id="settings-heading">6. Settings</h2>
            <div className="settings-list">
              <label>
                <input type="checkbox" checked={settings.autoApprove} onChange={(event) => changeSettings({ autoApprove: event.target.checked })} />
                Auto-approve tool requests (GitHub Copilot)
              </label>
              <label>
                <input type="checkbox" checked={settings.showThoughts} onChange={(event) => changeSettings({ showThoughts: event.target.checked })} />
                Show the agent’s thinking in the conversation
              </label>
              <label>
                <input type="checkbox" checked={settings.showToolDetails} onChange={(event) => changeSettings({ showToolDetails: event.target.checked })} />
                Show tool input and output in the conversation
              </label>
            </div>
          </section>
        </div>
      </div>

      <footer className="statusbar">
        <p role="status" aria-live="polite">{status}</p>
        <p className="visually-hidden" role="status" aria-live="polite">{announcement}</p>
      </footer>
    </main>
  );
}
