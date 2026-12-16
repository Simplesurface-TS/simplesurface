"use client";

/**
 * One content key's editor (the SlotKinds board's "Edit → added to your drafts"), fitted to the key's value type:
 *
 * - text (prompts, skills, copy): a textarea; a skill section scrolls into view and is selected;
 * - list or table: one field per entry, the entries fixed (their shape is scaffold);
 * - model: a model key, offered the models the contract passes for that key here (the row's `models`);
 * - number (settings): a stepper inside the key's range and step.
 *
 * The row carries Live, Default and Draft badges. "Add to drafts" saves the draft (PUT /drafts/:key) and the contract
 * tests come back inline, pass or fail. When live moved under the draft, "review it" shows base, live and draft side
 * by side; saving again moves the base.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ContentKeyRow, ContentTestResult, ContentValue } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { Banner, KindChip, Mono, NameAndKey, Pill, btnClass } from "./bench-ui";
import { HereLine } from "./bench-tour";
import {
  currentValue,
  diffContentVersions,
  keyLabel,
  kindChipOf,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import { ValueField, asText, type FieldLook } from "@/lib/moe-bench/value-field";

export const EDITOR_COPY = {
  add: "Add to drafts",
  reset: "Reset to default",
  discard: "Discard draft",
  close: "Close",
  saved: "Added to your drafts.",
  notSaved: "Not saved",
  changedLive: "Live changed since your draft · Review",
  conflict: "Someone else published this key first.",
  keep: (v: number) => `Keep my draft on live v${v}`,
  kept: "Your draft now sits on the new live; Publish can go ahead once its tests pass.",
  review: "Base, live and your draft",
  section: "Section",
  badJson: "That isn't valid JSON.",
} as const;

/** How one contract test reads: "pass · …", "warning · …", "fail · …". */
export function testLine(t: ContentTestResult): {
  word: "pass" | "warning" | "fail";
  text: string;
} {
  const word = !t.ok ? "fail" : t.warn ? "warning" : "pass";
  return { word, text: `${word} · ${t.why ?? t.id}` };
}

export function TestLines({ tests }: { tests: readonly ContentTestResult[] }) {
  if (tests.length === 0) return null;
  return (
    <ul data-testid="content-tests" className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
      {tests.map((t, i) => {
        const { word, text } = testLine(t);
        return (
          <li
            key={`${t.id}-${i}`}
            data-ok={t.ok ? "true" : "false"}
            className={
              word === "fail"
                ? "text-[var(--bench-red-ink)]"
                : word === "warning"
                  ? "text-[var(--bench-amber-ink)]"
                  : "text-[var(--bench-green-ink)]"
            }
          >
            {text}
          </li>
        );
      })}
    </ul>
  );
}

const FIELD =
  "w-full rounded-md border border-[var(--bench-tile-line)] bg-white px-2 py-1.5 font-mono text-xs leading-[18px] text-[var(--bench-ink)] focus-visible:outline-2 focus-visible:outline-[var(--bench-accent)]";

/** The old Bench's look for the shared value field (lib/moe-bench/value-field.tsx). */
const LOOK: FieldLook = {
  field: FIELD,
  button: btnClass("secondary", true),
  mono: "font-mono text-xs leading-[18px] text-[var(--bench-ink-3)]",
  hint: "text-xs text-[var(--bench-ink-3)]",
};

function Badges({ row }: { row: ContentKeyRow }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Pill tone={row.live === null ? "plain" : "tint"} title="What every user runs now">
        {row.live === null ? `Live · default · v${row.liveVersion}` : `Live · v${row.liveVersion}`}
      </Pill>
      {row.draft ? (
        <Pill tone="running" data-testid="badge-draft">
          {row.draft.value === null ? "Draft · reset" : "Draft"}
        </Pill>
      ) : null}
      {row.defaultDrift ? (
        <Pill tone="red" title="A deploy changed the repo default under the live override">
          Default changed
        </Pill>
      ) : null}
    </span>
  );
}

/** Base (the live value the draft started from), live now, and the draft: the 3-way review. */
function Review({ row, draft }: { row: ContentKeyRow; draft: unknown }) {
  const [base, setBase] = useState<unknown>(undefined);
  const [error, setError] = useState<string | null>(null);
  const from = row.draft?.baseVersion;
  useEffect(() => {
    if (from === undefined) return;
    let gone = false;
    diffContentVersions(from, row.liveVersion)
      .then((d) => {
        if (gone) return;
        const k = d.keys.find((x) => x.key === row.key);
        setBase(k ? k.a : (row.live ?? row.default));
      })
      .catch((err: unknown) => !gone && setError(errorLine(err, "Could not read the base.")));
    return () => {
      gone = true;
    };
  }, [from, row.key, row.liveVersion, row.live, row.default]);
  const cols: [string, unknown][] = [
    [`Base · v${from ?? "?"}`, base],
    [`Live · v${row.liveVersion}`, row.live ?? row.default],
    ["Your draft", draft],
  ];
  return (
    <div data-testid="content-review" className="flex flex-col gap-1.5">
      <div className="text-xs font-semibold text-[var(--bench-ink-2)]">{EDITOR_COPY.review}</div>
      {error ? <Banner tone="red">{error}</Banner> : null}
      <div className="grid grid-cols-3 gap-1.5">
        {cols.map(([title, v]) => (
          <div key={title} className="min-w-0">
            <Mono>{title}</Mono>
            <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-[var(--bench-line)] bg-[var(--bench-ground)] p-1.5 font-mono text-xs">
              {v === undefined ? "…" : asText(v)}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ContentEditor({
  row,
  section,
  store,
  onClose,
  conflict = false,
}: {
  row: ContentKeyRow;
  section?: string;
  store: Pick<ContentStore, "save" | "discard">;
  /** A refused publish named this key: it is reviewed like a draft whose live changed. */
  conflict?: boolean;
  onClose?: () => void;
}) {
  const start = currentValue(row);
  const [value, setValue] = useState<unknown>(start);
  const [jsonText, setJsonText] = useState(() => asText(start));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "red"; text: string } | null>(null);
  const [tests, setTests] = useState<ContentTestResult[]>(row.draft?.tests ?? []);
  // A draft whose live moved (or that a refused publish named) opens on its review: it must be looked at first.
  const mustReview = !!row.draft && (row.draft.changedLive || conflict);
  const [reviewing, setReviewing] = useState(mustReview);
  const area = useRef<HTMLTextAreaElement | null>(null);

  // Its draft discarded elsewhere (the tray's Discard or Discard all): back to live, its old test lines gone.
  const hadDraft = useRef(!!row.draft);
  useEffect(() => {
    const has = !!row.draft;
    if (hadDraft.current && !has) {
      const fresh = currentValue(row);
      setValue(fresh);
      setJsonText(asText(fresh));
      setTests([]);
      setNote(null);
      setReviewing(false);
    }
    hadDraft.current = has;
  }, [row]);

  // A skill section: scrolled to and selected, so the part being edited is the one in view.
  useEffect(() => {
    const el = area.current;
    if (!el || !section || typeof value !== "string") return;
    const at = value.indexOf(section);
    if (at < 0) return;
    const next = value.indexOf("\n## ", at + section.length);
    const end = next < 0 ? value.length : next;
    try {
      el.focus();
      el.setSelectionRange(at, end);
      const lines = value.slice(0, at).split("\n").length;
      el.scrollTop = Math.max(0, (lines - 2) * 18);
    } catch {
      // jsdom and old browsers: the section stays named above the field.
    }
    // Once per section opened, not per keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const dirty = useMemo(
    () => (row.value === "json" ? jsonText !== asText(start) : asText(value) !== asText(start)),
    [row.value, jsonText, value, start]
  );

  const submit = async (body: { value: ContentValue } | { reset: true }) => {
    setBusy(true);
    setNote(null);
    try {
      const saved = await store.save(row.key, body);
      setTests(saved.tests);
      setNote({ tone: "ok", text: EDITOR_COPY.saved });
      return true;
    } catch (err) {
      const b = (err as { body?: { tests?: unknown; message?: unknown } } | null)?.body;
      if (Array.isArray(b?.tests)) setTests(b.tests as ContentTestResult[]);
      setNote({
        tone: "red",
        text: `${EDITOR_COPY.notSaved}: ${typeof b?.message === "string" ? b.message : errorLine(err)}`,
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const onAdd = () => {
    if (row.value === "json") {
      try {
        void submit({ value: JSON.parse(jsonText) as ContentValue });
      } catch {
        setNote({ tone: "red", text: EDITOR_COPY.badJson });
      }
      return;
    }
    void submit({ value: value as ContentValue });
  };

  const field = (
    <ValueField
      row={row}
      value={value}
      onValue={setValue}
      jsonText={jsonText}
      onJsonText={setJsonText}
      look={LOOK}
      areaRef={area}
    />
  );

  return (
    <div
      data-testid="content-editor"
      data-key={row.key}
      className="flex flex-col gap-2 rounded-lg border border-[var(--bench-accent)] bg-white p-2.5"
    >
      <div className="flex flex-wrap items-start gap-1.5">
        <KindChip kind={kindChipOf(row.key)} />
        <NameAndKey
          name={<span className="text-xs font-semibold">{keyLabel(row.key)}</span>}
          techKey={row.key}
        />
      </div>
      <HereLine id="editor" />
      <Badges row={row} />
      {mustReview ? (
        <div
          data-testid="editor-review-line"
          className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--bench-amber-ink)]"
        >
          {conflict ? <span>{EDITOR_COPY.conflict}</span> : null}
          <span>{EDITOR_COPY.changedLive.split(" · ")[0]}</span>
          <button
            type="button"
            className="underline"
            aria-pressed={reviewing}
            onClick={() => setReviewing((v) => !v)}
          >
            {EDITOR_COPY.changedLive.split(" · ")[1]}
          </button>
        </div>
      ) : null}
      {reviewing ? <Review row={row} draft={value} /> : null}
      {mustReview && reviewing ? (
        <button
          type="button"
          data-testid="keep-draft"
          disabled={busy}
          onClick={() =>
            void submit(
              row.draft!.value === null
                ? { reset: true }
                : { value: row.draft!.value as ContentValue }
            ).then((ok) => ok && setNote({ tone: "ok", text: EDITOR_COPY.kept }))
          }
          className={`${btnClass("secondary", true)} self-start`}
        >
          {EDITOR_COPY.keep(row.liveVersion)}
        </button>
      ) : null}
      {section ? (
        <Pill tone="tint">
          {EDITOR_COPY.section}: {section}
        </Pill>
      ) : null}
      {field}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy || !dirty}
          onClick={onAdd}
          className={btnClass("primary", true)}
        >
          {EDITOR_COPY.add}
        </button>
        <button
          type="button"
          disabled={busy || (row.live === null && !row.draft)}
          onClick={() => void submit({ reset: true })}
          className={btnClass("secondary", true)}
        >
          {EDITOR_COPY.reset}
        </button>
        {row.draft ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void store
                .discard(row.key)
                .then(() => onClose?.())
                .catch((err: unknown) => setNote({ tone: "red", text: errorLine(err) }))
                .finally(() => setBusy(false));
            }}
            className={btnClass("secondary", true)}
          >
            {EDITOR_COPY.discard}
          </button>
        ) : null}
        <span className="flex-1" />
        {onClose ? (
          <button type="button" onClick={onClose} className={btnClass("secondary", true)}>
            {EDITOR_COPY.close}
          </button>
        ) : null}
      </div>
      {note ? (
        note.tone === "red" ? (
          <Banner tone="red">{note.text}</Banner>
        ) : (
          <p role="status" className="m-0 text-xs text-[var(--bench-green-ink)]">
            {note.text}
          </p>
        )
      ) : null}
      <TestLines tests={tests} />
    </div>
  );
}
