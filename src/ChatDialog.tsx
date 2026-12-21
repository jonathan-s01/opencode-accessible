import { useEffect, useRef } from "react";
import type { FormEvent } from "react";

/** A small modal for renaming or confirming a chat action. Escape cancels; the caller restores focus. */
export function ChatDialog({
  title,
  message,
  confirmLabel,
  initialValue,
  onConfirm,
  onCancel,
}: {
  title: string;
  message?: string;
  confirmLabel: string;
  /** When set, the dialog asks for text instead of a yes/no. */
  initialValue?: string;
  onConfirm(value: string): void;
  onCancel(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const asks = initialValue !== undefined;

  useEffect(() => {
    dialog.current?.showModal();
    if (asks) {
      input.current?.focus();
      input.current?.select();
    } else cancelButton.current?.focus();
  }, [asks]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = input.current?.value.trim() ?? "";
    if (asks && !value) return;
    onConfirm(value);
  }

  return (
    <dialog ref={dialog} className="preferences" aria-labelledby="chat-dialog-heading" onCancel={(event) => (event.preventDefault(), onCancel())}>
      <form onSubmit={submit}>
        <h2 id="chat-dialog-heading">{title}</h2>
        {message && <p className="help-text">{message}</p>}
        {asks && (
          <label>
            Chat name
            <input ref={input} type="text" defaultValue={initialValue} />
          </label>
        )}
        <div className="permission-actions">
          <button type="submit">{confirmLabel}</button>
          <button type="button" ref={cancelButton} className="secondary-button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
