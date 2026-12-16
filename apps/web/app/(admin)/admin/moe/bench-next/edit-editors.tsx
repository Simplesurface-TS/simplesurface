"use client";

/**
 * Edit & publish's centre column: the editor for the open entry, fitted to its value type.
 *
 * - text, list, table, model, a named-values setting and json: the shared value field (lib/moe-bench/value-field.tsx,
 *   the old Bench's content editor), with Save draft, Discard draft and Reset to default for this key only (Reset
 *   shows when the key has a stored override and a repo default: it saves a draft that removes the override, published like any change);
 * - a number setting: one field in its unit, money in dollars, inside the key's range;
 * - the research budgets: one grid for the 40 limits;
 * - a workflow: its step list, its definition as JSON, then "Try the draft" (draft against live on cases the admin
 *   types, from a button only); "New workflow" sits in the Workflows group;
 * - the image switch: Off / On, published at once after our own confirm, never a draft (R5);
 * - a read-only key (the slide layout menu): shown, never edited (R7).
 */

import { useState, type ReactNode } from "react";
import type { ContentKeyRow, ContentTestResult, ContentValue } from "@simplesurface/shared";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { errorLine } from "@/lib/moe-bench/bench-api";
import {
  currentValue,
  diffContentVersions,
  flipSwitch,
  publishRefusal,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import { ValueField, asText, type FieldLook } from "@/lib/moe-bench/value-field";
import { BudgetTable } from "@/lib/moe-bench/budget-editor";
import { WorkflowSteps } from "@/lib/moe-bench/workflow-step-list";
import { nameOfKey } from "@/lib/moe-bench/workflow-steps";

import {
  btnClass,
  caps,
  colPad,
  edTitle,
  linkClass,
  mono,
  Pill,
  Switch,
  whereClass,
} from "./bench-next-ui";
import { RESEARCH_BUDGETS, kindLabelOf } from "./edit-data";
import type { KeyEntry } from "./types";
import { WorkflowTry } from "./workflow-try";

/** The one switch (A4): flipping it publishes straight to live, after our own confirm. */
export const IMAGE_SWITCH = { id: "images", key: "setting:image.enabled" } as const;

export const EDIT_COPY = {
  saveDraft: "Save draft",
  discardDraft: "Discard draft",
  resetDraft: "Reset to default",
  resetTitle:
    "Save a draft that removes the stored value, so the default applies once it is published.",
  saving: "Saving…",
  notSaved: "Not saved",
  badJson: "That isn't valid JSON.",
  saveLine:
    "Checks run when you save. Your draft is used only in bench workspaces until you publish.",
  liveChanged: "Live changed since your draft",
  review: "Review",
  reviewTitle: "Where your draft started, live now, and your draft",
  keep: (v: number) => `Keep my draft on live v${v}`,
  readOnly: "Read-only here: it changes only with the slide layouts in code.",
  whatMoeReads: "What Moe reads",
  definition: "Definition",
  imageOn: "Image drawing is on for everyone.",
  imageOff: "Image drawing is off for everyone.",
  imageAsk: (on: boolean) => (on ? "Turn image drawing on?" : "Turn image drawing off?"),
  imageBody: (on: boolean) =>
    on ? "Turns image drawing on for everyone now." : "Turns image drawing off for everyone now.",
  imageConfirm: (on: boolean) => (on ? "Turn on" : "Turn off"),
  imageNote:
    "Goes live at once, with no draft. It shows in Versions and rolls back like any publish.",
  noSwitch: "You can't publish from this account, so you can't switch this.",
  storeOff: "The content store is off on this server, so this can't switch here.",
  moved: "Someone published just now. Here is the latest; try again.",
  recentRuns: "Recent runs this key shaped",
} as const;

const FIELD =
  "w-full rounded-md border border-paper-parchment bg-[var(--bn-field)] px-3 py-2 text-[13px] leading-[1.55] text-ink-black focus:outline-2 focus:-outline-offset-1 focus:outline-accent-amber";

const LOOK: FieldLook = {
  field: FIELD,
  button: btnClass({ sm: true }),
  mono,
  hint: "text-[12px] text-ink-medium",
};

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
};

function EditorHead(props: { entry: KeyEntry; rows: readonly ContentKeyRow[]; where?: string }) {
  const { entry, rows } = props;
  const row = rows[0];
  const drafted = rows.filter((r) => r.draft);
  const saved = drafted
    .map((r) => r.draft!.updatedAt)
    .sort()
    .at(-1);
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={edTitle}>{entry.name}</h2>
          <div className={mono}>{entry.key}</div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {row ? <Pill>{kindLabelOf(row)}</Pill> : null}
          {row?.group ? <Pill>{row.group}</Pill> : null}
          {drafted.length ? (
            <Pill tone="draft">{`Your draft${saved ? ` · saved ${hhmm(saved)}` : ""}`}</Pill>
          ) : row ? (
            <Pill tone="live">{`Live · v${row.liveVersion}`}</Pill>
          ) : null}
        </div>
      </div>
      {props.where ? <div className={whereClass}>{props.where}</div> : null}
    </>
  );
}

/** Live moved under the draft: the line, and the review (where it started, live now, the draft) to re-save it. */
function ReviewLine({
  row,
  store,
  open,
  onToggle,
}: {
  row: ContentKeyRow;
  store: Pick<ContentStore, "save">;
  open: boolean;
  onToggle: () => void;
}) {
  const [base, setBase] = useState<unknown>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const from = row.draft?.baseVersion;
  const load = () => {
    if (from === undefined || base !== undefined) return;
    diffContentVersions(from, row.liveVersion)
      .then((d) => {
        const k = d.keys.find((x) => x.key === row.key);
        setBase(k ? k.a : (row.live ?? row.default));
      })
      .catch((err: unknown) => setError(errorLine(err, "Could not read where it started.")));
  };
  const cols: [string, unknown][] = [
    [`Started from · v${from ?? "?"}`, base],
    [`Live now · v${row.liveVersion}`, row.live ?? row.default],
    ["Your draft", row.draft?.value === null ? row.default : row.draft?.value],
  ];
  return (
    <div
      className="mb-3 rounded-md bg-accent-amber/16 px-2.5 py-2 text-[12.5px]"
      data-testid="bn-review"
    >
      <span className="font-semibold text-[var(--bn-draft-ink)]">{EDIT_COPY.liveChanged}</span>
      {" · "}
      <button
        type="button"
        className={linkClass}
        aria-expanded={open}
        onClick={() => {
          load();
          onToggle();
        }}
      >
        {EDIT_COPY.review}
      </button>
      {open ? (
        <div className="mt-2 flex flex-col gap-2">
          <div className={caps}>{EDIT_COPY.reviewTitle}</div>
          {error ? <div className="text-[var(--bn-bad-ink)]">{error}</div> : null}
          <div className="grid grid-cols-3 gap-1.5">
            {cols.map(([title, v]) => (
              <div key={title} className="min-w-0">
                <div className={mono}>{title}</div>
                <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-paper-parchment bg-[var(--bn-field)] p-1.5 font-mono text-[12px]">
                  {v === undefined ? "…" : asText(v)}
                </pre>
              </div>
            ))}
          </div>
          <button
            type="button"
            className={`${btnClass({ sm: true })} self-start`}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              const d = row.draft!;
              void store
                .save(
                  row.key,
                  d.value === null ? { reset: true } : { value: d.value as ContentValue }
                )
                .catch((err: unknown) => setError(errorLine(err)))
                .finally(() => setBusy(false));
            }}
          >
            {EDIT_COPY.keep(row.liveVersion)}
          </button>
        </div>
      ) : null}
    </div>
  );
}

type SaveNote = { text: string; tests?: ContentTestResult[] } | null;

/**
 * Save draft, Discard draft and Reset to default for one key: never the discard-all route. Reset shows when the key
 * has a stored override and a repo default (a record made on the Bench has none: a null would remove it) and saves `{ reset: true }`: a draft whose diff reads as the default.
 */
function DraftButtons(props: {
  row: ContentKeyRow;
  store: Pick<ContentStore, "save" | "discard">;
  /** The value to save, or a note when it can't be read (bad JSON). */
  read: () => { value: ContentValue } | { error: string };
  dirty: boolean;
  line?: string;
  children?: ReactNode;
}) {
  const { row, store } = props;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<SaveNote>(null);
  const send = async (body: { value: ContentValue } | { reset: true }) => {
    setBusy(true);
    setNote(null);
    try {
      await store.save(row.key, body);
    } catch (err) {
      const b = (err as { body?: { tests?: unknown; message?: unknown } } | null)?.body;
      setNote({
        text: `${EDIT_COPY.notSaved}: ${typeof b?.message === "string" ? b.message : errorLine(err)}`,
        ...(Array.isArray(b?.tests)
          ? { tests: (b.tests as ContentTestResult[]).filter((t) => !t.ok) }
          : {}),
      });
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    const r = props.read();
    if ("error" in r) return setNote({ text: r.error });
    await send({ value: r.value });
  };
  const resetDrafted = row.draft?.value === null;
  const discard = async () => {
    setBusy(true);
    setNote(null);
    try {
      await store.discard(row.key);
    } catch (err) {
      setNote({ text: errorLine(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-ink-medium">{props.line ?? EDIT_COPY.saveLine}</span>
        <span className="flex gap-1.5">
          {props.children}
          {row.live !== null && row.default !== null ? (
            <button
              type="button"
              className={btnClass({ sm: true })}
              title={EDIT_COPY.resetTitle}
              disabled={busy || resetDrafted}
              onClick={() => void send({ reset: true })}
            >
              {EDIT_COPY.resetDraft}
            </button>
          ) : null}
          <button
            type="button"
            className={btnClass({ sm: true })}
            disabled={busy || !row.draft}
            onClick={() => void discard()}
          >
            {EDIT_COPY.discardDraft}
          </button>
          <button
            type="button"
            className={btnClass({ sm: true, primary: true })}
            disabled={busy || !props.dirty}
            onClick={() => void save()}
          >
            {busy ? EDIT_COPY.saving : EDIT_COPY.saveDraft}
          </button>
        </span>
      </div>
      {note ? (
        <div
          role="alert"
          className="mt-2 rounded-md bg-[var(--bn-bad-tint)] px-2.5 py-2 text-[12px] text-[var(--bn-bad-ink)]"
        >
          {note.text}
          {note.tests?.map((t) => (
            <div key={t.id}>{t.why ?? t.id}</div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** Any value type, through the shared value field. */
function ValueEditor({ row, store }: { row: ContentKeyRow; store: ContentStore }) {
  const start = currentValue(row);
  const [value, setValue] = useState<unknown>(start);
  const [jsonText, setJsonText] = useState(() => asText(start));
  const dirty = row.value === "json" ? jsonText !== asText(start) : asText(value) !== asText(start);
  return (
    <>
      <div className={`mb-1.5 ${caps}`}>
        {row.kind === "workflow" ? EDIT_COPY.definition : EDIT_COPY.whatMoeReads}
      </div>
      <ValueField
        row={row}
        value={value}
        onValue={setValue}
        jsonText={jsonText}
        onJsonText={setJsonText}
        look={LOOK}
      />
      <DraftButtons
        row={row}
        store={store}
        dirty={dirty}
        read={() => {
          if (row.value !== "json") return { value: value as ContentValue };
          try {
            return { value: JSON.parse(jsonText) as ContentValue };
          } catch {
            return { error: EDIT_COPY.badJson };
          }
        }}
      />
    </>
  );
}

/** A number setting in its unit: money in dollars (stored in cents), percent, minutes. */
export function settingUnit(row: Pick<ContentKeyRow, "unit" | "key">) {
  if (row.unit === "cents")
    return {
      prefix: "$",
      suffix: "",
      show: (n: number) => (n / 100).toFixed(2),
      store: (s: string) => Math.round(Number(s) * 100),
      step: 0.01,
      words: (n: number) => `$${(n / 100).toFixed(2)}`,
    };
  const suffix =
    row.unit === "percent"
      ? "%"
      : row.unit === "minutes"
        ? " min"
        : row.key.endsWith("_ms")
          ? " ms"
          : "";
  return {
    prefix: "",
    suffix,
    show: (n: number) => String(n),
    store: (s: string) => Math.round(Number(s)),
    step: undefined,
    words: (n: number) => `${n.toLocaleString("en-US")}${suffix}`,
  };
}

function SettingEditor({ row, store }: { row: ContentKeyRow; store: ContentStore }) {
  const u = settingUnit(row);
  const start = currentValue(row);
  const startN = typeof start === "number" ? start : 0;
  const [text, setText] = useState(u.show(startN));
  const live = currentValue(row, false);
  const n = u.store(text);
  const dirty = Number.isFinite(n) && n !== startN;
  const range =
    row.min !== undefined && row.max !== undefined
      ? `Between ${u.words(row.min)} and ${u.words(row.max)}. `
      : "";
  return (
    <>
      <div className="grid grid-cols-[1fr_160px] items-center gap-3 py-2.5">
        <div>
          <b>{row.label}</b>
          <div className="text-[12px] text-ink-medium">{`${range}Live: ${typeof live === "number" ? u.words(live) : "—"}`}</div>
        </div>
        <div
          className={`flex h-8 items-center gap-1 rounded-md border bg-[var(--bn-field)] px-2.5 ${
            dirty
              ? "border-accent-amber-muted shadow-[0_0_0_1px_var(--color-accent-amber-muted)]"
              : "border-paper-parchment"
          }`}
        >
          {u.prefix}
          <input
            type="number"
            value={text}
            min={row.min !== undefined ? u.show(row.min) : undefined}
            max={row.max !== undefined ? u.show(row.max) : undefined}
            step={u.step ?? row.step}
            aria-label={row.label}
            onChange={(e) => setText(e.target.value)}
            className="w-full border-0 bg-transparent text-right outline-0"
          />
          {u.suffix ? <span className="whitespace-nowrap">{u.suffix.trim()}</span> : null}
        </div>
      </div>
      <DraftButtons
        row={row}
        store={store}
        dirty={dirty}
        read={() => (Number.isFinite(n) ? { value: n } : { error: EDIT_COPY.notSaved })}
      />
    </>
  );
}

/** Image drawing, Off or On: a flip publishes at once (A4), after our own confirm; never a draft (R5). */
function ImageSwitchEditor({ row, store }: { row: ContentKeyRow; store: ContentStore }) {
  const on = currentValue(row, false) === 1;
  const [asking, setAsking] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const canPublish = store.data?.canPublish === true;
  const storeOn = store.data?.storeOn === true;
  const flip = async (next: boolean) => {
    setBusy(true);
    setLine(null);
    try {
      await flipSwitch({
        id: IMAGE_SWITCH.id,
        on: next,
        expectedVersion: store.data?.liveVersion ?? row.liveVersion,
      });
      setAsking(null);
    } catch (err) {
      const r = publishRefusal(err);
      setLine(
        r.kind === "moved"
          ? EDIT_COPY.moved
          : r.kind === "store_off"
            ? EDIT_COPY.storeOff
            : errorLine(err)
      );
      setAsking(null);
    } finally {
      setBusy(false);
      void store.refresh();
    }
  };
  return (
    <>
      <div className="flex items-center gap-3 py-2.5">
        <span className={on ? "text-ink-medium" : "font-semibold"}>Off</span>
        <Switch
          checked={on}
          label="Image drawing"
          disabled={!canPublish || !storeOn || busy}
          onChange={(next) => setAsking(next)}
        />
        <span className={on ? "font-semibold" : "text-ink-medium"}>On</span>
        <span className="text-[12px] text-ink-medium">
          {on ? EDIT_COPY.imageOn : EDIT_COPY.imageOff}
        </span>
      </div>
      <div className="text-[12px] text-ink-medium">
        {!canPublish ? EDIT_COPY.noSwitch : !storeOn ? EDIT_COPY.storeOff : EDIT_COPY.imageNote}
      </div>
      {line ? (
        <div role="alert" className="mt-2 text-[12px] text-[var(--bn-bad-ink)]">
          {line}
        </div>
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title={EDIT_COPY.imageAsk(asking === true)}
        description={EDIT_COPY.imageBody(asking === true)}
        confirmLabel={EDIT_COPY.imageConfirm(asking === true)}
        destructive={asking === false}
        busy={busy}
        onConfirm={() => asking !== null && void flip(asking)}
        onCancel={() => setAsking(null)}
        testId="bn-image-switch"
      />
    </>
  );
}

function ReadOnlyView({ row }: { row: ContentKeyRow }) {
  return (
    <>
      <div className={`mb-1.5 ${caps}`}>{EDIT_COPY.whatMoeReads}</div>
      <pre className="m-0 max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-paper-parchment bg-[var(--bn-field)] px-3 py-2 font-mono text-[12px]">
        {asText(currentValue(row, false))}
      </pre>
      <div className="mt-2 text-[12px] text-ink-medium">{EDIT_COPY.readOnly}</div>
    </>
  );
}

/** A run this key shaped (B4 fills these; until then the section does not show). */
export interface RecentRun {
  runId: string;
  ask: string;
  meta: string;
  traceUrl?: string | null;
}

function RecentRuns({
  runs,
  onOpenRun,
}: {
  runs: readonly RecentRun[];
  onOpenRun: (id: string) => void;
}) {
  return (
    <div className="mt-[18px]">
      <div className={caps}>{EDIT_COPY.recentRuns}</div>
      <table className="mt-1.5 w-full border-collapse">
        <tbody>
          {runs.map((r) => (
            <tr key={r.runId}>
              <td className="border-t border-paper-sand px-1.5 py-[7px] align-top">
                {r.ask}
                <div className="text-[12px] text-ink-medium">{r.meta}</div>
              </td>
              <td className="whitespace-nowrap border-t border-paper-sand px-1.5 py-[7px] text-right align-top">
                <button type="button" className={linkClass} onClick={() => onOpenRun(r.runId)}>
                  Open run
                </button>
                {r.traceUrl ? (
                  <>
                    {" · "}
                    <a className={linkClass} href={r.traceUrl} target="_blank" rel="noreferrer">
                      Open trace ↗
                    </a>
                  </>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EntryEditor({
  entry,
  store,
  reviewOpen,
  onToggleReview,
  recentRuns,
  onOpenRun,
}: {
  entry: KeyEntry;
  store: ContentStore;
  reviewOpen: boolean;
  onToggleReview: () => void;
  /** Runs this key shaped: B4 provides them; none shows until then. */
  recentRuns?: readonly RecentRun[];
  onOpenRun: (id: string) => void;
}) {
  const rows = entry.keys.map((k) => store.rowOf(k)).filter((r): r is ContentKeyRow => !!r);
  const row = rows[0];
  if (!row) return null;
  const reviewRow = rows.find(
    (r) => r.draft && (r.draft.changedLive || store.conflicts.has(r.key))
  );
  // Remount the editor when its draft is saved, discarded or published, so it starts from the stored value.
  const stamp = rows
    .map((r) => `${r.key}@${r.draft?.updatedAt ?? "live"}:${r.liveVersion}`)
    .join("|");

  let body: ReactNode;
  if (entry.id === RESEARCH_BUDGETS) {
    body = <BudgetTable key={stamp} keys={entry.keys} store={store} />;
  } else if (row.readOnly) {
    body = <ReadOnlyView row={row} />;
  } else if (row.key === IMAGE_SWITCH.key) {
    body = <ImageSwitchEditor row={row} store={store} />;
  } else if (row.value === "number" && !row.choices?.length) {
    body = <SettingEditor key={stamp} row={row} store={store} />;
  } else if (row.kind === "workflow") {
    body = (
      <>
        <div className="mb-3">
          <WorkflowSteps row={row} store={store} editable />
        </div>
        <ValueEditor key={stamp} row={row} store={store} />
        <WorkflowTry key={row.key} workflowId={nameOfKey(row.key)} definition={currentValue(row)} />
      </>
    );
  } else {
    body = <ValueEditor key={stamp} row={row} store={store} />;
  }

  return (
    <div className={colPad} data-editor={entry.id}>
      <EditorHead entry={entry} rows={rows} {...(row.where ? { where: row.where } : {})} />
      {reviewRow ? (
        <ReviewLine row={reviewRow} store={store} open={reviewOpen} onToggle={onToggleReview} />
      ) : null}
      {body}
      {recentRuns?.length ? <RecentRuns runs={recentRuns} onOpenRun={onOpenRun} /> : null}
    </div>
  );
}
