"use client";

/**
 * Looks (S6, the Looks studio): the decks' looks (`slides:look/<id>`), added, checked and published many at a time,
 * with no model spend.
 *
 * - Left: every look (live, your drafts, switched off) with its swatches; pick one or many.
 * - Centre: the contact sheet: each picked look redrawn on fixed sample pages by the API (no model call), live and
 *   your draft side by side, with code's checks on each page (fit, type, contrast); then Versions, to roll back.
 * - Right: Import looks (paste or upload a JSON array: each is saved as your draft, or rejected with the reasons),
 *   switch the picked looks on or off (their record's `draft` flag, saved as your drafts), and Publish selected (the
 *   picked looks' drafts only, one version).
 */

import { useMemo, useRef, useState } from "react";
import {
  LOOKS_PREVIEW_MAX,
  type ContentKeyRow,
  type LookPageCheck,
  type LookPreview,
  type LooksImportResponse,
} from "@simplesurface/shared";

import { SlideFrame } from "@/components/simpleslides/slide-frame";
import { errorLine } from "@/lib/moe-bench/bench-api";
import { saveDraft as saveContentDraft } from "@/lib/moe-bench/content-api";
import { importLooks, previewLooks, readLooksImport } from "@/lib/moe-bench/looks-api";
import type { PublishTarget } from "@/lib/moe-bench/publish-flow";

import {
  btnClass,
  caps,
  CheckRow,
  colClass,
  colHead,
  colPad,
  linkClass,
  mono,
  NO_PUBLISH_LINE,
  Pill,
  rowOn,
  Sec,
} from "./bench-next-ui";
import { publishBlockedReason, VersionsSection } from "./edit-review";
import { PublishDialog } from "./publish-dialog";
import type { LookItem, LooksScreenData } from "./types";

export const LOOKS_COPY = {
  looks: "Looks",
  looksHint: "How a deck can look: colours and kit",
  count: (n: number) => `${n} ${n === 1 ? "look" : "looks"}`,
  search: "Find a look",
  filters: { all: "All", live: "Live", draft: "Drafts", off: "Switched off" },
  selectShown: "Select all shown",
  clear: "Clear",
  select: (name: string) => `Select ${name}`,
  none: "No looks match.",
  builtin: "Built in",
  live: "Live",
  draft: "Draft",
  changed: "Changed",
  off: "Off",
  unreadable: "Can't be read",
  removed: "Removed in draft",
  sheet: "Contact sheet",
  sheetLine:
    "Each picked look redrawn on fixed sample pages by code (no model, nothing spent), live beside your draft, with code's checks on every page.",
  sample: "Sample",
  samples: {
    battery: "Battery deck",
    "heat-pumps": "Heat pump deck",
    examples: "Example slides",
    all: "Everything",
  },
  draw: (n: number) => (n ? `Draw ${n} ${n === 1 ? "look" : "looks"}` : "Pick looks to draw"),
  drawing: "Drawing…",
  drawCap: (n: number) => `Draws the first ${LOOKS_PREVIEW_MAX} of the ${n} picked.`,
  pickFirst: "Pick one or more looks on the left, then draw them.",
  notLive: "Not live yet",
  noDraft: "No draft",
  notFound: "Not found",
  allPass: "Fit, type and contrast pass",
  failing: (n: number) => `${n} ${n === 1 ? "page has" : "pages have"} a failing check`,
  contrastBad: (pairs: string[]) => `Contrast too low: ${pairs.join(", ")}`,
  contrastOk: "Text stands out from its ground (4.5:1 body, 3:1 titles)",
  importTitle: "Import looks",
  importLine:
    'Paste or upload a JSON array of looks ({"id", "record"} each, or each record with its "id"). Each is checked and saved as your draft; nothing goes live until you publish.',
  importBox: "Looks JSON",
  upload: "Upload a JSON file",
  importGo: "Import as drafts",
  importing: "Importing…",
  imported: (r: LooksImportResponse) =>
    `${r.saved} saved as ${r.saved === 1 ? "a draft" : "drafts"} · ${r.rejected} rejected`,
  picked: (n: number) => `Selected (${n})`,
  switchOn: "Switch on",
  switchOff: "Switch off",
  switching: "Saving…",
  switchLine:
    "Switching saves a draft of each picked look with its draft flag set: a switched-off look is never offered. Publish to make it so.",
  switched: (n: number, on: boolean) =>
    `${n} ${n === 1 ? "look" : "looks"} switched ${on ? "on" : "off"} in your drafts.`,
  publish: (n: number) => (n ? `Publish selected (${n})` : "Publish selected"),
  nothingToPublish: "None of the picked looks has a draft to publish.",
  publishLine: "Goes live for everyone at once, as one version. Roll it back from Versions below.",
} as const;

type Filter = keyof typeof LOOKS_COPY.filters;
type Sample = keyof typeof LOOKS_COPY.samples;

// ------------------------------------------------------------------------------------------------------- the left

function Swatches({ colours, big }: { colours: string[]; big?: boolean }) {
  return (
    <span
      className={`flex ${big ? "h-[26px]" : "h-[18px]"} overflow-hidden rounded-sm border border-black/10`}
      aria-hidden="true"
    >
      {colours.map((c, i) => (
        <i key={i} className="flex-1" style={{ background: c }} />
      ))}
    </span>
  );
}

function StatePills({ l }: { l: LookItem }) {
  return (
    <span className="flex flex-wrap gap-1">
      {l.builtin ? <Pill>{LOOKS_COPY.builtin}</Pill> : null}
      {l.removed ? (
        <Pill tone="bad">{LOOKS_COPY.removed}</Pill>
      ) : l.pending ? (
        <Pill tone="draft">{l.live ? LOOKS_COPY.changed : LOOKS_COPY.draft}</Pill>
      ) : l.live ? (
        <Pill tone="live">{LOOKS_COPY.live}</Pill>
      ) : null}
      {l.disabled ? <Pill tone="bad">{LOOKS_COPY.off}</Pill> : null}
      {l.unreadable ? <Pill tone="bad">{LOOKS_COPY.unreadable}</Pill> : null}
    </span>
  );
}

function LookCard({ l, on, onToggle }: { l: LookItem; on: boolean; onToggle: () => void }) {
  return (
    <li>
      <label
        className={`flex cursor-pointer flex-col gap-1.5 rounded-lg border border-paper-sand bg-paper-white p-2 ${on ? rowOn : ""}`}
        data-look={l.id}
      >
        <Swatches colours={l.swatches} big />
        <span className="flex items-start gap-1.5">
          <input
            type="checkbox"
            checked={on}
            onChange={onToggle}
            aria-label={LOOKS_COPY.select(l.name)}
            className="mt-[3px] flex-none"
          />
          <span className="min-w-0">
            <b className="block overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold">
              {l.name}
            </b>
            <span className={`block ${mono}`}>{l.id}</span>
          </span>
        </span>
        <StatePills l={l} />
      </label>
    </li>
  );
}

const matchesFilter = (l: LookItem, f: Filter) =>
  f === "all" ||
  (f === "live" && l.live && !l.disabled) ||
  (f === "draft" && l.pending) ||
  (f === "off" && l.disabled);

const matchesQuery = (l: LookItem, q: string) => {
  const w = q.trim().toLowerCase();
  return !w || `${l.id} ${l.name} ${l.when} ${l.tags.join(" ")}`.toLowerCase().includes(w);
};

// ----------------------------------------------------------------------------------------------------- the centre

const SHEET_W = 200;

function checkLine(c: LookPageCheck) {
  return { ok: c.ok, ...(c.warn ? { warn: true } : {}), text: `${c.id}: ${c.why ?? ""}`, id: c.id };
}

function Thumb({
  look,
  pageKey,
  label,
}: {
  look: LookPreview | undefined;
  pageKey: string;
  label: string;
}) {
  const page = look?.slides.find((s) => s.key === pageKey);
  if (!page)
    return (
      <div
        className="flex items-center justify-center rounded-sm border border-dashed border-paper-parchment text-[12px] text-ink-medium"
        style={{ width: SHEET_W, height: Math.round((SHEET_W * 9) / 16) }}
      >
        {look?.found === false ? LOOKS_COPY.notLive : "—"}
      </div>
    );
  const bad = page.checks.filter((c) => !c.ok || c.warn);
  return (
    <div role="group" aria-label={`${page.name}, ${label}`} data-page={page.key}>
      <div className={bad.some((c) => !c.ok) ? "rounded-sm ring-2 ring-semantic-error" : undefined}>
        {page.png ? (
          // A data: PNG the API drew: nothing for next/image to fetch or optimise.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`data:image/png;base64,${page.png}`}
            alt={page.name}
            width={SHEET_W}
            height={Math.round((SHEET_W * 9) / 16)}
          />
        ) : (
          <SlideFrame
            deck={{ css: look!.css }}
            slide={{ html: page.html }}
            width={SHEET_W}
            title={page.name}
          />
        )}
      </div>
      {bad.map((c) => (
        <CheckRow key={c.id} line={checkLine(c)} />
      ))}
    </div>
  );
}

function SheetFor(props: {
  item: LookItem | undefined;
  live: LookPreview | undefined;
  draft: LookPreview | undefined;
  sample: Sample;
}) {
  const { item, live, draft, sample } = props;
  const showDraft = !!item?.pending;
  const both = [live, ...(showDraft ? [draft] : [])];
  const keys = both
    .flatMap((p) => p?.slides ?? [])
    .filter((s) => sample === "all" || s.sample === sample)
    .map((s) => s.key)
    .filter((k, i, all) => all.indexOf(k) === i);
  const shown = showDraft ? draft : live;
  const failingPages = (shown?.slides ?? []).filter(
    (s) => (sample === "all" || s.sample === sample) && s.checks.some((c) => !c.ok)
  ).length;
  const lowContrast = (shown?.contrast ?? []).filter((c) => !c.ok);
  const name = item?.name ?? shown?.name ?? live?.id ?? "";
  const nameOf = (k: string) =>
    both.flatMap((p) => p?.slides ?? []).find((s) => s.key === k)?.name ?? k;
  return (
    <section className="border-t border-paper-sand px-4 py-3" aria-label={`Contact sheet: ${name}`}>
      <div className="mb-2 flex items-center gap-2">
        {item ? (
          <span className="w-[90px]">
            <Swatches colours={item.swatches} />
          </span>
        ) : null}
        <h3 className="m-0 font-body! text-[14px] font-semibold! text-ink-black!">{name}</h3>
        {item ? <StatePills l={item} /> : null}
      </div>
      {shown?.found === false && !live?.found ? (
        <div className="text-ink-medium">{LOOKS_COPY.notFound}</div>
      ) : (
        <>
          <CheckRow
            line={
              lowContrast.length
                ? {
                    ok: false,
                    text: LOOKS_COPY.contrastBad(lowContrast.map((c) => `${c.pair} ${c.ratio}:1`)),
                  }
                : { ok: true, text: LOOKS_COPY.contrastOk }
            }
          />
          <CheckRow
            line={
              failingPages
                ? { ok: false, text: LOOKS_COPY.failing(failingPages) }
                : { ok: true, text: LOOKS_COPY.allPass }
            }
          />
          {shown?.pngError ? (
            <div className="text-[12px] text-ink-medium">{shown.pngError}</div>
          ) : null}
          {(shown?.errors ?? []).map((e) => (
            <CheckRow key={e} line={{ ok: false, text: e }} />
          ))}
          <div
            className={`mt-2 grid gap-x-3 gap-y-1 ${showDraft ? "grid-cols-[auto_auto]" : "grid-cols-[auto]"} justify-start`}
          >
            <span className={caps}>{LOOKS_COPY.live}</span>
            {showDraft ? <span className={caps}>{LOOKS_COPY.draft}</span> : null}
            {keys.map((k) => (
              <div key={k} className="contents">
                <div
                  className={`${showDraft ? "col-span-2" : ""} mt-1.5 text-[12px] text-ink-dark`}
                >
                  {nameOf(k)}
                </div>
                <Thumb look={live} pageKey={k} label={LOOKS_COPY.live} />
                {showDraft ? <Thumb look={draft} pageKey={k} label={LOOKS_COPY.draft} /> : null}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

type Sheet = { ids: string[]; live: LookPreview[]; draft: LookPreview[] };

// ------------------------------------------------------------------------------------------------------- the screen

export function LooksScreen(props: { data: LooksScreenData; canPublish: boolean }) {
  const { data, canPublish } = props;
  const { store, looks } = data;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [sample, setSample] = useState<Sample>("battery");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importOut, setImportOut] = useState<LooksImportResponse | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [dialog, setDialog] = useState<PublishTarget | null>(null);
  const [versionsKey, setVersionsKey] = useState(0);
  const file = useRef<HTMLInputElement>(null);

  const shown = looks.filter((l) => matchesFilter(l, filter) && matchesQuery(l, query));
  const pickedLooks = looks.filter((l) => picked.has(l.id));
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // Publish selected: the picked looks' drafts only.
  const publishRows = useMemo(
    () =>
      pickedLooks
        .map((l) => (l.key ? store.rowOf(l.key) : null))
        .filter((r): r is ContentKeyRow => !!r?.draft),
    [pickedLooks, store]
  );
  const blocked = publishRows.length
    ? publishBlockedReason(publishRows, store)
    : picked.size
      ? LOOKS_COPY.nothingToPublish
      : null;

  const draw = async () => {
    const ids = pickedLooks.map((l) => l.id).slice(0, LOOKS_PREVIEW_MAX);
    if (!ids.length) return;
    setDrawing(true);
    setSheetError(null);
    try {
      const [live, draft] = await Promise.all([
        previewLooks({ ids, draft: false }),
        previewLooks({ ids, draft: true }),
      ]);
      setSheet({ ids, live: live.looks, draft: draft.looks });
    } catch (err) {
      setSheetError(errorLine(err, "Could not draw the looks."));
    } finally {
      setDrawing(false);
    }
  };

  const runImport = async (raw: string) => {
    setImportOut(null);
    setImportError(null);
    const read = readLooksImport(raw);
    if ("error" in read) {
      setImportError(read.error);
      return;
    }
    setImporting(true);
    try {
      const out = await importLooks(read.records);
      setImportOut(out);
      await store.refresh();
    } catch (err) {
      const b = (err as { body?: { message?: unknown } } | null)?.body;
      setImportError(
        typeof b?.message === "string" ? b.message : errorLine(err, "Could not import.")
      );
    } finally {
      setImporting(false);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const raw = await f.text();
    setText(raw);
    await runImport(raw);
    if (file.current) file.current.value = "";
  };

  const switchPicked = async (on: boolean) => {
    const targets = pickedLooks.filter((l) => l.key && l.record);
    if (!targets.length) return;
    setSwitching(true);
    setNote(null);
    try {
      for (const l of targets) {
        const { draft: _was, ...rest } = l.record!;
        await saveContentDraft(l.key!, { value: (on ? rest : { ...rest, draft: true }) as never });
      }
      setNote(LOOKS_COPY.switched(targets.length, on));
    } catch (err) {
      setNote(errorLine(err, "Could not save."));
    } finally {
      await store.refresh();
      setSwitching(false);
    }
  };

  const byId = (list: LookPreview[] | undefined, id: string) => list?.find((p) => p.id === id);

  return (
    <>
      <aside className={colClass} aria-label="Looks">
        <div className={colHead}>
          <b>{LOOKS_COPY.looks}</b>
          <div className="text-[12px] text-ink-medium">
            {LOOKS_COPY.looksHint} · {LOOKS_COPY.count(looks.length)}
          </div>
          <input
            type="search"
            aria-label={LOOKS_COPY.search}
            placeholder={LOOKS_COPY.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="mt-2 box-border h-8 w-full rounded-md border border-paper-parchment bg-paper-white px-2"
          />
          <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Show">
            {(Object.keys(LOOKS_COPY.filters) as Filter[]).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={btnClass({ sm: true, primary: filter === f })}
              >
                {LOOKS_COPY.filters[f]}
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-3 text-[12px]">
            <button
              type="button"
              className={linkClass}
              onClick={() => setPicked((s) => new Set([...s, ...shown.map((l) => l.id)]))}
            >
              {LOOKS_COPY.selectShown}
            </button>
            <button type="button" className={linkClass} onClick={() => setPicked(new Set())}>
              {LOOKS_COPY.clear}
            </button>
          </div>
        </div>
        {shown.length ? (
          <ul
            className="m-0 grid list-none grid-cols-2 gap-2 p-[14px] max-[1180px]:grid-cols-1"
            aria-label="Every look"
          >
            {shown.map((l) => (
              <LookCard key={l.id} l={l} on={picked.has(l.id)} onToggle={() => toggle(l.id)} />
            ))}
          </ul>
        ) : (
          <p className="m-0 px-[14px] py-3 text-ink-medium">{LOOKS_COPY.none}</p>
        )}
      </aside>

      <section className={colClass} aria-label={LOOKS_COPY.sheet}>
        <div className={colPad}>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="m-0 font-display text-[18px] font-semibold! leading-[1.25]">
              {LOOKS_COPY.sheet}
            </h2>
            <div className="flex-1" />
            <label className="flex items-center gap-1.5 text-[12px] text-ink-dark">
              {LOOKS_COPY.sample}
              <select
                value={sample}
                onChange={(e) => setSample(e.target.value as Sample)}
                className="h-8 rounded-md border border-paper-parchment bg-paper-white px-1.5"
              >
                {(Object.keys(LOOKS_COPY.samples) as Sample[]).map((s) => (
                  <option key={s} value={s}>
                    {LOOKS_COPY.samples[s]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={btnClass({ primary: true })}
              disabled={!picked.size || drawing}
              onClick={() => void draw()}
            >
              {drawing
                ? LOOKS_COPY.drawing
                : LOOKS_COPY.draw(Math.min(picked.size, LOOKS_PREVIEW_MAX))}
            </button>
          </div>
          <p className="mb-0 mt-1.5 text-[12px] text-ink-medium">
            {LOOKS_COPY.sheetLine}
            {picked.size > LOOKS_PREVIEW_MAX ? ` ${LOOKS_COPY.drawCap(picked.size)}` : ""}
          </p>
          {sheetError ? (
            <p role="alert" className="mb-0 mt-2 text-[var(--bn-bad-ink)]">
              {sheetError}
            </p>
          ) : null}
        </div>
        <div data-testid="bn-contact-sheet">
          {sheet ? (
            sheet.ids.map((id) => (
              <SheetFor
                key={id}
                item={looks.find((l) => l.id === id)}
                live={byId(sheet.live, id)}
                draft={byId(sheet.draft, id)}
                sample={sample}
              />
            ))
          ) : (
            <p className="m-0 border-t border-paper-sand px-4 py-3 text-ink-medium">
              {LOOKS_COPY.pickFirst}
            </p>
          )}
        </div>
        <VersionsSection
          store={store}
          refreshKey={versionsKey}
          onRollback={(version, liveVersion) =>
            setDialog({ kind: "rollback", version, liveVersion })
          }
        />
      </section>

      <aside className={colClass} aria-label="Import and publish">
        <div>
          <Sec title={LOOKS_COPY.importTitle}>
            <p className="m-0 mb-2 text-[12px] text-ink-medium">{LOOKS_COPY.importLine}</p>
            <textarea
              aria-label={LOOKS_COPY.importBox}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              rows={8}
              placeholder='[{"id": "harbour", "record": {"name": "Harbour", "when": "…", "tags": [], "palette": {"slides": {}}, "kit": {}}}]'
              className="box-border w-full rounded-md border border-paper-parchment bg-[var(--bn-field)] p-2 font-mono text-[12px]"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btnClass({ primary: true })}
                disabled={!text.trim() || importing}
                onClick={() => void runImport(text)}
              >
                {importing ? LOOKS_COPY.importing : LOOKS_COPY.importGo}
              </button>
              <label className={`${btnClass()} cursor-pointer`}>
                {LOOKS_COPY.upload}
                <input
                  ref={file}
                  type="file"
                  accept="application/json,.json"
                  aria-label={LOOKS_COPY.upload}
                  className="sr-only"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              </label>
            </div>
            {importError ? (
              <p role="alert" className="mb-0 mt-2 text-[var(--bn-bad-ink)]">
                {importError}
              </p>
            ) : null}
            {importOut ? (
              <div className="mt-2" data-testid="bn-import-results">
                <div role="status" className="font-semibold">
                  {LOOKS_COPY.imported(importOut)}
                </div>
                <ul className="m-0 list-none p-0">
                  {importOut.results.map((r, i) => (
                    <li key={`${r.id}-${i}`}>
                      <CheckRow
                        line={
                          r.status === "saved"
                            ? { ok: true, text: `${r.id}: saved as a draft` }
                            : { ok: false, text: `${r.id}: ${r.reasons.join("; ")}` }
                        }
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Sec>
          <Sec title={LOOKS_COPY.picked(picked.size)}>
            <div className="flex gap-2">
              <button
                type="button"
                className={btnClass()}
                disabled={switching || !pickedLooks.some((l) => l.key && l.record)}
                onClick={() => void switchPicked(true)}
              >
                {LOOKS_COPY.switchOn}
              </button>
              <button
                type="button"
                className={btnClass()}
                disabled={switching || !pickedLooks.some((l) => l.key && l.record)}
                onClick={() => void switchPicked(false)}
              >
                {LOOKS_COPY.switchOff}
              </button>
            </div>
            <p className="mb-0 mt-2 text-[12px] text-ink-medium">
              {switching ? LOOKS_COPY.switching : (note ?? LOOKS_COPY.switchLine)}
            </p>
          </Sec>
        </div>
        <div className="sticky bottom-0 z-[1] flex flex-col gap-0.5 bg-block-bg px-4 py-3 shadow-[0_-1px_0_var(--color-paper-sand)]">
          {canPublish ? (
            <>
              <button
                type="button"
                className={btnClass({ primary: true, tall: true, block: true })}
                disabled={!publishRows.length || Boolean(blocked)}
                onClick={() =>
                  setDialog({
                    kind: "publish",
                    drafts: publishRows,
                    liveVersion: store.data?.liveVersion ?? 0,
                  })
                }
              >
                {LOOKS_COPY.publish(publishRows.length)}
              </button>
              <div className="text-[12px] text-ink-medium">{blocked ?? LOOKS_COPY.publishLine}</div>
            </>
          ) : (
            <div className="text-[12px] text-ink-medium">{NO_PUBLISH_LINE}</div>
          )}
        </div>
      </aside>
      {dialog ? (
        <PublishDialog
          target={dialog}
          store={store}
          onClose={() => setDialog(null)}
          onDone={() => setVersionsKey((n) => n + 1)}
        />
      ) : null}
    </>
  );
}
