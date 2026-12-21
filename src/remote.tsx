import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useEffect, useRef, useState } from "react";
import type { ChatMessage, Settings } from "./providers/types";

/** What the phone may ask for. `session` names the chat the phone was looking at. */
export type RemoteCommand =
  | { type: "project"; id: string }
  | { type: "chat"; id: string }
  | { type: "newChat" }
  | { type: "send"; session: string; text: string }
  | { type: "stop"; session: string }
  | { type: "permission"; session: string; id: string; choice: string }
  | { type: "option"; session: string; id: string; value: string }
  | { type: "autoApprove"; value: boolean };

const MESSAGE_LIMIT = 40;
const DETAIL_LIMIT = 4000;
const rendered = new Map<string, string>();

function html(text: string) {
  let found = rendered.get(text);
  if (found === undefined) {
    // Agent headings sit below the phone's h2 message headings. Sanitised here, so the phone never sees raw output.
    found = DOMPurify.sanitize(marked.parse(text, { async: false }) as string).replace(
      /<(\/?)h([1-6])(?=[\s>])/g,
      (_, slash: string, level: string) => `<${slash}h${Math.min(6, Number(level) + 2)}`,
    );
    if (rendered.size > 500) rendered.clear();
    rendered.set(text, found);
  }
  return found;
}

export function toRemoteMessages(messages: ChatMessage[], settings: Settings) {
  return messages.slice(-MESSAGE_LIMIT).map((message) => ({
    id: message.id,
    role: message.role,
    blocks: message.blocks.flatMap((block): Record<string, string>[] => {
      if (block.type === "text") return [{ type: "html", html: html(block.text), text: block.text }];
      if (block.type === "thought") return settings.showThoughts ? [{ type: "note", text: `Thinking: ${block.text}` }] : [];
      if (block.type === "tool") return [{ type: "tool", title: `${block.title}, ${block.status}`, detail: block.detail?.slice(0, DETAIL_LIMIT) ?? "" }];
      if (block.type === "plan") return [{ type: "note", text: `Plan:\n${block.entries.map((e) => `${e.content} (${e.status})`).join("\n")}` }];
      return [{ type: "note", text: block.text }];
    }),
  }));
}

/** Only the first window is shown on the phone. */
export function useRemote(snapshot: () => unknown, onCommand: (command: RemoteCommand) => void) {
  const handler = useRef(onCommand);
  handler.current = onCommand;
  const build = useRef(snapshot);
  build.current = snapshot;
  const main = getCurrentWindow().label === "main";
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!main) return;
    const stop = listen<RemoteCommand>("remote-command", (event) => handler.current(event.payload));
    return () => void stop.then((unlisten) => unlisten());
  }, [main]);

  // At most four updates a second, and always one after the last change, even while a reply streams.
  useEffect(() => {
    if (!main || timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      void invoke("remote_publish", { snapshot: build.current() });
    }, 250);
  });
}

type Status = { enabled: boolean; code: string; port: number; lan: boolean; lan_address: string | null };

export function RemotePreferences() {
  const [status, setStatus] = useState<Status | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    invoke<Status>("remote_status").then(setStatus).catch((error: unknown) => setNote(String(error)));
  }, []);

  function configure(enabled: boolean, newCode = false, lan = status?.lan ?? false) {
    invoke<Status>("remote_configure", { enabled, newCode, lan })
      .then((next) => {
        setStatus(next);
        setNote(newCode ? "New pairing code made. Enter it on the phone." : enabled ? "Phone remote on." : "Phone remote off.");
      })
      .catch((error: unknown) => setNote(String(error)));
  }

  return (
    <>
      <h3>Phone remote</h3>
      <div className="settings-list">
        <label>
          <input type="checkbox" checked={status?.enabled ?? false} onChange={(event) => configure(event.target.checked)} />
          Let my phone see and control this app’s first window
        </label>
        {status?.enabled && (
          <>
            <label>
              <input type="checkbox" checked={status.lan} onChange={(event) => configure(true, false, event.target.checked)} />
              Allow phones on this Wi-Fi network (not encrypted, use only on a network you trust)
            </label>
            <p className="help-text">
              {status.lan
                ? <>On a phone on the same network, open <code>{status.lan_address}</code> and enter the pairing code.</>
                : <>Without that, the phone needs Tailscale: run <code>tailscale serve --bg {status.port}</code> once and open the address it prints.</>}
            </p>
            <label>
              Pairing code
              <input type="text" readOnly value={status.code} onFocus={(event) => event.target.select()} />
            </label>
            <div>
              <button type="button" className="secondary-button" onClick={() => void navigator.clipboard.writeText(status.code).then(() => setNote("Code copied."))}>Copy code</button>{" "}
              <button type="button" className="secondary-button" onClick={() => configure(true, true)}>New code</button>
            </div>
          </>
        )}
        <p role="status">{note}</p>
      </div>
    </>
  );
}
