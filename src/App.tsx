import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { ChatTree } from "./ChatTree";
import type { ChatMenuItem, ChatTreeHandle } from "./ChatTree";
import { ChatDialog } from "./ChatDialog";
import { DocumentView } from "./DocumentView";
import type { Doc } from "./DocumentView";
import { Transcript } from "./Transcript";
import type { TranscriptHandle } from "./Transcript";
import { AcpProvider, claudeAgent, copilotAgent } from "./providers/acp";
import { OpenCodeProvider } from "./providers/opencode";
import { RemotePreferences, toRemoteMessages, useRemote } from "./remote";
import type { RemoteCommand } from "./remote";
import { defaultSettings, emptySessionState } from "./providers/types";
import { applyTheme, colorLabels, contrast, presets, resolveColors } from "./theme";
import type { CopilotStats } from "./providers/types";
import type { ThemeColors, ThemeSettings } from "./theme";
import type { ChatOverride, ChatStatus, Project, Provider, SessionInfo, Settings } from "./providers/types";

// Landmark regions, in Right Option + number order. Preferences (6) and Usage statistics (7) open pop-in dialogs.
const regions = [
  { id: "projects", label: "Projects" },
  { id: "chats", label: "Chats" },
  { id: "conversation", label: "Conversation" },
  { id: "message", label: "Message" },
  { id: "tools", label: "Tools" },
  { id: "preferences", label: "Preferences" },
  { id: "stats", label: "Usage statistics" },
] as const;
type RegionId = (typeof regions)[number]["id"];

function projectKey(project: { provider: string; directory: string }) {
  return `${project.provider}|${project.directory}`;
}

function sortProjects(projects: Project[]) {
  return [...projects].sort((a, b) => a.name.localeCompare(b.name) || a.provider.localeCompare(b.provider));
}

const noop = () => undefined;

/** Set when this window was opened from another window's chat menu to show one chat. */
const startup = (() => {
  try {
    const raw = new URLSearchParams(window.location.search).get("open");
    return raw ? (JSON.parse(raw) as { provider: string; directory: string; chat: string }) : null;
  } catch {
    return null;
  }
})();

const PUNCTUATION: Record<string, string> = {
  ",": "comma", ".": "period", "!": "exclamation", "?": "question mark", ";": "semicolon", ":": "colon",
  "'": "apostrophe", '"': "quote", "-": "dash", "_": "underscore", "(": "open paren", ")": "close paren",
  "[": "open bracket", "]": "close bracket", "{": "open brace", "}": "close brace", "/": "slash", "\\": "backslash",
  "@": "at", "#": "pound", "$": "dollar", "%": "percent", "&": "and", "*": "star", "+": "plus", "=": "equals",
  "<": "less than", ">": "greater than", "~": "tilde", "`": "backtick", "^": "caret", "|": "bar",
};

export default function App() {
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const providers = useMemo<Record<string, Provider>>(
    () => ({
      copilot: new AcpProvider(copilotAgent, () => settingsRef.current.autoApprove),
      claude: new AcpProvider(claudeAgent, () => settingsRef.current.autoApprove),
      opencode: new OpenCodeProvider(),
    }),
    [],
  );
  const providerList = Object.values(providers);

  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState(() => (startup ? projectKey(startup) : ""));
  const startupChat = useRef(startup?.chat ?? "");
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [selectedSession, setSelectedSession] = useState("");
  const [newFolderProvider, setNewFolderProvider] = useState("copilot");
  const [category, setCategory] = useState("");
  const [toolsOpen, setToolsOpen] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [instructionsDirty, setInstructionsDirty] = useState(false);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("Starting…");
  const [announcement, setAnnouncementText] = useState("");
  const announceFlip = useRef(false);
  const [liveOff, setLiveOff] = useState(false);
  const liveTimer = useRef<number | undefined>(undefined);
  // A trailing invisible character makes repeated identical messages count as a change, so they are spoken again.
  const setAnnouncement = useCallback((text: string) => {
    announceFlip.current = !announceFlip.current;
    setAnnouncementText(announceFlip.current ? text : `${text}\u200b`);
  }, []);

  const audio = useRef<AudioContext | null>(null);
  // A short low tone confirms a deletion faster than speech.
  const deleteTone = useCallback((long: boolean) => {
    const context = (audio.current ??= new AudioContext());
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = long ? 110 : 160;
    gain.gain.setValueAtTime(0.25, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.09);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.1);
  }, []);

  const cue = useCallback((kind: "done" | "waiting" | "error") => {
    if (!settingsRef.current.sounds) return;
    const context = (audio.current ??= new AudioContext());
    void context.resume();
    const notes: [number, number, OscillatorType][] =
      kind === "done" ? [[660, 0, "sine"], [880, 0.13, "sine"]] : kind === "waiting" ? [[784, 0, "triangle"], [784, 0.18, "triangle"], [988, 0.36, "triangle"]] : [[220, 0, "sawtooth"], [165, 0.2, "sawtooth"]];
    for (const [frequency, delay, type] of notes) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime + delay;
      oscillator.type = type;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.18, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.18);
    }
  }, []);

  const speakTyped = useCallback((text: string) => {
    void invoke("speak", { text });
  }, []);

  const project = projects.find((item) => projectKey(item) === selectedProject);
  const provider = project ? providers[project.provider] : undefined;
  const directory = project?.directory ?? "";

  const subscribe = useCallback((listener: () => void) => provider?.subscribe(listener) ?? noop, [provider]);
  // The old project's chat is let go at once, so it is never opened or sent to in the new project.
  function selectProject(key: string) {
    if (key !== selectedProject) {
      setSessions([]);
      setSelectedSession("");
    }
    setSelectedProject(key);
  }
  const state = useSyncExternalStore(subscribe, () =>
    provider && selectedSession ? provider.getState(selectedSession) : emptySessionState,
  );

  const projectSelect = useRef<HTMLSelectElement>(null);
  const sessionTree = useRef<ChatTreeHandle>(null);
  const transcriptRef = useRef<TranscriptHandle>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  const preferencesRef = useRef<HTMLDialogElement>(null);
  const statsRef = useRef<HTMLDialogElement>(null);
  const [stats, setStats] = useState<CopilotStats | null>(null);
  const lastFocus = useRef<Partial<Record<RegionId, HTMLElement>>>({});
  const actions = useRef<Record<string, () => void>>({});
  const [docs, setDocs] = useState<Doc[]>([]);
  const [chosenTab, setActiveTab] = useState("chat");
  const docsOpen = useRef(false);
  const closeArmed = useRef("");
  const agentDocs: Doc[] = state.subagents.map((agent) => {
    const text = [
      `# ${agent.name}`,
      `${agent.type ? `${agent.type} subagent. ` : ""}Status: ${agent.status}.`,
      agent.prompt && `## Prompt\n\n${agent.prompt}`,
      agent.tools.length > 0 && `## Tool activity\n\n${agent.tools.map((tool) => `- ${tool.title}, ${tool.status}`).join("\n")}`,
      `## Output\n\n${agent.output || "Nothing yet."}`,
    ].filter(Boolean).join("\n\n");
    return { path: `agent:${agent.id}`, name: `Subagent ${agent.name}, ${agent.status.replace("_", " ")}`, text, saved: text, editing: false, readOnly: true };
  });
  const allDocs = [...docs, ...agentDocs];
  const activeTab = allDocs.some((doc) => doc.path === chosenTab) ? chosenTab : "chat";
  docsOpen.current = allDocs.length > 0;
  const [elapsed, setElapsed] = useState(0);
  const [pendingOpen, setPendingOpen] = useState("");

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

  // Other windows may have changed settings since this one last saved them.
  useEffect(() => {
    const reload = () => {
      invoke<Partial<Settings>>("load_settings")
        .then((saved) => setSettings((current) => (JSON.stringify({ ...defaultSettings, ...saved }) === JSON.stringify(current) ? current : { ...defaultSettings, ...saved })))
        .catch(() => undefined);
    };
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);

  useEffect(() => {
    let active = true;
    invoke<Partial<Settings>>("load_settings")
      .then((saved) => active && setSettings({ ...defaultSettings, ...saved }))
      .catch(() => undefined);
    (async () => {
      const saved = (await invoke<Project[]>("list_saved_projects").catch(() => [])) as Project[];
      if (!active) return;
      const known = startup && !saved.some((item) => projectKey(item) === projectKey(startup));
      setProjects(sortProjects(known ? [...saved, { name: startup.directory.split("/").filter(Boolean).at(-1) ?? startup.directory, directory: startup.directory, provider: startup.provider }] : saved));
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
    // A first listing is occasionally empty while the agent is still warming up, so empty results are retried.
    const list = async () => {
      let found = await provider.listSessions(directory);
      for (let attempt = 0; attempt < 2 && active && found.length === 0; attempt++) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        if (active) found = await provider.listSessions(directory);
      }
      return found;
    };
    list()
      .then((next) => {
        if (!active) return;
        // A chat created while the list was loading may not be in it yet.
        setSessions((current) => [...current.filter((item) => !next.some((entry) => entry.id === item.id)), ...next]);
        const wanted = startupChat.current;
        if (wanted && next.some((item) => item.id === wanted)) {
          startupChat.current = "";
          setSelectedSession(wanted);
          setPendingOpen(wanted);
        } else setSelectedSession((current) => current || (next[0]?.id ?? ""));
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
    invoke("claim_chat", { chat: selectedSession, bring: pendingOpen === selectedSession })
      .then(() => (active ? provider.openSession(directory, selectedSession) : undefined))
      .catch((error: unknown) => active && (setStatus(String(error)), setAnnouncement(String(error))));
    return () => {
      active = false;
      provider.closeSession(selectedSession);
    };
  }, [provider, directory, selectedSession]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pendingOpen && pendingOpen === selectedSession && state.loaded) {
      setPendingOpen("");
      transcriptRef.current?.focusLatest();
    }
  }, [pendingOpen, state.loaded, selectedSession]);

  // Sending starts a turn and a finished reply ends one; both bring the newest text into view without moving focus.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => transcriptRef.current?.scrollToEnd());
    return () => window.cancelAnimationFrame(frame);
  }, [state.busy]);

  const wasBusy = useRef({ chat: "", busy: false });
  useEffect(() => {
    const before = wasBusy.current;
    const chat = `${provider?.id}:${selectedSession}`;
    wasBusy.current = { chat, busy: state.busy };
    if (state.busy && !(before.busy && before.chat === chat)) setAnnouncement(`${provider?.name ?? "Agent"} is working.`);
    // Moving from a working chat to a quiet one is not a finished reply.
    else if (!state.busy && before.busy && before.chat === chat) {
      setAnnouncement(state.failed ? "The reply failed." : "Response done.");
      setStatus((current) => (current === "Stopping…" ? "Stopped." : current));
    }
    if (!state.busy) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      const seconds = Math.round((Date.now() - started) / 1000);
      setElapsed(seconds);
      if (seconds > 0 && seconds % 30 === 0) setAnnouncement(`Still working, ${seconds} seconds.`);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state.busy, provider, selectedSession, setAnnouncement]); // eslint-disable-line react-hooks/exhaustive-deps

  const knownPermissions = useRef<string[]>([]);
  useEffect(() => {
    if (state.permissions.some((item) => !knownPermissions.current.includes(item.id))) {
      setAnnouncement(`Permission needed: ${state.permissions.at(-1)?.title}. Open Tools, Permission requests to answer.`);
    }
    knownPermissions.current = state.permissions.map((item) => item.id);
  }, [state.permissions]);

  const stop = useCallback(() => {
    if (provider && selectedSession && state.busy && provider.supportsCancel) {
      setStatus("Stopping…");
      provider.cancel(selectedSession).catch((error: unknown) => setStatus(`Could not stop the reply: ${String(error)}`));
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
      if (event.metaKey && !event.ctrlKey && !event.altKey) {
        const key = event.key.toLowerCase();
        const tabKeys: Record<string, string> = { e: "toggleEdit", s: "saveDoc", w: "closeTab", "[": "prevTab", "]": "nextTab" };
        const tabKey = docsOpen.current ? (/^[1-9]$/.test(key) ? `tab${key}` : tabKeys[key]) : "";
        const run = key === "n" ? (event.shiftKey ? "newProject" : "newChat") : key === "o" ? (event.shiftKey ? "openFolder" : "pickDocument") : key === "," ? "preferences" : key === "t" ? "newTab" : tabKey && !event.shiftKey ? tabKey : "";
        if (run) {
          event.preventDefault();
          if (preferencesRef.current?.open) return;
          if (run === "preferences") openPreferences();
          else actions.current[run]?.();
          return;
        }
      }
      if (event.ctrlKey && !event.metaKey && !event.altKey && /^Digit[1-9]$/.test(event.code)) {
        event.preventDefault();
        void invoke("select_tab", { number: Number(event.code.slice(5)) });
        return;
      }
      if (event.metaKey && !event.ctrlKey && event.altKey && event.code === "KeyN") {
        event.preventDefault();
        void invoke("new_window", { asTab: false });
        return;
      }
      const match = /^Digit([1-9])$/.exec(event.code);
      if (!rightOptionDown || !event.altKey || !match || Number(match[1]) > regions.length) return;
      event.preventDefault();
      event.stopPropagation();
      focusRegion(regions[Number(match[1]) - 1].id);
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

  // Remember where focus was in each region so jumping back lands in the same place.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      const id = target.closest<HTMLElement>("[data-region]")?.dataset.region as RegionId | undefined;
      if (id && id !== "conversation") lastFocus.current[id] = target;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  // Drops queued live-region speech so the screen reader reads the new focus straight away.
  function interruptSpeech() {
    setLiveOff(true);
    setAnnouncementText("");
    setStatus("");
    window.clearTimeout(liveTimer.current);
    liveTimer.current = window.setTimeout(() => setLiveOff(false), 700);
  }

  function focusRegion(id: RegionId) {
    interruptSpeech();
    if (preferencesRef.current?.open) return;
    if (id === "stats") {
      if (statsRef.current?.open) return statsRef.current.close();
      return openStats();
    }
    statsRef.current?.close();
    if (id === "preferences") return openPreferences();
    if (id === "conversation") {
      if (activeTab !== "chat") return document.querySelector<HTMLElement>("[data-doc-active]")?.focus();
      return transcriptRef.current?.restore();
    }
    if (id === "tools" && !toolsOpen) return toolsButtonRef.current?.focus();
    if (id === "message") return composerRef.current?.focus();
    const last = lastFocus.current[id];
    if (last?.isConnected && !(last as HTMLButtonElement).disabled) return last.focus();
    const fallback = {
      projects: projectSelect.current,
      chats: null,
      message: composerRef.current,
      tools: toolsRef.current?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]'),
    }[id];
    if (id === "chats") sessionTree.current?.focus();
    else fallback?.focus();
  }

  useEffect(() => applyTheme(settings.theme), [settings.theme]);

  function changeTheme(change: Partial<ThemeSettings>) {
    changeSettings({ theme: { ...settings.theme, ...change } });
  }

  const refreshStats = useCallback(() => {
    if (provider?.id !== "copilot" || !selectedSession) return setStats(null);
    invoke<Record<string, CopilotStats>>("copilot_session_stats", { ids: [selectedSession] })
      .then((found) => setStats(found[selectedSession] ?? null))
      .catch(() => setStats(null));
  }, [provider, selectedSession]);

  useEffect(refreshStats, [refreshStats, state.busy]);

  function openStats() {
    refreshStats();
    if (!statsRef.current?.open) statsRef.current?.showModal();
    statsRef.current?.querySelector<HTMLElement>("h2")?.focus();
  }

  function openPreferences() {
    if (!preferencesRef.current?.open) preferencesRef.current?.showModal();
  }

  function changeSettings(change: Partial<Settings>) {
    const next = { ...settingsRef.current, ...change };
    settingsRef.current = next;
    setSettings(next);
    invoke("save_settings", { settings: next }).catch((error: unknown) => setStatus(String(error)));
  }

  function addSession(session: SessionInfo) {
    setPendingOpen(session.id);
    setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
    setSelectedSession(session.id);
  }

  function patchChat(id: string, patch: Partial<ChatOverride>, providerId = provider?.id ?? "") {
    const key = `${providerId}:${id}`;
    const merged = Object.entries({ ...settingsRef.current.chats[key], ...patch }).filter(([name, value]) => value !== undefined && value !== false && (value !== "" || name === "parentId"));
    const chats = { ...settingsRef.current.chats };
    if (merged.length) chats[key] = Object.fromEntries(merged) as ChatOverride;
    else delete chats[key];
    changeSettings({ chats });
  }

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const selectedRef = useRef(selectedSession);
  selectedRef.current = selectedSession;
  const [tick, setTick] = useState(0);
  const seen = useRef(new Map<string, { busy: boolean; permissions: number }>());

  // Chats this app has opened or seen this run are watched so finishing, waiting and failing are announced and sounded.
  useEffect(() => {
    if (!provider) return;
    return provider.subscribe(() => {
      for (const item of sessionsRef.current) {
        const current = provider.getState(item.id);
        if (current === emptySessionState) continue;
        const key = `${provider.id}:${item.id}`;
        const before = seen.current.get(key);
        seen.current.set(key, { busy: current.busy, permissions: current.permissions.length });
        if (!before) continue;
        const here = item.id === selectedRef.current && document.hasFocus();
        const name = settingsRef.current.chats[key]?.title || item.title;
        if (before.busy && !current.busy) {
          if (current.failed) {
            cue("error");
            if (!here) setAnnouncement(`${name} failed.`);
          } else {
            cue("done");
            if (!here) {
              patchChat(item.id, { unread: true }, provider.id);
              setAnnouncement(`${name} finished.`);
            }
          }
        } else if (current.permissions.length > before.permissions) {
          cue("waiting");
          if (!here) setAnnouncement(`${name} is waiting on you.`);
        }
      }
      setTick((count) => count + 1);
    });
  }, [provider]); // eslint-disable-line react-hooks/exhaustive-deps

  const displaySessions = useMemo<SessionInfo[]>(
    () =>
      sessions.map((item) => {
        const override = settings.chats[`${provider?.id}:${item.id}`];
        const live = provider ? provider.getState(item.id) : emptySessionState;
        const status: ChatStatus | undefined =
          live === emptySessionState ? undefined : live.permissions.length ? "waiting" : live.busy ? "working" : live.failed ? "error" : override?.unread ? "done" : "idle";
        return {
          ...item,
          title: override?.title || item.title,
          parentId: override?.parentId !== undefined ? override.parentId || undefined : item.parentId,
          pinned: !!override?.pinned,
          hidden: !!override?.hidden,
          unread: !!override?.unread,
          status,
          archivedByProvider: !!item.archived,
          archivedHere: !!override?.archived,
          archived: !!(item.archived || override?.archived || override?.hidden),
        };
      }),
    [sessions, settings.chats, provider, tick], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const [dialog, setDialog] = useState<{ kind: "rename" | "delete"; item: SessionInfo } | null>(null);

  function openChat(id: string) {
    setSelectedSession(id);
    setPendingOpen(id);
    if (settingsRef.current.chats[`${provider?.id}:${id}`]?.unread) patchChat(id, { unread: undefined });
  }

  async function openElsewhere(id: string, asTab: boolean) {
    if (!provider || !directory) return;
    try {
      if (selectedSession === id) {
        await invoke("release_chat", { chat: id });
        setSelectedSession("");
      }
      await invoke("new_window", { asTab, open: JSON.stringify({ provider: provider.id, directory, chat: id }) });
      setAnnouncement(`Opening the chat in a new ${asTab ? "tab" : "window"}.`);
    } catch (error) {
      setStatus(String(error));
      setAnnouncement(String(error));
    }
  }

  /** A chat that leaves its place in the tree takes focus with it; put focus back, unless the user has moved on. */
  function keepChatFocus(id: string) {
    if (document.activeElement?.closest('[data-region="chats"]')) sessionTree.current?.focusChat(id);
  }

  async function deleteChat(item: SessionInfo) {
    if (!provider) return;
    const id = item.id;
    const forget = { pinned: undefined, archived: undefined, hidden: undefined, unread: undefined, title: undefined, parentId: undefined };
    const remove = () => {
      setSessions((current) => current.filter((entry) => entry.id !== id));
      setSelectedSession((current) => (current === id ? "" : current));
      patchChat(id, forget);
      keepChatFocus(id);
    };
    try {
      if (provider.id === "claude") {
        if (await invoke<boolean>("trash_claude_chat", { id })) {
          remove();
          setAnnouncement("Moved the chat's transcript to the Trash.");
        } else {
          patchChat(id, { hidden: true });
          keepChatFocus(id);
          setAnnouncement("No transcript file was found, so the chat is hidden in this app instead.");
        }
      } else if (provider.deleteSession) {
        try {
          await provider.deleteSession(id);
          remove();
          setAnnouncement("Chat deleted.");
        } catch (error) {
          patchChat(id, { hidden: true });
          keepChatFocus(id);
          setAnnouncement(`${provider.name} could not delete the chat (${String(error)}), so it is hidden in this app instead.`);
        }
      } else {
        patchChat(id, { hidden: true });
        keepChatFocus(id);
        setAnnouncement(`Chat hidden in this app. ${provider.name}'s own copy is unchanged. Unhide it from the Archived chats group.`);
      }
      deleteTone(true);
    } catch (error) {
      setStatus(String(error));
      setAnnouncement(String(error));
    }
  }

  function chatMenu(item: SessionInfo): ChatMenuItem[] {
    const id = item.id;
    const name = provider?.name ?? "the provider";
    const hasParent = !!item.parentId && item.parentId !== id && sessions.some((entry) => entry.id === item.parentId);
    const archive: ChatMenuItem = item.archivedHere
      ? { id: "archive", label: "Unarchive", run: () => (patchChat(id, { archived: undefined }), setAnnouncement("Unarchived.")) }
      : item.archivedByProvider
        ? { id: "archive", label: `Unarchive (archived in ${name}; change it there)`, disabled: true, run: noop }
        : { id: "archive", label: "Archive", run: () => (patchChat(id, { archived: true }), setAnnouncement("Archived in this app.")) };
    return [
      { id: "open", label: "Open", run: () => openChat(id) },
      { id: "tab", label: "Open in new tab", run: () => void openElsewhere(id, true) },
      { id: "window", label: "Open in new window", run: () => void openElsewhere(id, false) },
      { id: "rename", label: "Rename…", run: () => setDialog({ kind: "rename", item }) },
      { id: "pin", label: item.pinned ? "Unpin" : "Pin", run: () => (patchChat(id, { pinned: !item.pinned }), setAnnouncement(item.pinned ? "Unpinned." : "Pinned to the top.")) },
      archive,
      { id: "unread", label: item.unread ? "Mark as read" : "Mark as unread", run: () => (patchChat(id, { unread: !item.unread }), setAnnouncement(item.unread ? "Marked as read." : "Marked as unread.")) },
      ...(hasParent ? [{ id: "detach", label: "Detach from parent chat", run: () => (patchChat(id, { parentId: "" }), setAnnouncement("Detached from its parent chat.")) }] : []),
      {
        id: "copy",
        label: "Copy chat ID",
        run: () => void navigator.clipboard.writeText(id).then(() => setAnnouncement("Chat ID copied."), () => setAnnouncement("Could not copy the chat ID.")),
      },
      {
        id: "reveal",
        label: "Reveal in Finder",
        run: () => void invoke<string>("reveal_chat", { provider: provider?.id ?? "", id, directory }).then(setAnnouncement, (error: unknown) => setAnnouncement(String(error))),
      },
      item.hidden
        ? { id: "delete", label: "Unhide", run: () => (patchChat(id, { hidden: undefined }), setAnnouncement("Chat unhidden.")) }
        : { id: "delete", label: "Delete…", run: () => setDialog({ kind: "delete", item }) },
    ];
  }

  async function addProjectAt(picked: string, verb: string) {
    try {
      const saved = await invoke<Project>("save_project", { directory: picked, provider: newFolderProvider });
      const target = providers[saved.provider];
      setProjects((current) => sortProjects([...current.filter((item) => projectKey(item) !== projectKey(saved)), saved]));
      selectProject(projectKey(saved));
      setStatus(`${saved.name} ${verb}. Creating its first chat…`);
      await target.connect();
      addSession(await target.createSession(saved.directory));
      setStatus(`${saved.name} ${verb} with its first chat.`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function openFolder() {
    try {
      const picked = await invoke<string | null>("select_folder");
      if (picked) await addProjectAt(picked, "added");
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function newProject() {
    try {
      const picked = await invoke<string | null>("create_project_folder");
      if (picked) await addProjectAt(picked, "created");
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function createChat() {
    if (!provider || !directory) {
      setStatus("Select a project first, or add one with Shift Command O.");
      return;
    }
    try {
      addSession(await provider.createSession(directory));
      setStatus("New chat created.");
    } catch (error) {
      setStatus(String(error));
    }
  }

  function typeFromConversation(key: string, shift: boolean, alt: boolean) {
    if (!selectedSession) return;
    if (key === "Enter") {
      if (shift) {
        setDraft((current) => `${current}\n`);
        speakTyped("new line");
      } else if (draft.trim()) composerRef.current?.form?.requestSubmit();
      else setAnnouncement("Can't send: the message is empty.");
      return;
    }
    if (key === "Backspace") {
      if (!draft) return speakTyped("Message is empty");
      if (alt) {
        deleteTone(true);
        setDraft(draft.replace(/\s*\S*$/, ""));
        return;
      }
      deleteTone(false);
      setDraft((current) => current.slice(0, -1));
      return;
    }
    setDraft((current) => current + key);
    if (key !== " ") return speakTyped(PUNCTUATION[key] ?? key);
    // A space ends a word: speak that word, or "space" when there isn't one.
    const word = draft.split(/\s+/).at(-1);
    speakTyped(word && !/\s$/.test(draft) ? word : "space");
  }

  async function deliver(text: string, onFail?: () => void) {
    if (!provider || !selectedSession) return setAnnouncement("Can't send: choose or create a chat first.");
    if (state.busy) return setAnnouncement(`Can't send: ${provider.name} is still working.`);
    if (!text) return setAnnouncement("Can't send: the message is empty.");
    setAnnouncement("Message sent.");
    if (settingsRef.current.chats[`${provider.id}:${selectedSession}`]?.unread) patchChat(selectedSession, { unread: undefined });
    try {
      await provider.send(directory, selectedSession, text);
    } catch (error) {
      onFail?.();
      setStatus(String(error));
      setAnnouncement(`Message failed: ${String(error)}`);
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    const sendable = provider && selectedSession && !state.busy && text;
    if (sendable) setDraft("");
    await deliver(text, () => setDraft((current) => current || text));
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
    // The pressed button goes away with its request, so move to the tab that says how many are left.
    const pressed = document.activeElement?.closest(".permission-card");
    if (pressed) toolsRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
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
    setToolsOpen(true);
    window.requestAnimationFrame(() => {
      toolsRef.current?.querySelector<HTMLElement>(`[role="tab"][data-category="${CSS.escape(next)}"]`)?.focus();
    });
  }

  function onToolsKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      setToolsOpen(false);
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

  const openers = settings.openers;
  const textExtensions = /\.(md|markdown|txt|json|ya?ml|toml|csv|log|tsx?|jsx?|py|rs|html?|css|sh|swift|xml|ini|cfg)$/i;

  async function openExternal(target: string, kind: keyof typeof openers) {
    try {
      await invoke("open_target", { target, app: openers[kind] || null });
      setAnnouncement(`Opened ${target.split("/").at(-1) || target}.`);
    } catch (error) {
      setAnnouncement(String(error));
    }
  }

  function activateTab(path: string) {
    setActiveTab(path);
    window.requestAnimationFrame(() => {
      if (path === "chat") transcriptRef.current?.restore();
      else document.querySelector<HTMLElement>("[data-doc-active]")?.focus();
    });
  }

  async function openTarget(raw: string) {
    if (/^https?:\/\//i.test(raw)) return openExternal(raw, "link");
    try {
      // Links in Markdown arrive percent-encoded ("My%20notes.md").
      const path = await invoke<string>("resolve_path", { raw, base: directory }).catch((error: unknown) => {
        if (!/%[0-9a-f]{2}/i.test(raw)) throw error;
        return invoke<string>("resolve_path", { raw: decodeURIComponent(raw), base: directory });
      });
      const kind = /\.pdf$/i.test(path) ? "pdf" : /\.(md|markdown)$/i.test(path) ? "markdown" : "other";
      if (!textExtensions.test(path) || (kind === "markdown" && openers.markdown)) return openExternal(path, kind);
      const existing = docs.find((doc) => doc.path === path);
      if (existing) return activateTab(path);
      const text = await invoke<string>("read_document", { path });
      const name = path.split("/").at(-1) ?? path;
      setDocs((current) => [...current, { path, name, text, saved: text, editing: false }]);
      setActiveTab(path);
      setAnnouncement(`Opened ${name} in a tab.`);
      window.requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-doc-active]")?.focus());
    } catch (error) {
      setAnnouncement(String(error));
    }
  }

  async function pickDocument() {
    const picked = await invoke<string | null>("pick_file", { appOnly: false });
    if (picked) void openTarget(picked);
  }

  const tabPaths = ["chat", ...allDocs.map((doc) => doc.path)];
  const current = allDocs.find((doc) => doc.path === activeTab);

  function goToTab(index: number) {
    const path = tabPaths[((index % tabPaths.length) + tabPaths.length) % tabPaths.length];
    const label = path === "chat" ? "Chat" : allDocs.find((doc) => doc.path === path)?.name;
    setAnnouncement(`${label}, tab ${tabPaths.indexOf(path) + 1} of ${tabPaths.length}`);
    activateTab(path);
  }

  function updateDoc(path: string, change: Partial<Doc>) {
    setDocs((all) => all.map((doc) => (doc.path === path ? { ...doc, ...change } : doc)));
  }

  async function saveDoc() {
    if (!current) return;
    try {
      await invoke("write_document", { path: current.path, contents: current.text });
      updateDoc(current.path, { saved: current.text });
      setAnnouncement(`Saved ${current.name}.`);
    } catch (error) {
      setAnnouncement(String(error));
    }
  }

  function closeTab() {
    if (!current) return;
    if (current.readOnly) return setAnnouncement("Subagent tabs close when you switch chats.");
    if (current.text !== current.saved && closeArmed.current !== current.path) {
      closeArmed.current = current.path;
      return setAnnouncement(`${current.name} has unsaved changes. Command S saves; Command W again closes without saving.`);
    }
    closeArmed.current = "";
    const index = tabPaths.indexOf(current.path);
    setDocs((all) => all.filter((doc) => doc.path !== current.path));
    setAnnouncement(`Closed ${current.name}.`);
    setActiveTab(tabPaths[index - 1]);
    window.requestAnimationFrame(() => (tabPaths[index - 1] === "chat" ? transcriptRef.current?.restore() : document.querySelector<HTMLElement>("[data-doc-active]")?.focus()));
  }

  actions.current = {
    newTab: () => void invoke("new_window", { asTab: true }),
    pickDocument: () => void pickDocument(),
    toggleEdit: () => current && !current.readOnly && updateDoc(current.path, { editing: !current.editing }),
    saveDoc: () => !current?.readOnly && void saveDoc(),
    closeTab,
    prevTab: () => goToTab(tabPaths.indexOf(activeTab) - 1),
    nextTab: () => goToTab(tabPaths.indexOf(activeTab) + 1),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`tab${n}`, () => n <= tabPaths.length && goToTab(n - 1)])),
    newChat: () => void createChat(), newProject: () => void newProject(), openFolder: () => void openFolder() };

  const providerName = provider?.name ?? "Agent";

  function onRemoteCommand(command: RemoteCommand) {
    // Anything aimed at a chat is dropped if the Mac has moved to a different one since the phone last looked.
    if ("session" in command && command.session !== selectedSession) return setStatus("The chat changed on the Mac. Try again.");
    switch (command.type) {
      case "project":
        if (projects.some((item) => projectKey(item) === command.id)) selectProject(command.id);
        break;
      case "chat":
        if (sessions.some((item) => item.id === command.id)) openChat(command.id);
        break;
      case "newChat":
        void createChat();
        break;
      case "send":
        // The phone only sees `status`, so say there why nothing was sent.
        if (state.busy) return setStatus(`Not sent: ${providerName} is still working.`);
        void deliver(command.text.trim(), () => setDraft((current) => current || command.text));
        break;
      case "stop":
        stop();
        break;
      case "permission": {
        const choice = state.permissions.find((item) => item.id === command.id)?.choices.find((item) => item.id === command.choice);
        if (choice) void answerPermission(command.id, choice.id, choice.name);
        break;
      }
      case "option": {
        const choice = state.options.find((item) => item.id === command.id)?.choices.find((item) => item.value === command.value);
        if (choice) void chooseOption(command.id, choice.value, choice.name);
        break;
      }
      case "autoApprove":
        changeSettings({ autoApprove: command.value === true });
        break;
    }
  }

  useRemote(
    () => ({
      projects: projects.map((item) => ({ id: projectKey(item), name: `${item.name}, ${providers[item.provider]?.name ?? item.provider}` })),
      project: selectedProject,
      chats: displaySessions
        .filter((item) => !item.archived)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned))
        .map((item) => ({
          id: item.id,
          name: [item.title, item.pinned && "pinned", item.status && { waiting: "waiting on you", working: "working", error: "failed", done: "finished, unread", idle: "" }[item.status]].filter(Boolean).join(", "),
        })),
      chat: selectedSession,
      agent: providerName,
      messages: toRemoteMessages(state.messages, settings),
      busy: state.busy,
      canStop: Boolean(provider?.supportsCancel),
      permissions: state.permissions,
      options: state.options,
      commands: state.commands,
      autoApprove: settings.autoApprove,
      status,
      colors: resolveColors(settings.theme),
    }),
    onRemoteCommand,
  );
  const number = (value: number | null | undefined) => (value == null ? "not available" : value.toLocaleString());
  const contextUsed = state.usage?.used ?? stats?.contextTokens ?? null;
  const contextSize = state.usage?.size ?? stats?.contextLimit ?? null;
  const statRows: [string, string][] = [
    ["Model", state.options.find((option) => option.id === "model")?.choices.find((choice) => choice.value === state.options.find((o) => o.id === "model")?.value)?.name ?? stats?.model ?? "not available"],
    ["Context used", contextUsed != null && contextSize ? `${number(contextUsed)} of ${number(contextSize)} tokens, ${Math.round((contextUsed / contextSize) * 100)} percent` : "not available"],
    ["Messages in this chat", String(state.messages.length)],
    ["Tokens sent", number(stats?.inputTokens)],
    ["Tokens cached", number(stats?.cachedTokens)],
    ["Tokens received", number(stats?.outputTokens)],
    ["Reasoning tokens", number(stats?.reasoningTokens)],
    ["Credit usage", stats ? `${(stats.nanoAiu / 1e9).toLocaleString(undefined, { maximumFractionDigits: 2 })} AI units` : "not available"],
  ];
  if (provider && provider.id !== "copilot") statRows.push(["Note", `${providerName} does not report token or credit totals`]);
  const regionsHelp = regions.map((item) => item.label).join(", ");
  const activeOption = state.options.find((option) => `option:${option.id}` === activeCategory);

  return (
    <div className="app-shell">
      <header className="topbar">
        <h1>Accessible Agent Chat</h1>
        <p className="shortcut-help">
          Right Option + 1–7: {regionsHelp}. Command N new chat, Shift Command N new project, Shift Command O open folder, Command comma preferences, Command period stops a reply.
        </p>
        <button type="button" className="secondary-button" onClick={openPreferences}>Preferences…</button>
      </header>

      <div className="workspace">
        <div className="sidebar">
          <nav aria-label="Projects" data-region="projects">
            <div className="section-title">
              <h2>Projects</h2>
              <span className="button-row">
                <button type="button" className="secondary-button" onClick={() => void openFolder()}>Open folder…</button>
                <button type="button" className="secondary-button" onClick={() => void newProject()}>New project…</button>
              </span>
            </div>
            <label htmlFor="new-folder-provider" className="help-text">Agent for new projects</label>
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
              onChange={(event) => selectProject(event.target.value)}
            >
              {projects.length === 0 && <option value="">No projects yet</option>}
              {projects.map((item) => (
                <option key={projectKey(item)} value={projectKey(item)} aria-label={`${item.name}, ${providers[item.provider]?.name ?? item.provider}, ${item.directory}`}>
                  {item.name} — {providers[item.provider]?.name ?? item.provider}
                </option>
              ))}
            </select>
          </nav>

          <nav aria-label="Chats" data-region="chats" className="chat-navigation">
            <div className="section-title">
              <h2>Chats</h2>
              <button type="button" className="secondary-button" onClick={() => void createChat()} disabled={!project}>
                New chat
              </button>
            </div>
            <ChatTree
              ref={sessionTree}
              sessions={displaySessions}
              selected={selectedSession}
              onSelect={setSelectedSession}
              onOpen={openChat}
              menuItems={chatMenu}
            />
            <p className="help-text">Up and down choose a chat, right and left expand and collapse. Enter opens it in the conversation. Shift+F10 or the menu key opens its actions.</p>
          </nav>
        </div>

        <div className="main-column">
          <main className="conversation-panel" aria-label="Conversation" data-region="conversation">
            <div className="conversation-header">
              <div>
                <h2>{displaySessions.find((item) => item.id === selectedSession)?.title ?? "Choose or create a chat"}</h2>
                <p className="help-text">
                  {providerName}
                  {state.usage ? ` — context ${Math.round((state.usage.used / state.usage.size) * 100)}% used` : ""}
                </p>
              </div>
              {state.busy && (
                <p className="working">
                  <span className="spinner" aria-hidden="true" />
                  Working… {elapsed}s
                </p>
              )}
            </div>
            {allDocs.length > 0 && (
              <div role="tablist" aria-label="Open items" className="doc-tabs">
                {tabPaths.map((path, index) => {
                  const doc = allDocs.find((item) => item.path === path);
                  return (
                    <button key={path} type="button" role="tab" aria-selected={path === activeTab} tabIndex={path === activeTab ? 0 : -1} onClick={() => goToTab(index)}>
                      {doc ? `${doc.name}${doc.text !== doc.saved ? " (unsaved)" : ""}${doc.editing ? " (editing)" : ""}` : "Chat"}
                    </button>
                  );
                })}
              </div>
            )}
            {allDocs.map((doc) => (
              <div key={doc.path} className="conversation-content" hidden={activeTab !== doc.path}>
                <DocumentView doc={doc} active={activeTab === doc.path} onChange={(text) => updateDoc(doc.path, { text })} onNotice={setAnnouncement} onOpenLink={(target) => void openTarget(target)} />
              </div>
            ))}
            <div className="conversation-content" hidden={activeTab !== "chat"}>
              {!selectedSession ? (
                <p className="empty-state">Choose a project and chat, or create a new chat to begin.</p>
              ) : (
                <>
                  <Transcript key={selectedSession} ref={transcriptRef} onType={typeFromConversation} onNotice={setAnnouncement} onOpenLink={(target) => void openTarget(target)} messages={state.messages} providerName={providerName} settings={settings} />
                  {state.messages.length === 0 && state.loaded && (
                    <p className="empty-state">This chat is empty. Write a message below to start.</p>
                  )}
                </>
              )}
            </div>
          </main>

          <form className="composer" onSubmit={(event) => void sendMessage(event)} aria-label="Message" data-region="message">
            <label htmlFor="message-draft">
              <span className="composer-heading">Message</span>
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
                {state.busy
                  ? `${providerName} is working… ${elapsed}s`
                  : settings.autoApprove ? "Auto-approve is on: tool requests are approved automatically." : "Auto-approve is off: you will be asked before tools run."}
              </span>
              <div>
                {state.busy && provider?.supportsCancel && (
                  <button type="button" className="danger-button" onClick={stop}>Stop</button>
                )}{" "}
                <button type="submit" aria-disabled={!selectedSession || !draft.trim() || state.busy}>
                  {state.busy ? "Working…" : "Send message"}
                </button>
              </div>
            </div>
          </form>

          <aside className="tools-panel" aria-label="Tools" data-region="tools" ref={toolsRef} onKeyDown={onToolsKeyDown}>
            <div className="tools-header">
              <h2>
                <button ref={toolsButtonRef} type="button" className="tools-toggle" aria-expanded={toolsOpen} aria-controls="tools-body" onClick={() => (toolsOpen ? setToolsOpen(false) : chooseCategory(activeCategory))}>
                  Tools{toolsOpen ? "" : " (collapsed)"}
                </button>
              </h2>
              <p className="visually-hidden" id="tools-help">Left and right change category; up and down move between actions; Enter activates; Escape returns to the Tools heading.</p>
            </div>
            <div id="tools-body" hidden={!toolsOpen}>
            <div className="tool-tabs" role="tablist" aria-label="Tools categories" aria-describedby="tools-help">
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
            </div>
          </aside>
        </div>
      </div>

      <footer className="statusbar">
        <p role="status" aria-live={liveOff ? "off" : "polite"}>{status}</p>
        <p className="visually-hidden" role="status" aria-live={liveOff ? "off" : "polite"}>{announcement}</p>
      </footer>

      {dialog && (
        <ChatDialog
          title={dialog.kind === "rename" ? "Rename chat" : `Delete “${dialog.item.title}”?`}
          message={
            dialog.kind === "rename"
              ? "The new name is kept in this app only; the provider's own title is unchanged."
              : provider?.id === "claude"
                ? "This moves the chat's transcript file to the Trash. You can restore it from there."
                : provider?.deleteSession
                  ? `This permanently deletes the chat from ${provider.name}. It can't be undone.`
                  : `This hides the chat in this app. ${provider?.name}'s own copy is not changed, and you can unhide it from the Archived chats group.`
          }
          confirmLabel={dialog.kind === "rename" ? "Rename" : "Delete"}
          initialValue={dialog.kind === "rename" ? dialog.item.title : undefined}
          onCancel={() => {
            setDialog(null);
            sessionTree.current?.focusChat(dialog.item.id);
          }}
          onConfirm={(value) => {
            const { kind, item } = dialog;
            setDialog(null);
            if (kind === "rename") {
              patchChat(item.id, { title: value === sessions.find((entry) => entry.id === item.id)?.title ? undefined : value });
              setAnnouncement(`Renamed to ${value}.`);
            } else void deleteChat(item);
            sessionTree.current?.focusChat(item.id);
          }}
        />
      )}

      <dialog ref={statsRef} className="preferences" aria-labelledby="stats-heading">
        <h2 id="stats-heading" tabIndex={-1}>Usage statistics</h2>
        <p className="help-text">{providerName}, {displaySessions.find((item) => item.id === selectedSession)?.title ?? "no chat selected"}. Right Option 7 or Escape closes this.</p>
        <dl className="stats-list">
          {statRows.map(([label, value]) => (
            <div key={label} style={{ display: "contents" }} tabIndex={0} role="group" aria-label={`${label}: ${value}`}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <button type="button" onClick={() => statsRef.current?.close()}>Close</button>
      </dialog>

      <dialog ref={preferencesRef} className="preferences" aria-labelledby="preferences-heading">
        <h2 id="preferences-heading">Preferences</h2>
        <div className="settings-list">
          <label>
            <input type="checkbox" checked={settings.autoApprove} onChange={(event) => changeSettings({ autoApprove: event.target.checked })} />
            Auto-approve tool requests (GitHub Copilot and Claude Code)
          </label>
          <label>
            <input type="checkbox" checked={settings.sounds} onChange={(event) => changeSettings({ sounds: event.target.checked })} />
            Play a sound when a chat finishes, needs you, or fails
          </label>
          <label>
            <input type="checkbox" checked={settings.showThoughts} onChange={(event) => changeSettings({ showThoughts: event.target.checked })} />
            Show the agent’s thinking in the conversation
          </label>
          <label>
            <input type="checkbox" checked={settings.showToolDetails} onChange={(event) => changeSettings({ showToolDetails: event.target.checked })} />
            Show tool activity (tool names, input and output) in the conversation
          </label>
        </div>

        <RemotePreferences />

        <h3>Open with</h3>
        <div className="settings-list">
          {(["link", "markdown", "pdf", "other"] as const).map((kind) => (
            <div key={kind} className="opener-row">
              <span>
                {{ link: "Web links", markdown: "Markdown documents", pdf: "PDF files", other: "Other files" }[kind]}:{" "}
                {openers[kind] ? openers[kind].split("/").at(-1)?.replace(/\.app$/, "") : kind === "markdown" ? "in a tab in this app" : "system default"}
              </span>{" "}
              <button
                type="button"
                className="secondary-button"
                onClick={async () => {
                  const app = await invoke<string | null>("pick_file", { appOnly: true });
                  if (app) changeSettings({ openers: { ...openers, [kind]: app } });
                }}
              >
                Choose app for {{ link: "web links", markdown: "Markdown", pdf: "PDFs", other: "other files" }[kind]}…
              </button>{" "}
              {openers[kind] && (
                <button type="button" className="secondary-button" onClick={() => changeSettings({ openers: { ...openers, [kind]: "" } })}>
                  Reset
                </button>
              )}
            </div>
          ))}
        </div>

        <h3>Appearance</h3>
        <div className="theme-grid">
          <label>
            Color scheme
            <select value={settings.theme.preset} onChange={(event) => changeTheme({ preset: event.target.value, colors: {} })}>
              {Object.entries(presets).map(([id, item]) => (
                <option key={id} value={id}>{item.name}</option>
              ))}
            </select>
          </label>
          <label>
            Text size ({Math.round(settings.theme.fontScale * 100)}%)
            <input type="range" min="0.8" max="2" step="0.05" value={settings.theme.fontScale} onChange={(event) => changeTheme({ fontScale: Number(event.target.value) })} />
          </label>
          <label>
            Font family (blank for system font)
            <input type="text" value={settings.theme.fontFamily} onChange={(event) => changeTheme({ fontFamily: event.target.value })} placeholder="Atkinson Hyperlegible, sans-serif" />
          </label>
        </div>
        <h3>Colors</h3>
        <div className="theme-grid">
          {(Object.keys(colorLabels) as (keyof ThemeColors)[]).map((key) => (
            <label key={key}>
              {colorLabels[key]}
              <input type="color" value={resolveColors(settings.theme)[key]} onChange={(event) => changeTheme({ colors: { ...settings.theme.colors, [key]: event.target.value } })} />
            </label>
          ))}
        </div>
        <p className="help-text contrast-note">
          Contrast: text on background {contrast(resolveColors(settings.theme).text, resolveColors(settings.theme).bg).toFixed(1)}:1, secondary text on panels {contrast(resolveColors(settings.theme).muted, resolveColors(settings.theme).surface).toFixed(1)}:1, text on accent {contrast(resolveColors(settings.theme)["on-accent"], resolveColors(settings.theme).accent).toFixed(1)}:1. WCAG AA needs 4.5:1.
        </p>
        <button type="button" className="secondary-button" onClick={() => changeTheme({ colors: {} })}>Reset colors to the scheme</button>{" "}
        <button type="button" onClick={() => preferencesRef.current?.close()}>Close</button>
      </dialog>
    </div>
  );
}
