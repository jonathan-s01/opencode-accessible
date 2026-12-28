import { useImperativeHandle, useMemo, useRef, useState } from "react";
import { useEffect } from "react";
import type { KeyboardEvent, MouseEvent, Ref } from "react";
import type { ChatStatus, SessionInfo } from "./providers/types";

export type ChatTreeHandle = { focus(): void; focusChat(id: string): void };

export type ChatMenuItem = { id: string; label: string; disabled?: boolean; run(): void };

type TreeNode = { id: string; label: string; level: number; group?: boolean; pinned?: boolean; children: TreeNode[]; parent?: TreeNode };

const STATUS_TEXT: Record<ChatStatus, string> = {
  working: "Working",
  waiting: "Waiting on you",
  done: "Done and unread",
  idle: "Idle",
  error: "Error",
};

/** The spoken name of a chat: title, then pinned, status and time, so VoiceOver reads them with the item. */
export function chatLabel(item: SessionInfo) {
  const parts = [item.title];
  if (item.pinned) parts.push("pinned");
  if (item.hidden) parts.push("hidden");
  if (item.status) parts.push(STATUS_TEXT[item.status]);
  if (item.unread && item.status !== "done") parts.push("unread");
  const time = readableTime(item.updated);
  if (time) parts.push(time);
  return parts.join(", ");
}

const ARCHIVE = "group:archived";

function readableTime(timestamp?: number) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function buildTree(sessions: SessionInfo[]): TreeNode[] {
  const nodes = new Map<string, TreeNode>();
  for (const item of sessions) {
    nodes.set(item.id, { id: item.id, label: chatLabel(item), level: 1, pinned: item.pinned, children: [] });
  }
  const roots: TreeNode[] = [];
  const archived: TreeNode[] = [];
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
  const pinnedFirst = (list: TreeNode[]) => {
    list.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    list.forEach((node) => pinnedFirst(node.children));
  };
  pinnedFirst(roots);
  pinnedFirst(archived);
  if (archived.length) {
    const group: TreeNode = { id: ARCHIVE, label: `Archived chats, ${archived.length}`, level: 1, group: true, children: archived };
    for (const node of archived) node.parent = group;
    roots.push(group);
  }
  const setLevel = (node: TreeNode, level: number) => {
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
  menuItems,
  ref,
}: {
  sessions: SessionInfo[];
  selected: string;
  onSelect(id: string): void;
  onOpen(id: string): void;
  menuItems(session: SessionInfo): ChatMenuItem[];
  ref?: Ref<ChatTreeHandle>;
}) {
  const roots = useMemo(() => buildTree(sessions), [sessions]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState("");
  const tree = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; items: ChatMenuItem[] } | null>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const sessionById = useMemo(() => new Map(sessions.map((item) => [item.id, item])), [sessions]);

  const byId = useMemo(() => {
    const map = new Map<string, TreeNode>();
    const walk = (node: TreeNode) => {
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
    const list: TreeNode[] = [];
    const walk = (node: TreeNode) => {
      list.push(node);
      if (open.has(node.id)) node.children.forEach(walk);
    };
    roots.forEach(walk);
    return list;
  }, [roots, open]);

  const current = visible.find((node) => node.id === focusedId) ?? visible.find((node) => node.id === selected) ?? visible[0];

  function focusNode(node: TreeNode | undefined) {
    if (!node) return;
    setFocusedId(node.id);
    if (!node.group) onSelect(node.id);
    window.requestAnimationFrame(() => tree.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(node.id)}"]`)?.focus());
  }

  function toggle(node: TreeNode, next: boolean) {
    setExpanded((previous) => {
      const copy = new Set(previous);
      if (next) copy.add(node.id);
      else copy.delete(node.id);
      return copy;
    });
  }

  /** Focuses a chat, or the current one when that chat has gone, for example into the collapsed archive. */
  function focusChat(id: string) {
    window.requestAnimationFrame(() => {
      const target = tree.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
      (target ?? tree.current?.querySelector<HTMLElement>('[tabindex="0"]'))?.focus();
    });
  }

  useImperativeHandle(ref, () => ({
    focus() {
      tree.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    },
    focusChat,
  }));

  function openMenu(node: TreeNode, point?: { x: number; y: number }) {
    const session = sessionById.get(node.id);
    if (!session || node.group) return;
    const element = tree.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(node.id)}"]`);
    const box = element?.getBoundingClientRect();
    setFocusedId(node.id);
    setMenu({ id: node.id, x: point?.x ?? (box?.left ?? 0) + 24, y: point?.y ?? (box?.bottom ?? 0), items: menuItems(session) });
  }

  function closeMenu(returnFocus: boolean) {
    const id = menu?.id;
    setMenu(null);
    if (returnFocus && id) focusChat(id);
  }

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (event: Event) => {
      if (!menuRef.current?.contains(event.target as globalThis.Node)) setMenu(null);
    };
    window.addEventListener("pointerdown", away, true);
    const blur = () => closeMenu(true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", blur);
    };
  }, [menu]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (!menu || event.metaKey || event.ctrlKey || event.altKey) return;
    const entries = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = entries.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => entries[(to + entries.length) % entries.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        move(index + 1);
        break;
      case "ArrowUp":
        move(index - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(entries.length - 1);
        break;
      case "Escape":
      case "Tab":
        closeMenu(true);
        break;
      case "Enter":
      case " ":
        entries[index]?.click();
        break;
      default: {
        if (event.key.length !== 1 || event.shiftKey) return;
        const letter = event.key.toLowerCase();
        const next = [...entries.slice(index + 1), ...entries.slice(0, index + 1)].find((entry) => entry.textContent?.toLowerCase().startsWith(letter));
        next?.focus();
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function runMenuItem(item: ChatMenuItem) {
    if (item.disabled) return;
    closeMenu(true);
    item.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (!current) return;
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      openMenu(current);
      event.preventDefault();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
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

  const renderNode = (node: TreeNode): React.ReactNode => {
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
          onContextMenu={(event: MouseEvent) => {
            if (node.group) return;
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
            // VoiceOver's menu key arrives as a context-menu event without a pointer position.
            openMenu(node, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
          }}
          aria-haspopup={node.group ? undefined : "menu"}
        >
          <span className="tree-arrow" aria-hidden="true">{node.children.length ? (isOpen ? "▾" : "▸") : ""}</span>
          <span className="tree-label">{node.label}</span>
        </div>
        {node.children.length > 0 && isOpen && <ul role="group">{node.children.map(renderNode)}</ul>}
      </li>
    );
  };

  return (
    <>
      <ul ref={tree} role="tree" aria-label="Chats in this project" className="chat-tree" onKeyDown={onKeyDown}>
        {roots.map(renderNode)}
      </ul>
      {menu && (
        <ul
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${byId.get(menu.id)?.label ?? "chat"}`}
          className="context-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 260), top: Math.min(menu.y, window.innerHeight - menu.items.length * 36 - 16) }}
          onKeyDown={onMenuKeyDown}
        >
          {menu.items.map((item, position) => (
            <li key={item.id} role="none">
              <div role="menuitem" tabIndex={position === 0 ? 0 : -1} aria-disabled={item.disabled || undefined} className="context-menu-item" onClick={() => runMenuItem(item)}>
                {item.label}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
