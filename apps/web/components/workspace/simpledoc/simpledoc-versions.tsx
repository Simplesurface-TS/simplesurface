"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { History } from "lucide-react";
import { toast } from "@simplesurface/ui";
import type { SimpleDocVersion } from "@simplesurface/shared";
import { apiListSimpleDocVersions, apiRestoreSimpleDocVersion } from "@/lib/api";

/**
 * The version list: a "Versions" link in the simpledoc's foot opens the saved versions, newest first (one is saved
 * before every write by Moe, every undo and every restore; the newest 50 are kept). K7 — every check-in (and a release
 * or a lapsed check-out) saves one too, numbered "v7", and those are all kept. Restore puts the whole
 * simpledoc back as it was then, after a second press, because it replaces everything written since, typing
 * included. Restoring saves the current state as a version first, so a restore can itself be undone from here.
 */

type ListState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; versions: SimpleDocVersion[] };

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const EDGE_GAP = 8;

/**
 * Where the list may sit: the tightest box that clips it (the simpledoc pane, which is narrower than the window
 * once the chat is open) or the window. The list is anchored at the link, which can sit near that box's right edge.
 */
function clipBox(from: HTMLElement | null): { left: number; right: number } {
  let left = 0;
  let right = window.innerWidth;
  for (let el = from?.parentElement; el; el = el.parentElement) {
    if (getComputedStyle(el).overflowX === "visible") continue;
    const r = el.getBoundingClientRect();
    left = Math.max(left, r.left);
    right = Math.min(right, r.right);
  }
  return { left, right };
}

export function SimpleDocVersions({ documentId }: { documentId: string }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The server's refusal (or a plain line) shown right under the version, where the analyst's eyes already are.
  const [refusal, setRefusal] = useState<{ id: string; text: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Slides the list left when it would run past its pane's right edge, so Restore is never cut off.
  const [shift, setShift] = useState(0);
  // And narrows it when the pane is narrower than the list's usual 300px.
  const [maxWidth, setMaxWidth] = useState<number | undefined>(undefined);

  const load = useCallback(() => {
    setList({ kind: "loading" });
    apiListSimpleDocVersions(documentId).then(
      (versions) => setList({ kind: "ready", versions }),
      () => setList({ kind: "error" })
    );
  }, [documentId]);

  useEffect(() => {
    if (open) load();
    else {
      setConfirm(null);
      setRefusal(null);
    }
  }, [open, load]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) {
      setShift(0);
      setMaxWidth(undefined);
      return;
    }
    const box = clipBox(rootRef.current);
    const room = box.right - box.left - 2 * EDGE_GAP;
    const r = panel.getBoundingClientRect();
    const width = Math.min(r.right - r.left, room);
    const overRight = Math.min(0, box.right - EDGE_GAP - (r.left + width));
    setShift(Math.max(overRight, box.left + EDGE_GAP - r.left));
    setMaxWidth(room < r.right - r.left ? room : undefined);
  }, [open]);

  // Closes on Escape and on a press outside.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onDown = (e: Event) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);

  const restore = (v: SimpleDocVersion) => {
    setBusy(true);
    setRefusal(null);
    apiRestoreSimpleDocVersion(documentId, v.id).then(
      () => {
        setBusy(false);
        setOpen(false);
        toast(`Restored the version from ${when(v.createdAt)}`);
      },
      (err: { body?: { message?: unknown } }) => {
        setBusy(false);
        // The server's own words when it refused (a blank version), else the plain line.
        const said = err?.body?.message;
        const text =
          typeof said === "string" && said.trim()
            ? said
            : "That version could not be restored. Nothing was changed.";
        setConfirm(null);
        setRefusal({ id: v.id, text });
        toast.error(text);
      }
    );
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-testid="simpledoc-versions"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 hover:text-ink-dark hover:underline"
      >
        <History size={11} />
        Versions
      </button>
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Versions"
          data-testid="simpledoc-versions-list"
          style={{ transform: shift ? `translateX(${shift}px)` : undefined, maxWidth }}
          className="absolute bottom-6 left-0 z-20 w-[300px] max-w-[calc(100vw-32px)] rounded-md border border-paper-parchment bg-paper-white py-1 text-[12px] text-ink-medium shadow-md"
        >
          {list.kind === "loading" && <p className="px-3 py-1.5">Loading…</p>}
          {list.kind === "error" && (
            <p className="px-3 py-1.5">
              Couldn&rsquo;t load the versions.{" "}
              <button type="button" onClick={load} className="underline hover:text-ink-dark">
                Try again
              </button>
            </p>
          )}
          {list.kind === "ready" && list.versions.length === 0 && (
            <p className="px-3 py-1.5">
              No versions yet. One is saved before each change Moe makes.
            </p>
          )}
          {list.kind === "ready" && list.versions.length > 0 && (
            <ul className="max-h-[50vh] overflow-y-auto">
              {list.versions.map((v) => (
                <li key={v.id} className="px-3 py-1.5" data-testid="simpledoc-version">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate" title={v.reason}>
                      {v.checkinN != null && (
                        <b
                          className="font-semibold text-ink-dark"
                          data-testid="simpledoc-checkin-version"
                        >
                          v{v.checkinN}{" "}
                        </b>
                      )}
                      <span className="text-ink-dark">{when(v.createdAt)}</span> · {v.reason}
                    </span>
                    {confirm !== v.id && (
                      <button
                        type="button"
                        onClick={() => {
                          setRefusal(null);
                          setConfirm(v.id);
                        }}
                        className="shrink-0 hover:text-ink-dark hover:underline"
                      >
                        Restore
                      </button>
                    )}
                  </div>
                  {refusal?.id === v.id && (
                    <p
                      role="alert"
                      data-testid="simpledoc-version-refusal"
                      className="mt-1 text-ink-dark"
                    >
                      {refusal.text}
                    </p>
                  )}
                  {confirm === v.id && (
                    <p className="mt-1 text-ink-light">
                      This replaces everything written since, typing included.{" "}
                      <button
                        type="button"
                        disabled={busy}
                        data-testid="simpledoc-version-restore"
                        onClick={() => restore(v)}
                        className="text-accent-amber-dark hover:underline"
                      >
                        Restore
                      </button>{" "}
                      ·{" "}
                      <button
                        type="button"
                        onClick={() => setConfirm(null)}
                        className="hover:text-ink-dark hover:underline"
                      >
                        Cancel
                      </button>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
