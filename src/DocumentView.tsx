import DOMPurify from "dompurify";
import { marked } from "marked";
import { useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent } from "react";
import { useReadingKeys } from "./reading";

export type Doc = { path: string; name: string; text: string; saved: string; editing: boolean; readOnly?: boolean };

/** A file shown as a read-only text area with the same quick keys as the conversation, or a plain editor in edit mode. */
export function DocumentView({
  doc,
  active,
  onChange,
  onNotice,
  onOpenLink,
}: {
  doc: Doc;
  active: boolean;
  onChange(text: string): void;
  onNotice(text: string): void;
  onOpenLink(target: string): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const placed = useRef(false);
  const readingKey = useReadingKeys(root, placed, onNotice, onOpenLink);
  const markdown = /\.(md|markdown)$/i.test(doc.path);
  const html = useMemo(() => (markdown ? DOMPurify.sanitize(marked.parse(doc.text, { async: false }) as string) : ""), [doc.text, markdown]);

  // Switching mode moves focus to the new control so the user is not left on a hidden one.
  const wasEditing = useRef(doc.editing);
  useEffect(() => {
    if (wasEditing.current === doc.editing) return;
    wasEditing.current = doc.editing;
    if (doc.editing) editor.current?.focus();
    else root.current?.focus();
  }, [doc.editing]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (readingKey(event.nativeEvent)) return;
    if (event.metaKey || event.ctrlKey) return;
    if (event.key.length === 1 || ["Enter", "Backspace", "Delete"].includes(event.key)) event.preventDefault();
  }

  const block = (event: { preventDefault(): void }) => event.preventDefault();

  return (
    <div className="document-view" role="tabpanel" id={`doc-${doc.path}`} hidden={!active}>
      {doc.editing ? (
        <>
          <label className="visually-hidden" htmlFor={`edit-${doc.path}`}>Editing {doc.name}. Command E returns to reading, Command S saves.</label>
          <textarea ref={editor} id={`edit-${doc.path}`} data-doc-active={active || undefined} className="document-editor" value={doc.text} onChange={(event) => onChange(event.target.value)} spellCheck />
        </>
      ) : (
        <div
          ref={root}
          className="transcript"
          data-doc-active={active || undefined}
          aria-label={doc.name}
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onBeforeInput={block}
          onPaste={block}
          onCut={block}
          onDrop={block}
          onDragStart={block}
        >
          {markdown ? <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} /> : <pre className="plain-document">{doc.text}</pre>}
        </div>
      )}
    </div>
  );
}
