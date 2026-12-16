import type { RefObject } from "react";

export const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,pre,td,th,summary";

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


/** The whitespace-delimited text around a collapsed caret, trimmed of quotes and trailing punctuation. */
function tokenAt(selection: Selection) {
  const node = selection.anchorNode;
  if (!node || node.nodeType !== Node.TEXT_NODE) return "";
  const text = node.textContent ?? "";
  let start = selection.anchorOffset;
  let end = start;
  while (start > 0 && !/[\s"'`()<>]/.test(text[start - 1])) start--;
  while (end < text.length && !/[\s"'`()<>]/.test(text[end])) end++;
  return text.slice(start, end).replace(/[.,;:!?]+$/, "");
}

/** Screen-reader-style quick keys for a read-only text area; returns a handler that reports whether it used the key. */
export function useReadingKeys(
  root: RefObject<HTMLElement | null>,
  placed: { current: boolean },
  onNotice: (text: string) => void,
  onOpenLink: (target: string) => void,
) {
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
    if (href) return onOpenLink(href);
    const picked = selection.isCollapsed ? tokenAt(selection) : selection.toString().trim();
    if (picked) onOpenLink(picked);
    else onNotice("No link here");
  }


  return (event: KeyboardEvent) => {
    if (event.altKey && !event.ctrlKey) {
      const target = event.metaKey ? undefined : JUMPS[event.code];
      if (target) {
        event.preventDefault();
        jump(target, event.shiftKey);
        return true;
      }
      if (event.metaKey && !event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault();
        paragraph(event.key === "ArrowLeft");
        return true;
      }
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey && event.key === "Enter") {
      event.preventDefault();
      openLink();
      return true;
    }
    return false;
  };
}
