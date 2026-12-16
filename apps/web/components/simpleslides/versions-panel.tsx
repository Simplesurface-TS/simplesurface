"use client";

/**
 * simpleslides editing, phase 1: the deck's Versions (PLAN.md 2.7, mock-up screen 7). Newest first: check-ins with
 * their notes, edits by hand (one per editing spell), moves, removals and copies with code's line, restores. Each has
 * Preview (that version's slides in the viewer, read only) and Restore (the holder, or the owner; our own dialog).
 * Restoring saves a new version and erases none.
 *
 * One lifecycle for every file kind: a simplesheet's Versions are this panel too (components/simplesheets), with the
 * sheet's own words where they name the file and no Preview (the grid has no read-only view of an old version).
 */

import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import type {
  FileVersionRow,
  SimpleSlidesChangeReply,
  SlidesChangeLineId,
} from "@simplesurface/shared";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiFileVersions, apiRestoreFileVersion, type SlidesT } from "@/lib/api-simpleslides";

const REASON: Record<FileVersionRow["reason"], SlidesChangeLineId> = {
  save: "v_save",
  edit: "v_edit",
  checkin: "v_checkin",
  released: "v_released",
  expired: "v_expired",
  restore: "v_restore",
  moe: "v_moe",
  undo: "v_undo",
};

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

type List = { kind: "loading" } | { kind: "error" } | { kind: "ready"; rows: FileVersionRow[] };

export function VersionsPanel({
  documentId,
  t,
  canRestore,
  version,
  previewing,
  onPreview,
  onRestored,
  beforeRestore,
  refusalText,
  onClose,
  reloadKey,
  docked,
}: {
  documentId: string;
  t: SlidesT;
  canRestore: boolean;
  /** The file's version now, as the editor read it (a restore sends it); absent, a restore checks none. A function is
   * read at the restore itself, after beforeRestore (whose save may have moved it). */
  version?: number | (() => number | undefined);
  previewing: number | null;
  /** Absent: no Preview (a kind with no read-only view of an old version). */
  onPreview?: (n: number) => void;
  onRestored: (reply: SimpleSlidesChangeReply) => void;
  /** Run and awaited before a restore: the editor saves words typed and not yet saved, and cuts their version. */
  beforeRestore?: () => Promise<unknown>;
  refusalText: (err: unknown) => { text: string };
  onClose: () => void;
  /** Read again when this changes (a save, a restore). */
  reloadKey: number;
  /** Beside the slide (room enough), or over it (a narrow panel). */
  docked: boolean;
}) {
  const [list, setList] = useState<List>({ kind: "loading" });
  const [asking, setAsking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  const load = useCallback(() => {
    apiFileVersions(documentId).then(
      (rows) => setList({ kind: "ready", rows }),
      () => setList({ kind: "error" })
    );
  }, [documentId]);
  useEffect(load, [load, reloadKey]);

  return (
    <aside
      data-testid="simpleslides-versions"
      aria-label={t("versions")}
      className={`flex flex-col border-l border-paper-parchment bg-paper-white text-[12.5px] text-ink-dark ${docked ? "relative w-[300px] shrink-0" : "absolute inset-y-0 right-0 z-10 w-[min(320px,100%)] shadow-md"}`}
    >
      <header className="flex items-center justify-between border-b border-paper-parchment px-3 py-2">
        <h2 className="text-[12.5px] font-semibold text-ink-dark">{t("versions")}</h2>
        <button
          type="button"
          aria-label={t("done")}
          onClick={onClose}
          className="rounded-sm p-1 text-ink-medium hover:text-ink-black"
        >
          <X size={14} />
        </button>
      </header>
      {line ? (
        <p role="alert" className="border-b border-paper-parchment px-3 py-2">
          {line}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.kind === "loading" ? <p className="px-3 py-2 text-ink-medium">…</p> : null}
        {list.kind === "error" ? (
          <p className="px-3 py-2">
            {t("versions_failed")}{" "}
            <button type="button" className="underline" onClick={load}>
              {t("try_again")}
            </button>
          </p>
        ) : null}
        {list.kind === "ready" && !list.rows.length ? (
          <p className="px-3 py-2 text-ink-medium">{t("versions_empty")}</p>
        ) : null}
        {list.kind === "ready" ? (
          <ul>
            {list.rows.map((v) => {
              // A "moe" version numbered 1 is the file as Moe made it (Moe's changes keep the copy before them first).
              const what = t(
                v.reason === "moe" && v.n === 1 ? "v_made" : (REASON[v.reason] ?? "v_save")
              );
              // Moe's versions are Moe's, made for the analyst whose turn it was, never "by" them.
              const byLine = v.reason === "moe" ? "for" : "by";
              return (
                <li
                  key={v.n}
                  data-testid="simpleslides-version"
                  data-n={v.n}
                  className={`flex items-start gap-2 border-b border-paper-parchment px-3 py-2 ${previewing === v.n ? "bg-accent-amber/10" : ""}`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-ink-black">
                      {v.by?.name ? t(byLine, { what, name: v.by.name }) : what}
                    </p>
                    <p className="text-ink-medium">
                      v{v.n}
                      {v.note ? ` · “${v.note}”` : ""} · {when(v.createdAt)}
                      {v.current ? ` · ${t("current")}` : ""}
                    </p>
                  </div>
                  {onPreview ? (
                    <button
                      type="button"
                      data-testid="simpleslides-version-preview"
                      className="shrink-0 font-medium hover:underline"
                      onClick={() => onPreview(v.n)}
                    >
                      {t("preview")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-testid="simpleslides-version-restore"
                    disabled={!canRestore || v.current || busy}
                    className="shrink-0 font-medium text-accent-amber-dark hover:underline disabled:text-ink-light disabled:no-underline"
                    onClick={() => setAsking(v.n)}
                  >
                    {t("restore")}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      <p className="border-t border-paper-parchment px-3 py-2 text-ink-medium">
        {t("restore_foot")}
      </p>
      <ConfirmDialog
        open={asking !== null}
        title={t("restore_title", { n: asking ?? "" })}
        description={t("restore_body", { n: asking ?? "" })}
        confirmLabel={t("restore")}
        destructive={false}
        busy={busy}
        testId="simpleslides-restore-confirm"
        onCancel={() => setAsking(null)}
        onConfirm={async () => {
          const n = asking;
          setAsking(null);
          if (n === null) return;
          setBusy(true);
          setLine(null);
          try {
            await beforeRestore?.();
            const at = typeof version === "function" ? version() : version;
            const reply = await apiRestoreFileVersion(documentId, n, at);
            setLine(reply.line);
            onRestored(reply);
            load();
          } catch (err) {
            setLine(refusalText(err).text);
          } finally {
            setBusy(false);
          }
        }}
      />
    </aside>
  );
}
