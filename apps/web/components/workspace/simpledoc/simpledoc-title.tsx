"use client";

import { useEffect, useRef, useState } from "react";
import { useCommandsStore } from "@/lib/commands-store";
import { useDocumentStore } from "@/lib/document-store";

const DEBOUNCE_MS = 600;

/** Said under the title when a rename did not reach the server; the field keeps what was typed. */
const FAILED_LINE = "The title didn't save. Press Enter to try again.";

/**
 * The document title, rendered as an editable H1 above the body. Bound
 * to `documents.title` via the document store's `renameDocument`
 * (debounced), which PATCHes `/documents/:id` and mirrors the new title
 * back into the store so the sidebar tab updates live.
 *
 * S4 (D14) — a `<textarea>`, not an `<input>`. A report Moe names after
 * the analyst's question runs long ("What is Nvidia's latest reported
 * quarterly revenue…"), and a single-line input cannot wrap: the title
 * simply ran off the right edge, unreadable past the panel. A textarea
 * wraps, and the height effect below keeps it looking like a heading
 * rather than a form field — it grows to fit its content, never scrolls,
 * and Enter still commits instead of inserting a newline (a title is one
 * line of text however many lines it takes to show).
 *
 * Collaboration S4 — the title is a label on the simpledoc, not its
 * content: anyone who can edit the workspace renames it, checked out or
 * not, as the sidebar rename always could. So it follows the person's
 * role (Can view reads it), not the socket's read-only scope, which is
 * read-only for everyone but the holder. With no role known (the
 * workspace list carries it only while collaboration is on) it follows
 * the socket, as before. A rename that fails says so under the field
 * and keeps the typed title, instead of reverting silently.
 */
export function SimpleDocTitle({
  documentId,
  workspaceId,
  readOnly,
}: {
  documentId: string;
  /** The simpledoc's workspace: the person's role there decides whether the title can change. */
  workspaceId?: string;
  /** The socket's scope: read-only unless this person holds the simpledoc. */
  readOnly: boolean;
}) {
  const storeTitle = useDocumentStore((s) => s.docsById[documentId]?.title ?? "");
  const role = useCommandsStore((c) =>
    workspaceId ? c.workspaces.find((w) => w.id === workspaceId)?.role : undefined
  );
  const locked = role ? role === "viewer" : readOnly;
  const [value, setValue] = useState(storeTitle);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  /** Counts the analyst's edits, so a rename that lands after more typing leaves the newer text alone. */
  const edits = useRef(0);
  const field = useRef<HTMLTextAreaElement | null>(null);

  // Pull external title changes in (e.g. rename from the sidebar) unless
  // the user is mid-edit here, or their title has not reached the server
  // yet. "Mid-edit" includes a paused-but-focused field: `renameDocument`
  // writes the TRIMMED title into the store synchronously, which would otherwise
  // echo straight back here and strip the trailing space the user just
  // typed ("Global " -> "Global", then "Datacenter" -> "GlobalDatacenter").
  // Never write the store's value over a field the user is typing in; the
  // saved title replaces the typed text once they leave and it has landed.
  useEffect(() => {
    const el = field.current;
    const focused = !!el && el.ownerDocument.activeElement === el;
    if (!dirty.current && !focused) setValue(storeTitle);
  }, [storeTitle]);

  // Grow to fit. Reset to `auto` first so the box can also SHRINK when
  // the title gets shorter; `scrollHeight` is then the wrapped height.
  // jsdom reports 0 for scrollHeight, so the guard keeps tests honest
  // rather than collapsing the field to nothing.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  const flush = (next: string) => {
    // Only what the analyst typed is sent: leaving an untouched field sends nothing.
    if (!dirty.current) return;
    const trimmed = next.trim() || "Untitled";
    if (trimmed === storeTitle) {
      dirty.current = false;
      return;
    }
    // The field stays "dirty" until the server has the title: a failed rename leaves the typed title in the field
    // (the store goes back to the saved one), so Enter sends it again. Typing on while it is in flight wins.
    const sent = edits.current;
    useDocumentStore
      .getState()
      .renameDocument(documentId, trimmed)
      .then(
        () => {
          setFailed(false);
          if (edits.current !== sent) return;
          dirty.current = false;
          const el = field.current;
          if (!el || el.ownerDocument.activeElement !== el)
            setValue(useDocumentStore.getState().docsById[documentId]?.title ?? trimmed);
        },
        () => setFailed(true)
      );
  };

  return (
    <>
      <textarea
        ref={field}
        value={value}
        readOnly={locked}
        rows={1}
        aria-label="Simpledoc title"
        placeholder="Untitled"
        data-testid="simpledoc-title"
        onChange={(e) => {
          dirty.current = true;
          edits.current += 1;
          // A pasted multi-line title would otherwise put newlines into
          // `documents.title`, which the tab strip and the sidebar render
          // on one line anyway.
          const next = e.target.value.replace(/\s*\n+\s*/g, " ");
          setValue(next);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => flush(next), DEBOUNCE_MS);
        }}
        onBlur={(e) => {
          if (timer.current) clearTimeout(timer.current);
          flush(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        style={{ fontFamily: "var(--font-body)" }}
        className="mb-2 block w-full resize-none overflow-hidden break-words border-none bg-transparent text-[30px] font-semibold leading-tight text-ink-black outline-none placeholder:text-ink-light"
      />
      {failed && (
        <p
          role="alert"
          data-testid="simpledoc-title-failed"
          className="-mt-1 mb-2 text-[13px] text-ink-medium"
        >
          {FAILED_LINE}
        </p>
      )}
    </>
  );
}
