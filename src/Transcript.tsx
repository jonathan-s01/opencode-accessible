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

const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,pre,td,th,summary";

type Jump = { name: string; selector: string; whole: boolean };

// Option+letter jumps like a screen reader's quick keys; Shift goes backwards.
const JUMPS: Record<string, Jump> = {
  KeyH: { name: "heading", selector: "h1,h2,h3,h4,h5,h6", whole: true },
  KeyK: { name: "link", selector: "a[href]", whole: true },
  KeyI: { name: "list item", selector: "li", whole: true },
  KeyL: { name: "list", selector: "ul,ol", whole: false },
  KeyT: { name: "table", selector: "table", whole: false },
  KeyQ: { name: "quote", selector: "blockquote", whole: false },
  KeyC: { name: "code block", selector: "pre", whole: false },
  KeyM: { name: "message", selector: ".message", whole: false },
};

/** The text an element owns, stopping where a nested block (such as a sub-list) begins. */
function ownRange(element: Element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const nested = element.querySelector(BLOCKS);
  if (nested) range.setEndBefore(nested);
  return range;
}

/** Update `current` to match `next` in place so unchanged nodes (and a screen reader's or the caret's place in them) survive streaming. */
function patch(current: Node, next: Node) {
  if (current.nodeType === Node.TEXT_NODE && next.nodeType === Node.TEXT_NODE) {
    if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    return;
  }
  const a = current as Element;
  const b = next as Element;
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  patchChildren(a, b);
}

function sameKind(a: Node, b: Node) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName;
}

function patchChildren(parent: Node, next: Node) {
  const wanted = [...next.childNodes];
  const existing = [...parent.childNodes];
  wanted.forEach((node, index) => {
    const old = existing[index];
    if (!old) parent.appendChild(node);
    else if (sameKind(old, node)) patch(old, node);
    else parent.replaceChild(node, old);
  });
  existing.slice(wanted.length).forEach((node) => parent.removeChild(node));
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
    const template = document.createElement("div");
    template.innerHTML = html;
    patchChildren(element, template);
    if (saved && selection && !(selection.anchorNode && element.contains(selection.anchorNode))) {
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
  onType,
  onNotice,
  onOpenLink,
  ref,
}: {
  messages: ChatMessage[];
  providerName: string;
  settings: Settings;
  /** Typing while reading goes to the message box without moving focus out of the conversation. */
  onType(key: string, shift: boolean, alt: boolean): void;
  onNotice(text: string): void;
  onOpenLink(url: string): void;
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

  // A chat that has just loaded starts at its newest message, not the top.
  const hadMessages = useRef(false);
  useEffect(() => {
    if (messages.length && !hadMessages.current && document.activeElement !== root.current) placed.current = false;
    hadMessages.current = messages.length > 0;
  }, [messages.length]);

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

  const handle = useRef<TranscriptHandle>({ focusLatest() {}, restore() {} });
  useImperativeHandle(ref, () => (handle.current = {
    focusLatest() {
      const element = root.current;
      if (!element) return;
      element.focus({ preventScroll: true });
      const target = ([...element.querySelectorAll<HTMLElement>(".assistant-message h3")].at(-1) ?? [...element.querySelectorAll<HTMLElement>(".message h3")].at(-1)) ?? element;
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

  function currentRange() {
    const element = root.current;
    const selection = window.getSelection();
    if (selection?.rangeCount && element?.contains(selection.anchorNode)) return selection.getRangeAt(0);
    const start = document.createRange();
    start.selectNodeContents(element!);
    start.collapse(true);
    return start;
  }

  function moveTo(range: Range) {
    placed.current = true;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const node = range.startContainer;
    (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "nearest" });
  }

  /** Moves to the next or previous item; `candidates` pair each target with the range to land on. */
  function step(candidates: { range: Range }[], backwards: boolean, name: string) {
    const here = currentRange();
    const found = backwards
      ? [...candidates].reverse().find(({ range }) => range.compareBoundaryPoints(Range.START_TO_START, here) < 0)
      : candidates.find(({ range }) => range.compareBoundaryPoints(Range.START_TO_START, here) > 0);
    if (found) moveTo(found.range);
    else onNotice(candidates.length ? `No ${backwards ? "previous" : "next"} ${name}` : `No ${name}s`);
  }

  function jump(jumpTo: Jump, backwards: boolean) {
    const items = [...root.current!.querySelectorAll(jumpTo.selector)].map((element) => {
      const range = jumpTo.whole ? ownRange(element) : document.createRange();
      if (!jumpTo.whole) {
        range.selectNodeContents(element);
        range.collapse(true);
      }
      return { range };
    });
    step(items.filter(({ range }) => !range.collapsed || !jumpTo.whole), backwards, jumpTo.name);
  }

  function paragraph(backwards: boolean) {
    const items = [...root.current!.querySelectorAll(BLOCKS)]
      .map((element) => ({ range: ownRange(element) }))
      .filter(({ range }) => range.toString().trim());
    step(items, backwards, "paragraph");
  }

  function openLink() {
    const selection = window.getSelection();
    const element = root.current;
    if (!selection?.rangeCount || !element) return;
    const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
    const link = anchor?.closest("a[href]") ?? [...element.querySelectorAll("a[href]")].find((item) => selection.containsNode(item, true));
    const href = link?.getAttribute("href");
    if (href) onOpenLink(href);
    else onNotice("No link here");
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey && !event.ctrlKey) {
      const target = event.metaKey ? undefined : JUMPS[event.code];
      if (target) {
        event.preventDefault();
        jump(target, event.shiftKey);
        return;
      }
      if (event.metaKey && !event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault();
        paragraph(event.key === "ArrowLeft");
        return;
      }
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey && event.key === "Enter") {
      event.preventDefault();
      openLink();
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    const typing = (event.key.length === 1 && !(event.key === " " && event.altKey) && !event.altKey) || event.key === "Enter" || event.key === "Backspace";
    if (typing) {
      event.preventDefault();
      onType(event.key, event.shiftKey, event.altKey);
      return;
    }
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
      aria-label="Conversation"
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        if (event.target === event.currentTarget && !placed.current) window.requestAnimationFrame(() => handle.current.focusLatest());
      }}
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
