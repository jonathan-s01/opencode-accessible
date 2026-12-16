import { useImperativeHandle, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, Ref } from "react";
import type { SessionInfo } from "./providers/types";

export type ChatTreeHandle = { focus(): void };

type Node = { id: string; label: string; level: number; group?: boolean; children: Node[]; parent?: Node };

const ARCHIVE = "group:archived";

function readableTime(timestamp?: number) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function buildTree(sessions: SessionInfo[]): Node[] {
  const nodes = new Map<string, Node>();
  for (const item of sessions) {
    const time = readableTime(item.updated);
    nodes.set(item.id, { id: item.id, label: time ? `${item.title}, ${time}` : item.title, level: 1, children: [] });
  }
  const roots: Node[] = [];
  const archived: Node[] = [];
  for (const item of sessions) {
    const node = nodes.get(item.id)!;
    const parent = item.parentId && item.parentId !== item.id ? nodes.get(item.parentId) : undefined;
    if (parent) {
      node.parent = parent;
      parent.children.push(node);
    } else {
      (item.archived ? archived : roots).push(node);
    }
  }
  if (archived.length) {
    const group: Node = { id: ARCHIVE, label: `Archived chats, ${archived.length}`, level: 1, group: true, children: archived };
    for (const node of archived) node.parent = group;
    roots.push(group);
  }
  const setLevel = (node: Node, level: number) => {
    node.level = level;
    node.children.forEach((child) => setLevel(child, level + 1));
  };
  roots.forEach((node) => setLevel(node, 1));
  return roots;
}

/** Chats as an ARIA tree: nested chats and the archive expand and collapse; selection follows the arrow keys. */
export function ChatTree({
  sessions,
  selected,
  onSelect,
  onOpen,
  ref,
}: {
  sessions: SessionInfo[];
  selected: string;
  onSelect(id: string): void;
  onOpen(id: string): void;
  ref?: Ref<ChatTreeHandle>;
}) {
  const roots = useMemo(() => buildTree(sessions), [sessions]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState("");
  const tree = useRef<HTMLUListElement>(null);

  const byId = useMemo(() => {
    const map = new Map<string, Node>();
    const walk = (node: Node) => {
      map.set(node.id, node);
      node.children.forEach(walk);
    };
    roots.forEach(walk);
    return map;
  }, [roots]);

  // A selected chat inside a collapsed branch keeps that branch open so it stays reachable.
  const open = useMemo(() => {
    const result = new Set(expanded);
    for (let node = byId.get(selected)?.parent; node; node = node.parent) result.add(node.id);
    return result;
  }, [expanded, byId, selected]);

  const visible = useMemo(() => {
    const list: Node[] = [];
    const walk = (node: Node) => {
      list.push(node);
      if (open.has(node.id)) node.children.forEach(walk);
    };
    roots.forEach(walk);
    return list;
  }, [roots, open]);

  const current = visible.find((node) => node.id === focusedId) ?? visible.find((node) => node.id === selected) ?? visible[0];

  function focusNode(node: Node | undefined) {
    if (!node) return;
    setFocusedId(node.id);
    if (!node.group) onSelect(node.id);
    window.requestAnimationFrame(() => tree.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(node.id)}"]`)?.focus());
  }

  function toggle(node: Node, next: boolean) {
    setExpanded((previous) => {
      const copy = new Set(previous);
      if (next) copy.add(node.id);
      else copy.delete(node.id);
      return copy;
    });
  }

  useImperativeHandle(ref, () => ({
    focus() {
      tree.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    },
  }));

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (!current || event.metaKey || event.ctrlKey || event.altKey) return;
    const index = visible.indexOf(current);
    const hasChildren = current.children.length > 0;
    switch (event.key) {
      case "ArrowDown":
        focusNode(visible[Math.min(index + 1, visible.length - 1)]);
        break;
      case "ArrowUp":
        focusNode(visible[Math.max(index - 1, 0)]);
        break;
      case "Home":
        focusNode(visible[0]);
        break;
      case "End":
        focusNode(visible.at(-1));
        break;
      case "ArrowRight":
        if (!hasChildren) return;
        if (!open.has(current.id)) toggle(current, true);
        else focusNode(current.children[0]);
        break;
      case "ArrowLeft":
        if (hasChildren && open.has(current.id)) {
          // Collapsing a branch that holds the selected chat moves the selection up to the branch.
          for (let node = byId.get(selected)?.parent; node; node = node.parent) {
            if (node === current && !current.group) onSelect(current.id);
          }
          toggle(current, false);
        } else if (current.parent) focusNode(current.parent);
        else return;
        break;
      case "Enter":
      case " ":
        if (current.group) toggle(current, !open.has(current.id));
        else onOpen(current.id);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  if (!visible.length) return <p className="empty-state">No chats in this project</p>;

  const renderNode = (node: Node): React.ReactNode => {
    const isOpen = open.has(node.id);
    return (
      <li
        key={node.id}
        role="none"
      >
        <div
          role="treeitem"
          data-node={node.id}
          aria-level={node.level}
          aria-expanded={node.children.length ? isOpen : undefined}
          aria-selected={node.group ? undefined : node.id === selected}
          tabIndex={node === current ? 0 : -1}
          className="tree-item"
          style={{ paddingInlineStart: `${0.5 + (node.level - 1) * 1.25}rem` }}
          onFocus={() => setFocusedId(node.id)}
          onClick={() => {
            focusNode(node);
            if (node.group) toggle(node, !isOpen);
          }}
          onDoubleClick={() => !node.group && onOpen(node.id)}
        >
          <span className="tree-arrow" aria-hidden="true">{node.children.length ? (isOpen ? "▾" : "▸") : ""}</span>
          <span className="tree-label">{node.label}</span>
        </div>
        {node.children.length > 0 && isOpen && <ul role="group">{node.children.map(renderNode)}</ul>}
      </li>
    );
  };

  return (
    <ul ref={tree} role="tree" aria-label="Chats in this project" className="chat-tree" onKeyDown={onKeyDown}>
      {roots.map(renderNode)}
    </ul>
  );
}
