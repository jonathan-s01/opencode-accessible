import DOMPurify from "dompurify";
import { marked } from "marked";
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, Ref } from "react";
import type { Block, ChatMessage, Settings } from "./providers/types";

export type TranscriptHandle = { focusLatest(): void; restore(): void };

function offsetIn(root: Node, node: Node, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return range.toString().length;
}

function pointAt(root: Node, target: number): [Node, number] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = target;
  let last: Node | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) return [node, remaining];
    remaining -= length;
    last = node;
  }
  return last ? [last, last.textContent?.length ?? 0] : [root, 0];
}

/** Markdown that is re-rendered while streaming without losing a caret placed inside it. */
function MarkdownBlock({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const rendered = useRef("");

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Message headings are h3, so the agent's own headings nest beneath them.
    const html = DOMPurify.sanitize(marked.parse(text, { async: false }) as string).replace(
      /<(\/?)h([1-6])(?=[\s>])/g,
      (_, slash: string, level: string) => `<${slash}h${Math.min(6, Number(level) + 3)}`,
    );
    if (html === rendered.current) return;
    rendered.current = html;

    const selection = window.getSelection();
    let saved: { anchor: number; focus: number } | null = null;
    if (selection?.anchorNode && selection.focusNode && element.contains(selection.anchorNode) && element.contains(selection.focusNode)) {
      saved = {
        anchor: offsetIn(element, selection.anchorNode, selection.anchorOffset),
        focus: offsetIn(element, selection.focusNode, selection.focusOffset),
      };
    }
    element.innerHTML = html;
    if (saved && selection) {
      const [anchorNode, anchorOffset] = pointAt(element, saved.anchor);
      const [focusNode, focusOffset] = pointAt(element, saved.focus);
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    }
  }, [text]);

  return <div className="markdown" ref={ref} />;
}

function BlockView({ block, settings }: { block: Block; settings: Settings }) {
  switch (block.type) {
    case "text":
      return <MarkdownBlock text={block.text} />;
    case "thought":
      return settings.showThoughts ? <p className="muted">Thinking: {block.text}</p> : null;
    case "tool":
      if (!settings.showToolDetails) return null;
      return (
        <div className="activity">
          <p>Tool: {block.title}, {block.status}</p>
          {settings.showToolDetails && block.detail && <pre>{block.detail}</pre>}
        </div>
      );
    case "plan":
      return (
        <div className="activity">
          <p>Plan:</p>
          <ul>
            {block.entries.map((entry, index) => (
              <li key={index}>{entry.content}, {entry.status}</li>
            ))}
          </ul>
        </div>
      );
    case "note":
      return <p className="muted">{block.text}</p>;
  }
}

function readableTime(timestamp?: number) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

const MessageView = memo(function MessageView({
  message,
  providerName,
  settings,
}: {
  message: ChatMessage;
  providerName: string;
  settings: Settings;
}) {
  const time = readableTime(message.time);
  const speaker = message.role === "user" ? "You" : providerName;
  return (
    <article className={`message ${message.role === "user" ? "user-message" : "assistant-message"}`}>
      <h3>
        {speaker}
        {message.label ? ` — ${message.label}` : ""}
        {time && <span className="message-time">, {time}</span>}
      </h3>
      <div className="message-body">
        {message.blocks.map((block, index) => (
          <BlockView key={index} block={block} settings={settings} />
        ))}
      </div>
    </article>
  );
});

/**
 * The conversation is a read-only text editor: the browser supplies the caret, arrow keys,
 * selection and copy; every edit path is blocked.
 */
export function Transcript({
  messages,
  providerName,
  settings,
  ref,
}: {
  messages: ChatMessage[];
  providerName: string;
  settings: Settings;
  ref?: Ref<TranscriptHandle>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState(0);
  const caret = useRef(0);
  const restoreCaret = useRef(false);
  const placed = useRef(false);

  useEffect(() => {
    const track = () => {
      const element = root.current;
      const selection = window.getSelection();
      if (element && selection?.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode)) {
        caret.current = offsetIn(element, selection.anchorNode, selection.anchorOffset);
        placed.current = true;
      }
    };
    document.addEventListener("selectionchange", track);
    return () => document.removeEventListener("selectionchange", track);
  }, []);

  useLayoutEffect(() => {
    if (!restoreCaret.current || !root.current) return;
    restoreCaret.current = false;
    const [node, offset] = pointAt(root.current, caret.current);
    window.getSelection()?.setBaseAndExtent(node, offset, node, offset);
  }, [version]);

  // Some input paths (IME, dictation, synthetic input) are not cancellable; rebuild the content if one gets through.
  function onInput() {
    restoreCaret.current = true;
    setVersion((current) => current + 1);
  }

  useImperativeHandle(ref, () => ({
    focusLatest() {
      const element = root.current;
      if (!element) return;
      element.focus({ preventScroll: true });
      const target = element.querySelector<HTMLElement>(".message:last-of-type h3") ?? element;
      const selection = window.getSelection();
      const range = document.createRange();
      range.setStart(target, 0);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
      target.scrollIntoView({ block: "nearest" });
    },
    restore() {
      const element = root.current;
      if (!element) return;
      if (!placed.current) {
        this.focusLatest();
        return;
      }
      element.focus({ preventScroll: true });
      const [node, offset] = pointAt(element, caret.current);
      window.getSelection()?.setBaseAndExtent(node, offset, node, offset);
      (node.parentElement ?? element).scrollIntoView({ block: "nearest" });
    },
  }));

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey) return;
    if (event.key === "Enter" || event.key === "Backspace" || event.key === "Delete" || event.key.length === 1) {
      if (event.key === " " && event.altKey) return;
      event.preventDefault();
    }
  }

  const block = (event: { preventDefault(): void }) => event.preventDefault();

  return (
    <div
      ref={root}
      className="transcript"
      role="textbox"
      aria-multiline="true"
      aria-readonly="true"
      aria-label="Conversation"
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onBeforeInput={block}
      onInput={onInput}
      onPaste={block}
      onCut={block}
      onDrop={block}
      onDragStart={block}
    >
      <div key={version}>
        {messages.map((message) => (
          <MessageView key={message.id} message={message} providerName={providerName} settings={settings} />
        ))}
      </div>
    </div>
  );
}
