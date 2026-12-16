"use client";

/**
 * The dock's workspace control: which bench workspace Moe runs in. It shows the current one's name with "N files · M
 * chats/runs", and a menu of the admin's bench workspaces (names starting "bench "), newest first, plus a fresh one.
 * A pencil renames the current one (the "bench " prefix is kept). Below it, a subtle line says when the workspace
 * already holds files Moe will see.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Workspace } from "@simplesurface/shared";

import {
  BENCH_PREFIX,
  errorLine,
  listBenchWorkspaces,
  withBenchPrefix,
} from "@/lib/moe-bench/bench-api";
import type { WorkspaceCounts } from "@/lib/moe-bench/workspace-counts";

export const WORKSPACE_COPY = {
  fresh: "Fresh bench workspace",
  pick: "Choose a bench workspace",
  rename: "Rename this bench workspace",
  save: "Save",
  cancel: "Cancel",
  empty: "No other bench workspaces yet.",
  loading: "Loading…",
  busyTitle: "A turn or a job is running",
  counts: (files: number, chats: number) =>
    `${files} ${files === 1 ? "file" : "files"} · ${chats} ${chats === 1 ? "chat/run" : "chats/runs"}`,
  holds: (files: number) =>
    `This bench workspace has ${files} ${files === 1 ? "file" : "files"} Moe will see.`,
  listFailed: "Could not list the bench workspaces.",
  renameFailed: "Could not rename the bench workspace.",
} as const;

const SMALL_BTN =
  "inline-flex h-6 items-center rounded-md border border-[var(--chat-line)] bg-white px-2 text-xs text-[var(--chat-ink)] hover:bg-[var(--chat-cream)] disabled:cursor-not-allowed disabled:opacity-60";

export function WorkspaceControl({
  workspaceId,
  workspaceName,
  counts,
  busy,
  starting,
  onSelect,
  onFresh,
  onRename,
}: {
  workspaceId: string;
  workspaceName: string | null;
  counts: WorkspaceCounts | null;
  busy: boolean;
  starting: boolean;
  onSelect: (id: string, name: string) => void;
  onFresh: () => void;
  onRename: (name: string) => Promise<void>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [list, setList] = useState<Workspace[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (!menuOpen) return;
    let alive = true;
    setError(null);
    listBenchWorkspaces()
      .then((l) => {
        if (alive) setList(l);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorLine(err, WORKSPACE_COPY.listFailed));
      });
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => {
      alive = false;
      document.removeEventListener("mousedown", away);
    };
  }, [menuOpen]);

  const startEdit = useCallback(() => {
    setDraft((workspaceName ?? "").replace(/^bench\s*/i, ""));
    setError(null);
    setEditing(true);
  }, [workspaceName]);

  const saveEdit = useCallback(async () => {
    const next = withBenchPrefix(draft);
    if (!next) return;
    try {
      await onRename(next);
      setEditing(false);
    } catch (err) {
      setError(errorLine(err, WORKSPACE_COPY.renameFailed));
    }
  }, [draft, onRename]);

  const files = counts?.files ?? 0;

  return (
    <div ref={wrap} data-testid="dock-workspace" className="relative mt-1.5 text-xs">
      {editing ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void saveEdit();
          }}
        >
          <span className="text-[var(--chat-ink-2)]">{BENCH_PREFIX}</span>
          <input
            ref={input}
            aria-label={WORKSPACE_COPY.rename}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="h-6 min-w-0 flex-1 rounded-md border border-[var(--chat-line)] bg-white px-2 text-xs"
          />
          <button type="submit" disabled={!withBenchPrefix(draft)} className={SMALL_BTN}>
            {WORKSPACE_COPY.save}
          </button>
          <button type="button" onClick={() => setEditing(false)} className={SMALL_BTN}>
            {WORKSPACE_COPY.cancel}
          </button>
        </form>
      ) : (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={WORKSPACE_COPY.pick}
            aria-expanded={menuOpen}
            disabled={busy}
            title={busy ? WORKSPACE_COPY.busyTitle : undefined}
            onClick={() => setMenuOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-1 text-left text-[var(--chat-ink-2)] hover:text-[var(--chat-ink)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{workspaceName ?? "bench"}</span>
              {counts ? (
                <span data-testid="dock-workspace-counts" className="block truncate opacity-80">
                  {WORKSPACE_COPY.counts(counts.files, counts.chats)}
                </span>
              ) : null}
            </span>
            <svg
              aria-hidden="true"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            aria-label={WORKSPACE_COPY.rename}
            disabled={busy}
            onClick={startEdit}
            className={`${SMALL_BTN} w-6 justify-center px-0`}
          >
            <svg
              aria-hidden="true"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M4 20h4L19 9l-4-4L4 16v4z" />
            </svg>
          </button>
        </div>
      )}
      {files > 0 && !editing ? (
        <p data-testid="dock-workspace-notice" className="m-0 mt-1 text-[var(--chat-ink-2)]">
          {WORKSPACE_COPY.holds(files)}{" "}
          <button
            type="button"
            disabled={starting || busy}
            onClick={onFresh}
            className="cursor-pointer bg-transparent p-0 text-xs text-[var(--chat-gold)] underline disabled:opacity-60"
          >
            {WORKSPACE_COPY.fresh}
          </button>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 mt-1 text-[var(--bench-red-ink)]">
          {error}
        </p>
      ) : null}
      {menuOpen ? (
        <div
          role="menu"
          aria-label={WORKSPACE_COPY.pick}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-auto rounded-[10px] border border-[var(--bench-tile-line)] bg-white p-1.5 shadow-[0_16px_40px_rgba(20,26,35,0.18)]"
        >
          <button
            type="button"
            role="menuitem"
            disabled={starting}
            onClick={() => {
              setMenuOpen(false);
              onFresh();
            }}
            className="block w-full rounded-md px-2 py-1.5 text-left text-xs font-semibold text-[var(--chat-gold)] hover:bg-[var(--chat-cream)] disabled:opacity-60"
          >
            {WORKSPACE_COPY.fresh}
          </button>
          {list === null && !error ? (
            <p className="m-0 px-2 py-1.5 text-[var(--chat-ink-2)]">{WORKSPACE_COPY.loading}</p>
          ) : null}
          {list?.length === 0 ? (
            <p className="m-0 px-2 py-1.5 text-[var(--chat-ink-2)]">{WORKSPACE_COPY.empty}</p>
          ) : null}
          {list?.map((w) => (
            <button
              key={w.id}
              type="button"
              role="menuitemradio"
              aria-checked={w.id === workspaceId}
              onClick={() => {
                setMenuOpen(false);
                if (w.id !== workspaceId) onSelect(w.id, w.name);
              }}
              className={`block w-full truncate rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--chat-cream)] ${
                w.id === workspaceId ? "font-semibold" : ""
              }`}
            >
              {w.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
