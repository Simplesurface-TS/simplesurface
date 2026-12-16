"use client";

/**
 * The drafts tray (Build mode; the EditTray board): "N draft changes" with Run tests & evals and Publish in the
 * workflow row, and under it one row per drafted key (kind, the nodes that use it, the key and what changed, status)
 * with Open and Discard. It hides when there are no drafts.
 *
 * Open goes to the inspector's Slots tab, focused on the key (and its skill section); a key no node uses (the
 * settings) opens its editor in the row.
 *
 * A draft whose live value changed since it was drafted, or that a refused publish named, reads "Live changed since
 * your draft · Review", and Publish stays off until each such draft is reviewed: Review opens its editor on the base,
 * live and draft side by side, where the admin keeps the draft on the new live (or edits, resets or discards it).
 */

import { useState } from "react";
import type { ContentKeyRow } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { Banner, KindChip, NameAndKey, Pill, btnClass } from "./bench-ui";
import { HereLine } from "./bench-tour";
import {
  needsReview,
  publishBlock,
  changeLine,
  currentValue,
  draftStatus,
  keyLabel,
  kindChipOf,
  nodeLabel,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import { ContentEditor } from "./content-editor";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export const TRAY_COPY = {
  count: (n: number) => `${n} draft ${n === 1 ? "change" : "changes"}`,
  run: "Run tests & evals",
  publish: "Publish",
  versions: "Versions",
  open: "Open",
  discard: "Discard",
  discardAll: "Discard all",
  head: ["Kind", "Used by", "What changed", "Status"] as const,
  changedLive: "Live changed since your draft",
  review: "Review",
  conflict: "Someone else published this key first",
  notes: (live: number) => [
    [
      "Live content.",
      "Prompts, skills, copy, model picks, settings, rules and sandboxed code. Each draft must pass its automatic tests before it can go live.",
    ],
    [
      "Order.",
      "Run tests & evals, then Publish. Publish stays off until every automatic test passes; evals show what changes, they don't block.",
    ],
    [
      "Drafts are yours.",
      `Only your docked chat uses them while Draft is on. Everyone else runs live (v${live}).`,
    ],
  ],
  publishOff: "Publish turns on once every draft's automatic tests pass.",
  noPermission: "Publishing needs the publish permission.",
  publishReview:
    "Publish is off until every draft marked “Live changed since your draft” is reviewed.",
  discardOneTitle: "Discard this draft?",
  discardOneBody:
    "Your draft of this one goes, and the docked chat runs on live content for it again. This can't be undone.",
  discardAllTitle: (n: number) => `Discard all ${n} drafts?`,
  discardAllBody:
    "Every draft of yours goes, and the docked chat runs on live content again. This can't be undone.",
  storeOff:
    "The content store is off on this server (MOE_CONTENT_STORE=0): every user gets the built-in defaults from the code. Drafts can still be edited and tested; Publish and Roll back are off.",
  routesMissing: "The content store routes are not on this server yet: editing is off.",
  noSlot: "no node (a setting)",
} as const;

/** The workflow row's right side in Build: the count (opens the tray), Run tests & evals, Publish, Versions. */
export function DraftsBar({
  store,
  trayOpen,
  onToggleTray,
  onRunTests,
  onPublish,
  onVersions,
}: {
  store: ContentStore;
  trayOpen: boolean;
  onToggleTray: () => void;
  onRunTests: () => void;
  onPublish: () => void;
  onVersions: () => void;
}) {
  if (store.status === "missing")
    return <span className="text-xs text-[var(--bench-ink-3)]">{TRAY_COPY.routesMissing}</span>;
  if (store.status !== "ready") return null;
  const n = store.drafts.length;
  const block = publishBlock(store);
  const why =
    block === "store_off"
      ? TRAY_COPY.storeOff
      : block === "review"
        ? TRAY_COPY.publishReview
        : block === "tests"
          ? TRAY_COPY.publishOff
          : undefined;
  // No drafts: the bar hides (EditTray); only Versions stays.
  if (n === 0)
    return (
      <div data-testid="drafts-bar" className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onVersions} className={btnClass("secondary")}>
          {TRAY_COPY.versions}
        </button>
      </div>
    );
  return (
    <div data-testid="drafts-bar" className="flex flex-wrap items-center gap-2">
      {n > 0 ? (
        <button
          type="button"
          aria-expanded={trayOpen}
          onClick={onToggleTray}
          className="inline-flex h-[26px] items-center rounded-full bg-[var(--bench-amber-bg)] px-2.5 text-xs font-semibold text-[var(--bench-amber-ink)]"
        >
          {TRAY_COPY.count(n)}
        </button>
      ) : null}
      <button
        type="button"
        disabled={n === 0}
        onClick={onRunTests}
        className={btnClass("secondary")}
      >
        {TRAY_COPY.run}
      </button>
      {block === "no_permission" ? (
        <span data-testid="publish-no-permission" className="text-xs text-[var(--bench-ink-3)]">
          {TRAY_COPY.noPermission}
        </span>
      ) : (
        <button
          type="button"
          data-testid="publish-open"
          disabled={block !== null}
          data-block={block ?? ""}
          title={why}
          onClick={onPublish}
          className={btnClass("primary")}
        >
          {TRAY_COPY.publish}
        </button>
      )}
      <button type="button" onClick={onVersions} className={btnClass("secondary")}>
        {TRAY_COPY.versions}
      </button>
    </div>
  );
}

function Row({
  row,
  store,
  onOpen,
}: {
  row: ContentKeyRow;
  store: ContentStore;
  onOpen: (row: ContentKeyRow) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = row.draft!;
  const nodes = [...new Set(row.slots.map((s) => s.nodeId))];
  const status = draftStatus(row);
  const conflict = store.conflicts.has(row.key);
  const editingHere = store.editor?.key === row.key && row.slots.length === 0;
  return (
    <>
      <ConfirmDialog
        open={confirming}
        title={TRAY_COPY.discardOneTitle}
        description={TRAY_COPY.discardOneBody}
        confirmLabel={TRAY_COPY.discard}
        busy={busy}
        testId="discard-one-confirm"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setBusy(true);
          setError(null);
          store
            .discard(row.key)
            .catch((err: unknown) => setError(errorLine(err)))
            .finally(() => {
              setBusy(false);
              setConfirming(false);
            });
        }}
      />
      <tr
        data-testid="tray-row"
        data-key={row.key}
        className="border-t border-[var(--bench-line)] align-top"
      >
        <td className="py-2 pr-3">
          <KindChip kind={kindChipOf(row.key)} />
        </td>
        <td className="py-2 pr-3">
          {nodes.length === 0 ? (
            <span className="text-[var(--bench-ink-3)]">{TRAY_COPY.noSlot}</span>
          ) : (
            nodes.map((id) => (
              <div key={id}>
                <NameAndKey name={nodeLabel(id)} techKey={id} />
              </div>
            ))
          )}
        </td>
        <td className="py-2 pr-3">
          <NameAndKey name={row.label || keyLabel(row.key)} techKey={row.key} />
          <span className="block text-[var(--bench-ink-2)]">
            {changeLine(row.live ?? row.default, currentValue(row), draft.value === null)}
          </span>
        </td>
        <td className="py-2 pr-3">
          <span className="flex flex-col items-start gap-1">
            <Pill
              tone={status === "tests pass" ? "ran" : status === "not tested" ? "plain" : "red"}
            >
              {status}
            </Pill>
            {needsReview(row, store.conflicts) ? (
              <span
                data-testid="tray-review"
                className="inline-flex flex-wrap items-center gap-1 text-[var(--bench-amber-ink)]"
              >
                {conflict ? (
                  <span data-testid="tray-conflict" className="text-[var(--bench-red-ink)]">
                    {`${TRAY_COPY.conflict} · `}
                  </span>
                ) : null}
                <span>{`${TRAY_COPY.changedLive} · `}</span>
                <button
                  type="button"
                  onClick={() => onOpen(row)}
                  className="font-semibold underline underline-offset-2"
                >
                  {TRAY_COPY.review}
                </button>
              </span>
            ) : null}
          </span>
        </td>
        <td className="whitespace-nowrap py-2 text-right">
          <span className="inline-flex gap-1.5">
            <button
              type="button"
              onClick={() => onOpen(row)}
              className={btnClass("secondary", true)}
            >
              {TRAY_COPY.open}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(true)}
              className={btnClass("secondary", true)}
            >
              {TRAY_COPY.discard}
            </button>
          </span>
        </td>
      </tr>
      {error ? (
        <tr>
          <td colSpan={5}>
            <Banner tone="red">{error}</Banner>
          </td>
        </tr>
      ) : null}
      {editingHere ? (
        <tr>
          <td colSpan={5} className="pb-2">
            <ContentEditor
              key={`${row.key}-${store.editor!.nonce}`}
              row={row}
              store={store}
              conflict={conflict}
              onClose={store.closeEditor}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** The tray: one row per drafted key. Nothing when there are no drafts. */
export function DraftsTray({
  store,
  onOpen,
}: {
  store: ContentStore;
  /** Open a key: to its node's Slots tab, or (no node uses it) its editor in the row. */
  onOpen: (row: ContentKeyRow) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (store.status !== "ready" || store.drafts.length === 0) return null;
  const live = store.data!.liveVersion;
  return (
    <section
      aria-label="Drafts"
      data-testid="drafts-tray"
      className="box-border rounded-[10px] border border-[var(--bench-line)] bg-white p-3"
    >
      <ConfirmDialog
        open={confirming}
        title={TRAY_COPY.discardAllTitle(store.drafts.length)}
        description={TRAY_COPY.discardAllBody}
        confirmLabel={TRAY_COPY.discardAll}
        busy={busy}
        testId="discard-all-confirm"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setBusy(true);
          setError(null);
          store
            .discardAll()
            .catch((err: unknown) => setError(errorLine(err, "Could not discard the drafts.")))
            .finally(() => {
              setBusy(false);
              setConfirming(false);
            });
        }}
      />
      <HereLine id="drafts" className="mb-2" />
      {error ? (
        <Banner tone="red" className="mb-2">
          {error}
        </Banner>
      ) : null}
      <table className="w-full border-collapse text-xs leading-[18px]">
        <thead>
          <tr className="text-left text-[var(--bench-ink-3)]">
            {TRAY_COPY.head.map((h) => (
              <th key={h} className="pb-1.5 pr-3 font-semibold">
                {h}
              </th>
            ))}
            <th className="pb-1.5 text-right">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                className={btnClass("secondary", true)}
              >
                {TRAY_COPY.discardAll}
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {store.drafts.map((r) => (
            <Row key={r.key} row={r} store={store} onOpen={onOpen} />
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex flex-col gap-0.5 text-xs text-[var(--bench-ink-2)]">
        {TRAY_COPY.notes(live).map(([b, t]) => (
          <p key={b} className="m-0">
            <b className="font-semibold text-[var(--bench-ink)]">{b}</b> {t}
          </p>
        ))}
      </div>
    </section>
  );
}

/** Where Open goes for a key: its first slot's node, or nowhere (edited in the tray). */
export function openTarget(row: ContentKeyRow): { node: string; section?: string } | null {
  const s = row.slots[0];
  return s ? { node: s.nodeId, ...(s.section ? { section: s.section } : {}) } : null;
}
