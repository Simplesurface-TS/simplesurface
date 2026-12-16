"use client";

/**
 * Edit & publish (B3): find a key on the left, edit it in the centre, see what it changes, its checks, Publish and
 * Versions on the right. Every key Moe has, from the host content store's one read of the keys.
 *
 * The left column: search, "My drafts (N)", and the keys grouped by where they show up. "New workflow" sits in the
 * Workflows group. A draft whose live changed says so and opens on its review.
 */

import { useState } from "react";
import { WORKFLOW_ID_RE } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";

import { newWorkflow } from "@/lib/moe-bench/workflow-steps";
import {
  btnClass,
  caps,
  colClass,
  colHead,
  colPad,
  DraftDot,
  linkClass,
  mono,
  rowOn,
} from "./bench-next-ui";
import { EntryEditor } from "./edit-editors";
import { useRecentRunsForKey } from "./runs-data";
import { ReviewColumn } from "./edit-review";
import type { EditScreenData, KeyEntry, KeyEntryGroup } from "./types";

export const KEYS_COPY = {
  search: "Find what Moe says or does",
  searchLabel: "Search everything Moe says and does",
  total: (n: number) => `Grouped by where it shows up. ${n} in all.`,
  myDrafts: (n: number) => `My drafts (${n})`,
  noDrafts: "No drafts. Edit a key and save it to make one.",
  nothing: 'Nothing matches. Try a word from what Moe says, such as "cover" or "chips".',
  loading: "Loading the keys…",
  liveChanged: "Live changed since your draft",
  review: "Review",
  readOnly: "Read-only: follows the slide layouts in code",
  newWorkflow: "New workflow",
  newName: "Name (lower-case letters, digits and dashes)",
  create: "Create",
  badName: "Lower-case letters, digits and dashes, starting with a letter.",
  taken: "A workflow with that name exists.",
  pick: "Pick a key on the left.",
} as const;

function filterGroups(
  groups: KeyEntryGroup[],
  query: string,
  draftsOnly: boolean
): KeyEntryGroup[] {
  const q = query.trim().toLowerCase();
  return groups
    .map((g) => ({
      ...g,
      entries: g.entries.filter(
        (e) =>
          (!draftsOnly || e.draft) &&
          (!q || `${e.name} ${e.key} ${g.name}`.toLowerCase().includes(q))
      ),
    }))
    .filter((g) => g.entries.length > 0);
}

/** "New workflow": a name, then its first draft. */
function NewWorkflow({
  data,
  onCreated,
}: {
  data: EditScreenData;
  onCreated: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    const id = name.trim();
    if (!WORKFLOW_ID_RE.test(id)) return setError(KEYS_COPY.badName);
    const key = `workflow:${id}`;
    if (data.store.rowOf(key)) return setError(KEYS_COPY.taken);
    setBusy(true);
    try {
      await data.store.save(key, { value: newWorkflow(id) });
      setOpen(false);
      setName("");
      onCreated(key);
    } catch (err) {
      setError(errorLine(err));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button type="button" className={`${linkClass} text-[12px]`} onClick={() => setOpen(true)}>
        + {KEYS_COPY.newWorkflow}
      </button>
    );
  return (
    <form
      className="flex flex-col gap-1 px-1.5 pb-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <input
        aria-label={KEYS_COPY.newName}
        placeholder="market-sizing"
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setError(null);
        }}
        className="h-[28px] rounded-md border border-paper-parchment bg-[var(--bn-field)] px-2 text-[12.5px]"
      />
      {error ? <span className="text-[12px] text-[var(--bn-bad-ink)]">{error}</span> : null}
      <span className="flex gap-1.5">
        <button type="submit" className={btnClass({ sm: true, primary: true })} disabled={busy}>
          {KEYS_COPY.create}
        </button>
        <button type="button" className={btnClass({ sm: true })} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </span>
    </form>
  );
}

function KeyList(props: {
  data: EditScreenData;
  currentKey: string;
  query: string;
  onQuery: (q: string) => void;
  onOpenKey: (id: string, review?: boolean) => void;
}) {
  const { data, query } = props;
  const [draftsOnly, setDraftsOnly] = useState(false);
  const draftCount = data.groups.reduce((n, g) => n + g.entries.filter((e) => e.draft).length, 0);
  const shown = filterGroups(data.groups, query, draftsOnly);
  const status = data.store.status;
  return (
    <aside className={colClass} aria-label="Everything Moe says and does">
      <div className={colHead}>
        <input
          className="bn-search h-[34px] w-full rounded-lg border border-paper-parchment bg-[var(--bn-field)] pl-[30px] pr-2.5 focus:outline-2 focus:-outline-offset-1 focus:outline-accent-amber"
          type="search"
          placeholder={KEYS_COPY.search}
          aria-label={KEYS_COPY.searchLabel}
          value={query}
          onChange={(e) => props.onQuery(e.target.value)}
        />
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px] text-ink-medium">
          <span>{KEYS_COPY.total(data.total)}</span>
          <button
            type="button"
            aria-pressed={draftsOnly}
            onClick={() => setDraftsOnly((v) => !v)}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 leading-5 ${
              draftsOnly
                ? "border-transparent bg-accent-amber/16 font-semibold text-[var(--bn-draft-ink)]"
                : "border-paper-parchment bg-paper-white text-ink-dark"
            }`}
          >
            <DraftDot inline />
            {KEYS_COPY.myDrafts(draftCount)}
          </button>
        </div>
      </div>
      <div>
        {status === "loading" ? (
          <div className={`${colPad} text-ink-medium`}>{KEYS_COPY.loading}</div>
        ) : shown.length === 0 ? (
          <div className={`${colPad} text-ink-medium`}>
            {draftsOnly && !query.trim() ? KEYS_COPY.noDrafts : KEYS_COPY.nothing}
          </div>
        ) : (
          shown.map((g) => (
            <div key={g.name} className="px-2 pb-1 pt-1.5" role="group" aria-label={g.name}>
              <div className="flex justify-between px-1.5 pb-1 pt-1.5">
                <span className={caps}>{g.name}</span>
                <span className="text-[12px] text-ink-medium">{g.entries.length}</span>
              </div>
              {g.entries.map((e) => (
                <KeyRow
                  key={e.id}
                  e={e}
                  on={e.id === props.currentKey}
                  onOpenKey={props.onOpenKey}
                />
              ))}
              {g.name === "Workflows" && !draftsOnly ? (
                <div className="px-1.5 pt-1">
                  <NewWorkflow data={data} onCreated={(k) => props.onOpenKey(k)} />
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

function KeyRow({
  e,
  on,
  onOpenKey,
}: {
  e: KeyEntry;
  on: boolean;
  onOpenKey: (id: string, review?: boolean) => void;
}) {
  return (
    <div className={`rounded-md ${on ? rowOn : "hover:bg-paper-sand"}`}>
      <button
        type="button"
        data-key={e.id}
        aria-current={on ? "true" : undefined}
        onClick={() => onOpenKey(e.id)}
        className="flex w-full flex-col border-0 bg-transparent px-2 py-1.5 text-left"
      >
        <span className="flex items-center gap-1.5 text-ink-black">
          {e.draft ? <DraftDot /> : null}
          {e.name}
        </span>
        <span className={mono}>{e.key}</span>
        {e.locked ? (
          <span className="text-[12px] text-ink-medium">{KEYS_COPY.readOnly}</span>
        ) : null}
      </button>
      {e.review ? (
        <div className="px-2 pb-1.5 text-[12px] text-[var(--bn-draft-ink)]">
          {KEYS_COPY.liveChanged} ·{" "}
          <button type="button" className={linkClass} onClick={() => onOpenKey(e.id, true)}>
            {KEYS_COPY.review}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function EditScreen(props: {
  data: EditScreenData;
  currentKey: string;
  query: string;
  onQuery: (q: string) => void;
  onOpenKey: (id: string) => void;
  onOpenRun: (id: string) => void;
}) {
  const { data, currentKey } = props;
  const [reviewOpen, setReviewOpen] = useState<string | null>(null);
  // The editor's own words on what each draft changes: the publish note (never a sentence we make up).
  const [notes, setNotes] = useState<Record<string, string>>({});
  const entry = data.groups.flatMap((g) => g.entries).find((e) => e.id === currentKey) ?? null;
  // The runs this key shaped (B4): a single key's only (the budgets entry edits 40).
  const recentRuns = useRecentRunsForKey(entry?.keys.length === 1 ? entry.keys[0]! : null);
  const open = (id: string, review = false) => {
    setReviewOpen(review ? id : null);
    props.onOpenKey(id);
  };
  return (
    <>
      <KeyList
        data={data}
        currentKey={currentKey}
        query={props.query}
        onQuery={props.onQuery}
        onOpenKey={open}
      />
      <section className={colClass} aria-label="Editor">
        {entry ? (
          <EntryEditor
            key={entry.id}
            entry={entry}
            store={data.store}
            reviewOpen={reviewOpen === entry.id}
            onToggleReview={() => setReviewOpen((v) => (v === entry.id ? null : entry.id))}
            recentRuns={recentRuns}
            onOpenRun={props.onOpenRun}
          />
        ) : data.store.status === "ready" ? (
          <div className={`${colPad} text-ink-medium`}>{KEYS_COPY.pick}</div>
        ) : null}
      </section>
      <ReviewColumn
        key={entry?.id ?? "none"}
        entry={entry}
        store={data.store}
        note={entry ? (notes[entry.id] ?? "") : ""}
        onNote={(t) => entry && setNotes((n) => ({ ...n, [entry.id]: t }))}
      />
    </>
  );
}
