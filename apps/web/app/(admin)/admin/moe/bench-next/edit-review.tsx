"use client";

/**
 * Edit & publish's right column: what the draft changes (in the editor's own words, which become the publish note),
 * the draft against live, the contract checks from the save, Publish, and Versions.
 *
 * Publish takes every pending draft you have (the open entry's and the others), shows each one's diff, and sends them
 * together as one version (`keys` names exactly those listed), as the old Bench's tray does. Only what the server
 * blocks blocks it: a failing contract check, or a draft whose live changed until it is reviewed and saved again.
 * The image switch (never a draft) and read-only keys are left out.
 */

import { useCallback, useEffect, useState } from "react";
import type {
  ContentKeyRow,
  DiffResponse,
  VersionRow,
  VersionsResponse,
} from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import {
  changeLine,
  currentValue,
  diffContentVersions,
  keyLabel,
  lineDiff,
  listContentVersions,
  runContentTests,
  wordDiff,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import type { PublishTarget } from "@/lib/moe-bench/publish-flow";
import { asText } from "@/lib/moe-bench/value-field";

import {
  btnClass,
  ChecksSection,
  Diff,
  linkClass,
  mono,
  Pill,
  PublishBlock,
  Sec,
} from "./bench-next-ui";
import { IMAGE_SWITCH, settingUnit } from "./edit-editors";
import { PublishDialog } from "./publish-dialog";
import type { CheckLine, DiffPart, KeyEntry } from "./types";

export const REVIEW_COPY = {
  noDraft: "Nothing yet: no draft.",
  notePlaceholder:
    "In your words: what changes for the analyst. It goes with the publish as its note.",
  noteLabel: "What this changes, in your words",
  storeOff: "The content store is off on this server, so nothing publishes here.",
  review: "Live changed since your draft. Review it and save it again, then publish.",
  untested: "This draft has no checks yet. Run them, then publish.",
  fails: (ids: string[]) =>
    `${ids.length} ${ids.length === 1 ? "check fails" : "checks fail"}: ${ids.join(", ")}. Change the draft and save it again.`,
  onSave: "On every save",
  versionsNote:
    "Each version holds every key as it was. Roll back makes a new version from an old one.",
  compare: "Compare two versions: tick two.",
  compareTitle: (a: number, b: number) => `v${a} → v${b}`,
  noDiff: "No key differs between these two versions.",
  more: "Older versions",
  loading: "Loading versions…",
  defaults: "Built-in defaults",
  /** Under Publish: how many drafts it takes, when that is more than the open one. */
  publishAll: (n: number) => `Publishes all ${n} of your drafts together, as one version.`,
  /** Under Publish when the open entry has no draft but others do. */
  publishOthers: (n: number) =>
    `This key has no draft. Publish takes your ${n} other ${n === 1 ? "draft" : "drafts"}.`,
} as const;

/** The draft's value for a diff: a reset reads as the default. */
const draftValue = (r: ContentKeyRow): unknown =>
  r.draft ? (r.draft.value === null ? r.default : r.draft.value) : undefined;

const CONTEXT = 60;
/** Past this many words a side, prose is diffed by line. */
const WORDS_MAX = 1500;
const clipStart = (t: string) => (t.length > CONTEXT ? `…${t.slice(-CONTEXT)}` : t);
const clipEnd = (t: string) => (t.length > CONTEXT ? `${t.slice(0, CONTEXT)}…` : t);

/** A key's draft against live, as diff parts: words for prose, lines for lists and JSON, before → after for numbers. */
export function draftDiff(r: ContentKeyRow, multi = false): DiffPart[] {
  const before = currentValue(r, false);
  const after = draftValue(r);
  const head: DiffPart[] = multi ? [{ kind: "text", text: `${r.label}: ` }] : [];
  if (typeof before === "number" || typeof after === "number") {
    const u = settingUnit(r);
    const w = (v: unknown) => (typeof v === "number" ? u.words(v) : "—");
    return [
      ...head,
      { kind: "del", text: w(before) },
      { kind: "text", text: " " },
      { kind: "add", text: w(after) },
    ];
  }
  const words = (t: string) => t.match(/\S+/g)?.length ?? 0;
  if (
    typeof before === "string" &&
    typeof after === "string" &&
    words(before) <= WORDS_MAX &&
    words(after) <= WORDS_MAX
  ) {
    const ops = wordDiff(before, after);
    const ctx = (t: string, i: number): string =>
      i === 0
        ? clipStart(t)
        : i === ops.length - 1
          ? clipEnd(t)
          : t.length > 2 * CONTEXT
            ? `${t.slice(0, CONTEXT)} … ${t.slice(-CONTEXT)}`
            : t;
    return [
      ...head,
      ...ops.map(
        (o, i): DiffPart =>
          o.op === "same" ? { kind: "ctx", text: ctx(o.text, i) } : { kind: o.op, text: o.text }
      ),
    ];
  }
  const { ops } = lineDiff(asText(before), asText(after));
  const out: DiffPart[] = [...head];
  let gap = false;
  ops.forEach((o, i) => {
    const near = ops.slice(Math.max(0, i - 1), i + 2).some((x) => x.op !== "same");
    if (!near) {
      if (!gap && out.length) out.push({ kind: "ctx", text: "…" }, { kind: "break" });
      gap = true;
      return;
    }
    gap = false;
    out.push(
      o.op === "same"
        ? { kind: "ctx", text: o.text }
        : { kind: o.op, text: `${o.op === "add" ? "+ " : "− "}${o.text}` },
      { kind: "break" }
    );
  });
  return out;
}

/**
 * Why Publish is shut for these drafts, or null when it opens. Only what the server blocks blocks it. With more than
 * one draft, the line names the drafts that hold it.
 */
export function publishBlockedReason(
  drafts: readonly ContentKeyRow[],
  store: Pick<ContentStore, "data" | "conflicts">
): string | null {
  if (!store.data?.storeOn) return REVIEW_COPY.storeOff;
  const which = (held: readonly ContentKeyRow[]) =>
    drafts.length > 1 ? ` (${held.map((r) => r.label).join(", ")})` : "";
  const moved = drafts.filter((r) => r.draft!.changedLive || store.conflicts.has(r.key));
  if (moved.length) return `${REVIEW_COPY.review}${which(moved)}`;
  const untested = drafts.filter((r) => r.draft!.tests.length === 0);
  if (untested.length) return `${REVIEW_COPY.untested}${which(untested)}`;
  const failingRows = drafts.filter((r) => r.draft!.tests.some((t) => !t.ok));
  const failing = failingRows.flatMap((r) => r.draft!.tests.filter((t) => !t.ok).map((t) => t.id));
  return failing.length ? `${REVIEW_COPY.fails([...new Set(failing)])}${which(failingRows)}` : null;
}

/** Every draft Publish takes: the drafts the store holds, less the image switch and read-only keys (never drafts). */
function publishableDrafts(store: Pick<ContentStore, "data">): ContentKeyRow[] {
  return (store.data?.keys ?? []).filter(
    (r) => r.draft && !r.readOnly && r.key !== IMAGE_SWITCH.key
  );
}

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
};

function checkLines(drafts: readonly ContentKeyRow[], multi: boolean): CheckLine[] {
  return drafts.flatMap((r) =>
    r
      .draft!.tests // Many keys at once (the budgets): only what fails or warns, so the grid's 40 checks don't drown it.
      .filter((t) => !multi || !t.ok || t.warn)
      .map(
        (t): CheckLine => ({
          ok: t.ok,
          ...(t.warn ? { warn: true } : {}),
          text: `${multi ? `${r.label}: ` : ""}${t.why ?? t.id}`,
          id: t.id,
        })
      )
  );
}

function WhatChanges({
  drafts,
  note,
  onNote,
}: {
  drafts: readonly ContentKeyRow[];
  note: string;
  onNote: (t: string) => void;
}) {
  return (
    <Sec title="What this changes">
      <textarea
        aria-label={REVIEW_COPY.noteLabel}
        placeholder={REVIEW_COPY.notePlaceholder}
        value={note}
        maxLength={500}
        rows={2}
        onChange={(e) => onNote(e.target.value)}
        className="w-full resize-y rounded-md border border-paper-parchment bg-[var(--bn-field)] px-2 py-1.5 text-[13px] focus:outline-2 focus:-outline-offset-1 focus:outline-accent-amber"
      />
      <div className="mt-1 text-[12px] text-ink-medium">
        {drafts.map((r) => (
          <div key={r.key}>
            {drafts.length > 1 ? `${r.label}: ` : ""}
            {changeLine(currentValue(r, false), draftValue(r), r.draft!.value === null, r.key)}
          </div>
        ))}
      </div>
    </Sec>
  );
}

function whoOf(v: VersionRow): string {
  return v.who?.name || v.who?.email || "—";
}

function whenOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
}

/** A version's note, else the labels of the keys it changed. */
function noteOf(v: VersionRow): string {
  if (v.version === 0) return REVIEW_COPY.defaults;
  if (v.note) return v.note;
  const names = v.changes.map((c) => keyLabel(c.key));
  return names.length > 2
    ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
    : names.join(", ");
}

function CompareView({ a, b }: { a: number; b: number }) {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setDiff(null);
    diffContentVersions(a, b)
      .then((d) => !gone && setDiff(d))
      .catch((err: unknown) => !gone && setError(errorLine(err, "Could not read the difference.")));
    return () => {
      gone = true;
    };
  }, [a, b]);
  return (
    <div
      className="mt-2 rounded-md border border-paper-sand bg-[var(--bn-field)] px-2.5 py-2 text-[12.5px]"
      data-testid="bn-compare"
    >
      <div className="mb-1 font-semibold">{REVIEW_COPY.compareTitle(a, b)}</div>
      {error ? <div className="text-[var(--bn-bad-ink)]">{error}</div> : null}
      {diff && diff.keys.length === 0 ? (
        <div className="text-ink-medium">{REVIEW_COPY.noDiff}</div>
      ) : null}
      {diff?.keys.map((k) => (
        <div key={k.key} className="py-0.5">
          {keyLabel(k.key)}{" "}
          <span className="text-ink-medium">· {changeLine(k.a, k.b, false, k.key)}</span>
          <div className={mono}>{k.key}</div>
        </div>
      ))}
    </div>
  );
}

export function VersionsSection({
  store,
  refreshKey,
  onRollback,
}: {
  store: Pick<ContentStore, "data">;
  /** Bumped after a publish or roll back, so the list reads again. */
  refreshKey: number;
  onRollback: (version: number, liveVersion: number) => void;
}) {
  const [data, setData] = useState<VersionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const PAGE = 10;
  const load = useCallback(async (before?: number) => {
    try {
      const res = await listContentVersions({
        limit: PAGE,
        ...(before !== undefined ? { before } : {}),
      });
      setData((d) =>
        before !== undefined && d ? { ...res, versions: [...d.versions, ...res.versions] } : res
      );
      setError(null);
    } catch (err) {
      setError(errorLine(err, "Could not load the versions."));
    }
  }, []);
  const liveSeen = store.data?.liveVersion;
  useEffect(() => {
    void load();
  }, [load, refreshKey, liveSeen]);
  const canRollBack = store.data?.canPublish === true && store.data.storeOn;
  const live = data?.liveVersion ?? null;
  const versions = data?.versions ?? [];
  const last = versions.at(-1);
  const toggle = (v: number) =>
    setPicked((p) =>
      p.includes(v) ? p.filter((x) => x !== v) : [...p, v].slice(-2).sort((x, y) => x - y)
    );
  return (
    <Sec title="Versions">
      <div className="mb-1 text-[12px] text-ink-medium">{REVIEW_COPY.versionsNote}</div>
      {error ? <div className="text-[12px] text-[var(--bn-bad-ink)]">{error}</div> : null}
      {!data && !error ? (
        <div className="text-[12px] text-ink-medium">{REVIEW_COPY.loading}</div>
      ) : null}
      {versions.map((v, i) => (
        <div
          key={v.version}
          data-version={v.version}
          className={`flex items-center gap-2 py-1.5 ${i === 0 ? "" : "border-t border-paper-sand"}`}
        >
          <input
            type="checkbox"
            aria-label={`Compare v${v.version}`}
            checked={picked.includes(v.version)}
            onChange={() => toggle(v.version)}
          />
          <span className="w-[42px] font-semibold">{`v${v.version}`}</span>
          <span className="min-w-0 flex-1">
            {`${whenOf(v.at)} · ${whoOf(v)}`}
            <div className="text-[12px] text-ink-medium">{noteOf(v)}</div>
          </span>
          {v.version === live ? (
            <Pill tone="live">Live</Pill>
          ) : canRollBack && live !== null ? (
            <button
              type="button"
              className={btnClass({ sm: true })}
              onClick={() => onRollback(v.version, live)}
            >
              Roll back
            </button>
          ) : null}
        </div>
      ))}
      {last && last.version > 0 && versions.length % PAGE === 0 ? (
        <button type="button" className={linkClass} onClick={() => void load(last.version)}>
          {REVIEW_COPY.more}
        </button>
      ) : null}
      {picked.length === 2 ? (
        <CompareView a={picked[0]!} b={picked[1]!} />
      ) : versions.length > 1 ? (
        <div className="mt-1 text-[12px] text-ink-medium">{REVIEW_COPY.compare}</div>
      ) : null}
    </Sec>
  );
}

export function ReviewColumn({
  entry,
  store,
  note,
  onNote,
}: {
  entry: KeyEntry | null;
  store: ContentStore;
  note: string;
  onNote: (t: string) => void;
}) {
  const [dialog, setDialog] = useState<PublishTarget | null>(null);
  const [versionsKey, setVersionsKey] = useState(0);
  const [running, setRunning] = useState(false);
  const [ranAt, setRanAt] = useState<string | null>(null);
  const rows = (entry?.keys ?? [])
    .map((k) => store.rowOf(k))
    .filter((r): r is ContentKeyRow => !!r);
  // The image switch publishes at once and the layout menu is read-only: neither ever goes through a draft (R5, R7),
  // even one saved on the old Bench.
  const draftPath = !!entry && entry.id !== IMAGE_SWITCH.key && !entry.locked;
  const drafts = draftPath ? rows.filter((r) => r.draft) : [];
  const multi = rows.length > 1;
  const canPublish = store.data?.canPublish === true;
  // Publish takes every pending draft, not only this entry's: one version, as the old Bench's tray publishes.
  const pending = publishableDrafts(store);
  const blocked = pending.length ? publishBlockedReason(pending, store) : null;
  const publishLine =
    pending.length > drafts.length
      ? drafts.length
        ? REVIEW_COPY.publishAll(pending.length)
        : REVIEW_COPY.publishOthers(pending.length)
      : undefined;
  const latest = drafts
    .map((r) => r.draft!.updatedAt)
    .sort()
    .at(-1);

  const runAgain = async () => {
    setRunning(true);
    try {
      await runContentTests();
      setRanAt(new Date().toISOString());
      await store.refresh();
    } finally {
      setRunning(false);
    }
  };

  return (
    <aside
      className="flex min-h-0 flex-col overflow-auto rounded-lg border border-paper-parchment bg-block-bg"
      aria-label="What your draft changes"
    >
      <div>
        {drafts.length === 0 ? (
          <Sec title="What this changes">
            <span className="text-ink-medium">{REVIEW_COPY.noDraft}</span>
          </Sec>
        ) : (
          <>
            <WhatChanges drafts={drafts} note={note} onNote={onNote} />
            <Sec title="Your draft vs live">
              <Diff
                parts={drafts.flatMap((r, i) => [
                  ...(i ? [{ kind: "break" } as DiffPart] : []),
                  ...draftDiff(r, multi),
                ])}
              />
            </Sec>
            <ChecksSection
              checks={{
                ranAt: hhmm(ranAt ?? latest ?? ""),
                runAgain: true,
                groups: [{ heading: REVIEW_COPY.onSave, lines: checkLines(drafts, multi) }],
              }}
              onRunAgain={() => void runAgain()}
              busy={running}
            />
          </>
        )}
      </div>
      {pending.length ? (
        <PublishBlock
          canPublish={canPublish}
          blockedReason={blocked}
          {...(publishLine ? { footer: publishLine } : {})}
          onPublish={() =>
            setDialog({
              kind: "publish",
              drafts: pending,
              liveVersion: store.data?.liveVersion ?? 0,
            })
          }
        />
      ) : !canPublish && store.data ? (
        <PublishBlock canPublish={false} />
      ) : null}
      <VersionsSection
        store={store}
        refreshKey={versionsKey}
        onRollback={(version, liveVersion) => setDialog({ kind: "rollback", version, liveVersion })}
      />
      {dialog ? (
        <PublishDialog
          target={dialog}
          store={store}
          note={dialog.kind === "publish" ? note : ""}
          diffOf={(r) => draftDiff(r)}
          onClose={() => setDialog(null)}
          onDone={(published) => {
            setVersionsKey((n) => n + 1);
            if (published !== undefined && dialog.kind === "publish") onNote("");
          }}
        />
      ) : null}
    </aside>
  );
}
