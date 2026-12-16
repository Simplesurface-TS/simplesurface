"use client";

/**
 * Design (B5a): the slide theme, today's one (`skill:design/theme/SKILL.md`).
 *
 * - Left: the theme (live or your draft), then the layouts and the chart kinds the code has, read-only.
 * - Centre: every field of the theme, the font from the fonts code can measure, Save and Discard; Versions.
 * - Right: the checks from the save, does the sample deck fit (V1, V6) on live and on your draft, the sample deck drawn
 *   with both, and Publish (the theme key only).
 *
 * A fit failure warns; it never shuts Publish (founder, 28 Oct: warn, don't block). Only what the server blocks shuts
 * it, and a draft whose theme can't be read at all.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ContentKeyRow } from "@simplesurface/shared";
import { MEASURED_FONTS, themeToSkill, type DesignPalette } from "@simplesurface/shared/design";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { SlidePage } from "@/lib/moe-bench/job-output";
import type { PublishTarget } from "@/lib/moe-bench/publish-flow";

import {
  btnClass,
  caps,
  CheckRow,
  ChecksSection,
  colClass,
  colHead,
  colPad,
  edTitle,
  mono,
  Pill,
  PublishBlock,
  Sec,
} from "./bench-next-ui";
import { SLIDE_THEME_KEY } from "./design-data";
import { publishBlockedReason, VersionsSection } from "./edit-review";
import { PublishDialog } from "./publish-dialog";
import type { CheckLine, DesignScreenData, LayoutItem, SamplePage, ThemeSide } from "./types";

export const DESIGN_COPY = {
  themes: "Theme",
  themesHint: "How every slide looks",
  themeName: "Slide theme",
  themeLine:
    "The colours and the font every slide, chart and table is drawn in, on screen and in PowerPoint.",
  live: "Live",
  draft: "Your draft",
  layouts: "Layouts",
  layoutsHint: "Where things sit on a slide",
  layoutsCode: "Layouts change in code for now.",
  charts: "Charts",
  chartsHint: "The kinds of chart code draws",
  chartsCode: "Chart kinds change in code for now.",
  fits: (r: string[]) => `Fits: ${r.join(", ")}`,
  howItWorks: "Moe picks a layout and writes the words.",
  howItWorksRest:
    " Code places every box, measures every line, and draws the same slide on screen and in PowerPoint.",
  font: "Font",
  fontHint: "Only fonts code has character widths for, so text is fitted to its box.",
  fontOff: (f: string) => `${f} (fitted with Arial's widths)`,
  badColour: (names: string[]) => `Write each colour as #RRGGBB: ${names.join(", ")}.`,
  saveLine: "Your draft is used only in bench workspaces until you publish.",
  saveDraft: "Save draft",
  discardDraft: "Discard draft",
  saving: "Saving…",
  notSaved: "Not saved",
  unreadable: (why: string) => `This theme can't be read: ${why}`,
  draftUnreadable: (why: string) =>
    `Your draft's theme can't be read, so it can't be published: ${why}. Discard it to start again from live.`,
  loading: "Loading the theme…",
  noKey: "This server has no slide theme key.",
  onSave: "On every save",
  fitTitle: "Does it fit",
  fitAll: (n: number) => `All ${n} sample slides fit`,
  fitWhat:
    "Each block fits its region (V1), and every line of text fits its space, measured in the theme's own font (V6).",
  noDraft: "No draft yet.",
  deckTitle: "Sample deck, on screen",
  deckLine:
    "The cover and every block with sample figures, laid out here with live and with your draft.",
  deckNoDraft: "Save a draft to see it next to live.",
  notDrawn: (why: string) => `Not drawn: ${why}`,
  fitWarn: (n: number) =>
    `${n} ${n === 1 ? "slide doesn't" : "slides don't"} fit in your draft. Publishing still works: check ${n === 1 ? "it" : "them"} first.`,
} as const;

const subHead = "border-y border-paper-sand bg-block-bg px-[14px] pb-2.5 pt-3";

const HEX = /^#[0-9A-Fa-f]{6}$/;

/** The theme's colour fields, grouped, in the skill file's words. Any field not named here shows under "Other". */
const GROUPS: { title: string; fields: [field: string, label: string][] }[] = [
  {
    title: "Colours",
    fields: [
      ["paper", "Background"],
      ["ink", "Body text"],
      ["inkMuted", "Secondary text"],
      ["inkFaint", "Footers and sources"],
      ["titleInk", "Headlines"],
      ["eyebrowInk", "Line above the headline"],
      ["accent", "Highlights"],
      ["band", "Cover and opener panels"],
      ["bandInk", "Text on those panels"],
      ["tint", "Takeaway panel"],
      ["rule", "Thin rules"],
    ],
  },
  {
    title: "Charts",
    fields: [
      ["gridline", "Gridlines"],
      ["grey", "Marks not in focus"],
      ["forecast", "Forecast values"],
    ],
  },
  {
    title: "Tables",
    fields: [
      ["tableRule", "Row rules"],
      ["tableHeadRule", "Rule under the header"],
      ["tableHeadInk", "Header text"],
    ],
  },
];
const NAMED = new Set([
  "series",
  "rating",
  "font",
  ...GROUPS.flatMap((g) => g.fields.map(([f]) => f)),
]);
const RATING_PARTS = [
  ["bg", "fill"],
  ["fg", "text"],
  ["mark", "dot"],
] as const;
type Level = keyof DesignPalette["rating"];

const hhmm = (iso: string | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
};

const readable = (s: ThemeSide | null): s is Extract<ThemeSide, { palette: unknown }> =>
  !!s && "palette" in s;

/** Every colour in the theme, by the name it shows under, for the #RRGGBB check. */
function colours(p: DesignPalette): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(p))
    if (typeof v === "string" && k !== "font") out.push([k, v]);
  p.series.forEach((c, i) => out.push([`series ${i + 1}`, c]));
  for (const [level, r] of Object.entries(p.rating))
    for (const [part] of RATING_PARTS) out.push([`rating ${level} ${part}`, r[part]]);
  return out;
}

// ------------------------------------------------------------------------------------------------------- the left

function ThemeCard({ data }: { data: DesignScreenData }) {
  const side = readable(data.draft) ? data.draft : readable(data.live) ? data.live : null;
  const p = side?.palette;
  const swatch = p ? [p.paper, p.titleInk, p.accent, ...p.series.slice(1, 3)] : [];
  return (
    <div className="mx-[14px] mb-2 mt-2.5 rounded-lg border border-accent-amber-muted bg-[var(--bn-field)] p-1.5 shadow-[0_0_0_1px_var(--color-accent-amber-muted)]">
      {swatch.length ? (
        <span className="mb-1.5 flex h-[22px] overflow-hidden rounded-sm border border-black/10">
          {swatch.map((hex, i) => (
            <i key={i} className="flex-1" style={{ background: hex }} />
          ))}
        </span>
      ) : null}
      <span className="flex items-center justify-between gap-2">
        <b className="text-[12.5px] font-semibold">{DESIGN_COPY.themeName}</b>
        {data.row ? (
          <Pill tone={data.row.draft ? "draft" : "live"}>
            {data.row.draft ? DESIGN_COPY.draft : DESIGN_COPY.live}
          </Pill>
        ) : null}
      </span>
    </div>
  );
}

/** A layout's regions drawn on a slide, in the live theme's colours where it has them. */
function LayoutPreview({ l, p }: { l: LayoutItem; p: DesignPalette | undefined }) {
  const fill = {
    text: p?.rule ?? "#D5DAE2",
    exhibit: p?.forecast ?? "#A9DAD5",
    panel: p?.tint ?? "#EDF6F5",
    strip: p?.tint ?? "#EDF6F5",
    band: p?.band ?? "#14264A",
  };
  return (
    <svg
      viewBox="0 0 960 540"
      role="img"
      aria-label={`${l.name} layout`}
      className="h-[45px] w-[80px] flex-none rounded-sm border border-paper-parchment"
      style={{ background: p?.paper ?? "#FFFFFF" }}
    >
      {l.regions.map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill={fill[r.kind]} rx={6} />
      ))}
    </svg>
  );
}

function ReadOnlyLists({ data }: { data: DesignScreenData }) {
  const p = readable(data.live) ? data.live.palette : undefined;
  return (
    <>
      <div className={subHead}>
        <b>{DESIGN_COPY.layouts}</b>
        <div className="text-[12px] text-ink-medium">{DESIGN_COPY.layoutsHint}</div>
      </div>
      <ul className="m-0 list-none px-[14px] py-1.5" aria-label={DESIGN_COPY.layouts}>
        {data.layouts.map((l) => (
          <li
            key={l.id}
            className="flex items-start gap-2.5 border-t border-paper-sand py-2 first:border-t-0"
          >
            <LayoutPreview l={l} p={p} />
            <span className="min-w-0">
              <span className="block text-ink-black">{l.name}</span>
              <span className="block text-[12px] text-ink-medium">{l.line}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="px-[14px] pb-2.5 text-[12px] text-ink-medium">{DESIGN_COPY.layoutsCode}</div>
      <div className={subHead}>
        <b>{DESIGN_COPY.charts}</b>
        <div className="text-[12px] text-ink-medium">{DESIGN_COPY.chartsHint}</div>
      </div>
      <ul className="m-0 list-none px-[14px] py-1.5" aria-label={DESIGN_COPY.charts}>
        {data.charts.map((c) => (
          <li key={c.id} className="border-t border-paper-sand py-2 first:border-t-0">
            <span className="block text-ink-black">{c.name}</span>
            <span className="block text-[12px] text-ink-medium">{c.line}</span>
            <span className="block text-[12px] text-ink-medium">{DESIGN_COPY.fits(c.fits)}</span>
          </li>
        ))}
      </ul>
      <div className="px-[14px] pb-3 text-[12px] text-ink-medium">{DESIGN_COPY.chartsCode}</div>
    </>
  );
}

// ----------------------------------------------------------------------------------------------------- the centre

function ColourField(props: {
  name: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const ok = HEX.test(props.value);
  return (
    <label
      title={props.name}
      className="flex min-w-0 items-center gap-2 rounded-md border border-paper-sand bg-[var(--bn-field)] px-[7px] py-[5px]"
    >
      <input
        type="color"
        aria-label={`${props.label}, colour picker`}
        value={ok ? props.value.toLowerCase() : "#000000"}
        onChange={(e) => props.onChange(e.target.value.toUpperCase())}
        className="h-[22px] w-[22px] flex-none cursor-pointer rounded-sm border border-black/10 bg-transparent p-0"
      />
      <span className="min-w-0 flex-1 text-[12px] leading-[1.3]">
        <span className="block overflow-hidden text-ellipsis whitespace-nowrap font-semibold text-ink-black">
          {props.label}
        </span>
        <input
          aria-label={props.label}
          value={props.value}
          spellCheck={false}
          onChange={(e) => props.onChange(e.target.value.trim())}
          className={`w-full border-0 bg-transparent p-0 font-mono text-[12px] ${ok ? "text-ink-medium" : "text-[var(--bn-bad-ink)]"}`}
        />
      </span>
    </label>
  );
}

const grid = "grid grid-cols-2 gap-2 max-[1180px]:grid-cols-1 min-[1400px]:grid-cols-3";

function ThemeForm(props: {
  start: DesignPalette;
  text: string;
  row: ContentKeyRow;
  store: DesignScreenData["store"];
}) {
  const { start, row, store } = props;
  const [form, setForm] = useState<DesignPalette>(start);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  const bad = colours(form)
    .filter(([, v]) => !HEX.test(v))
    .map(([k]) => k);
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const setSeries = (i: number, v: string) =>
    setForm((f) => ({ ...f, series: f.series.map((c, j) => (j === i ? v : c)) }));
  const setRating = (level: Level, part: "bg" | "fg" | "mark", v: string) =>
    setForm((f) => ({ ...f, rating: { ...f.rating, [level]: { ...f.rating[level], [part]: v } } }));
  const font = form.font ?? "Arial";
  const fonts = MEASURED_FONTS.includes(font) ? MEASURED_FONTS : [...MEASURED_FONTS, font];
  const other = Object.entries(form).filter(
    (e): e is [string, string] => typeof e[1] === "string" && !NAMED.has(e[0])
  );

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      await store.save(SLIDE_THEME_KEY, { value: themeToSkill(props.text, form) });
    } catch (err) {
      const b = (err as { body?: { message?: unknown } } | null)?.body;
      setNote(
        `${DESIGN_COPY.notSaved}: ${typeof b?.message === "string" ? b.message : errorLine(err)}`
      );
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    setBusy(true);
    setNote(null);
    try {
      await store.discard(SLIDE_THEME_KEY);
    } catch (err) {
      setNote(errorLine(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {GROUPS.map((g) => (
        <fieldset key={g.title} className="m-0 mt-[14px] border-0 p-0">
          <legend className={`mb-2 p-0 ${caps}`}>{g.title}</legend>
          <div className={grid}>
            {g.fields
              .filter(([f]) => typeof (form as unknown as Record<string, unknown>)[f] === "string")
              .map(([f, label]) => (
                <ColourField
                  key={f}
                  name={f}
                  label={label}
                  value={(form as unknown as Record<string, string>)[f]!}
                  onChange={(v) => set(f, v)}
                />
              ))}
          </div>
          {g.title === "Charts" ? (
            <>
              <div className="mb-1.5 mt-2.5 text-[12px] text-ink-medium">
                Chart series, in order
              </div>
              <div className={grid}>
                {form.series.map((c, i) => (
                  <ColourField
                    key={i}
                    name={`series[${i}]`}
                    label={`Series ${i + 1}`}
                    value={c}
                    onChange={(v) => setSeries(i, v)}
                  />
                ))}
              </div>
            </>
          ) : null}
        </fieldset>
      ))}
      <fieldset className="m-0 mt-[14px] border-0 p-0">
        <legend className={`mb-2 p-0 ${caps}`}>Ratings</legend>
        {(Object.keys(form.rating) as Level[]).map((level) => {
          const r = form.rating[level];
          return (
            <div key={level} className="mb-2 flex items-center gap-2">
              <span
                className="w-[74px] flex-none rounded-sm px-2 py-1 text-center text-[12px] font-semibold"
                style={{ background: r.bg, color: r.fg }}
              >
                {level}
              </span>
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-2 max-[1180px]:grid-cols-1">
                {RATING_PARTS.map(([part, word]) => (
                  <ColourField
                    key={part}
                    name={`rating.${level}.${part}`}
                    label={`${level} ${word}`}
                    value={r[part]}
                    onChange={(v) => setRating(level, part, v)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </fieldset>
      {other.length ? (
        <fieldset className="m-0 mt-[14px] border-0 p-0">
          <legend className={`mb-2 p-0 ${caps}`}>Other</legend>
          <div className={grid}>
            {other.map(([f, v]) => (
              <ColourField key={f} name={f} label={f} value={v} onChange={(x) => set(f, x)} />
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="mt-[14px] max-w-[320px]">
        <label className={`mb-2 block ${caps}`} htmlFor="bn-theme-font">
          {DESIGN_COPY.font}
        </label>
        <select
          id="bn-theme-font"
          value={font}
          onChange={(e) => setForm((f) => ({ ...f, font: e.target.value }))}
          className="h-8 w-full rounded-md border border-paper-parchment bg-[var(--bn-field)] pl-2.5 pr-1.5"
        >
          {fonts.map((f) => (
            <option key={f} value={f}>
              {MEASURED_FONTS.includes(f) ? f : DESIGN_COPY.fontOff(f)}
            </option>
          ))}
        </select>
        <div className="mt-1 text-[12px] text-ink-medium">{DESIGN_COPY.fontHint}</div>
      </div>
      {bad.length ? (
        <div className="mt-2 text-[12px] text-[var(--bn-bad-ink)]">
          {DESIGN_COPY.badColour(bad)}
        </div>
      ) : null}
      <DraftBar
        hasDraft={!!row.draft}
        busy={busy}
        canSave={dirty && !bad.length}
        onSave={() => void save()}
        onDiscard={() => void discard()}
      />
      {note ? <Alert>{note}</Alert> : null}
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mt-2 rounded-md bg-[var(--bn-bad-tint)] px-2.5 py-2 text-[12px] text-[var(--bn-bad-ink)]"
    >
      {children}
    </div>
  );
}

function DraftBar(props: {
  hasDraft: boolean;
  busy: boolean;
  canSave: boolean;
  onSave?: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="mt-[14px] flex flex-wrap items-center justify-between gap-2">
      <span className="text-[12px] text-ink-medium">{DESIGN_COPY.saveLine}</span>
      <span className="flex gap-1.5">
        <button
          type="button"
          className={btnClass({ sm: true })}
          disabled={props.busy || !props.hasDraft}
          onClick={props.onDiscard}
        >
          {DESIGN_COPY.discardDraft}
        </button>
        {props.onSave ? (
          <button
            type="button"
            className={btnClass({ sm: true, primary: true })}
            disabled={props.busy || !props.canSave}
            onClick={props.onSave}
          >
            {props.busy ? DESIGN_COPY.saving : DESIGN_COPY.saveDraft}
          </button>
        ) : null}
      </span>
    </div>
  );
}

function ThemePane({ data }: { data: DesignScreenData }) {
  const { row, store } = data;
  const [busy, setBusy] = useState(false);
  if (!row)
    return (
      <p className="text-ink-medium">
        {store.status === "loading" ? DESIGN_COPY.loading : DESIGN_COPY.noKey}
      </p>
    );
  // The form starts from your draft when you have one, else from live.
  const side = data.draft ?? data.live;
  return (
    <div data-pane="theme">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className={edTitle}>{DESIGN_COPY.themeName}</h2>
          <div className={mono}>{row.key}</div>
        </div>
        <Pill tone={row.draft ? "draft" : "live"}>
          {row.draft
            ? `${DESIGN_COPY.draft} · saved ${hhmm(row.draft.updatedAt)}`
            : DESIGN_COPY.live}
        </Pill>
      </div>
      <p className="mb-0 mt-1.5 text-ink-medium">{DESIGN_COPY.themeLine}</p>
      {!side ? null : readable(side) ? (
        <ThemeForm
          // A new save (or a discard) starts the form again from what is now saved.
          key={row.draft?.updatedAt ?? `live-${row.liveVersion}`}
          start={side.palette}
          text={side.text}
          row={row}
          store={store}
        />
      ) : (
        <>
          <Alert>{DESIGN_COPY.unreadable(side.error)}</Alert>
          {row.draft ? (
            <DraftBar
              hasDraft
              busy={busy}
              canSave={false}
              onDiscard={() => {
                setBusy(true);
                void store.discard(SLIDE_THEME_KEY).finally(() => setBusy(false));
              }}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ the right

function fitLines(side: ThemeSide): CheckLine[] {
  if (!readable(side)) return [{ ok: false, text: DESIGN_COPY.unreadable(side.error) }];
  const failing = side.deck.flatMap((p) =>
    p.fit.map(
      (f): CheckLine => ({ ok: true, warn: true, text: `${p.name}: ${f.reason}`, id: f.check })
    )
  );
  return failing.length ? failing : [{ ok: true, text: DESIGN_COPY.fitAll(side.deck.length) }];
}

const fitCount = (side: ThemeSide | null): number =>
  readable(side) ? side.deck.filter((p) => p.fit.length).length : 0;

function FitSection({ data }: { data: DesignScreenData }) {
  const sides: { id: "live" | "draft"; label: string; side: ThemeSide | null }[] = [
    { id: "live", label: DESIGN_COPY.live, side: data.live },
    { id: "draft", label: DESIGN_COPY.draft, side: data.draft },
  ];
  return (
    <Sec title={DESIGN_COPY.fitTitle}>
      {sides.map(({ id, label, side }) => (
        <div key={id} data-fit={id} className="mb-1.5">
          <div className="text-[12px] text-ink-medium">{label}</div>
          {side ? (
            fitLines(side).map((l, i) => <CheckRow key={i} line={l} />)
          ) : (
            <div className="py-1 text-ink-medium">{DESIGN_COPY.noDraft}</div>
          )}
        </div>
      ))}
      <div className="text-[12px] text-ink-medium">{DESIGN_COPY.fitWhat}</div>
    </Sec>
  );
}

/** The width a slide thumbnail gets in its grid cell (the column narrows below 1180px). */
function useCellWidth(cols: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(150);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const gap = 8;
    const measure = () =>
      setW(Math.max(80, Math.floor((el.clientWidth - gap * (cols - 1)) / cols)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [cols]);
  return { ref, w };
}

function Cell({ page, w, label }: { page: SamplePage | undefined; w: number; label: string }) {
  if (!page) return <span />;
  const fails = page.fit.length > 0;
  return (
    <div
      aria-label={`${page.name}, ${label}${fails ? ", does not fit" : ""}`}
      role="group"
      className={fails ? "rounded-sm ring-2 ring-semantic-error" : undefined}
    >
      {page.layout ? (
        <SlidePage page={{ layout: page.layout }} width={w} />
      ) : (
        <div
          className="flex items-center justify-center rounded-sm border border-paper-parchment bg-[var(--bn-field)] p-2 text-center text-[12px] text-[var(--bn-bad-ink)]"
          style={{ width: w, height: Math.round((w * 9) / 16) }}
        >
          {DESIGN_COPY.notDrawn(page.fit.map((f) => f.reason).join("; "))}
        </div>
      )}
    </div>
  );
}

function DeckSection({ data }: { data: DesignScreenData }) {
  const live = readable(data.live) ? data.live.deck : [];
  const draft = readable(data.draft) ? data.draft.deck : null;
  const cols = draft ? 2 : 1;
  const { ref, w } = useCellWidth(cols);
  // Live and draft pages pair on their place in the deck, so a page one side couldn't draw never shifts the rest.
  const keys = [...live.map((p) => p.key), ...(draft ?? []).map((p) => p.key)].filter(
    (k, i, all) => all.indexOf(k) === i
  );
  const byKey = (deck: SamplePage[] | null, k: string) => deck?.find((p) => p.key === k);
  return (
    <Sec title={DESIGN_COPY.deckTitle}>
      <div className="mb-2 text-[12px] text-ink-medium">
        {DESIGN_COPY.deckLine}
        {draft ? null : ` ${DESIGN_COPY.deckNoDraft}`}
      </div>
      <div
        ref={ref}
        data-testid="bn-sample-deck"
        className={`grid gap-x-2 gap-y-1 ${draft ? "grid-cols-2" : "grid-cols-1"}`}
      >
        <span className={caps}>{DESIGN_COPY.live}</span>
        {draft ? <span className={caps}>{DESIGN_COPY.draft}</span> : null}
        {keys.map((k) => {
          const l = byKey(live, k);
          const d = byKey(draft, k);
          return (
            <div key={k} className="contents">
              <div className={`${draft ? "col-span-2" : ""} mt-1.5 text-[12px] text-ink-dark`}>
                {(l ?? d)!.name}
              </div>
              <Cell page={l} w={w} label={DESIGN_COPY.live} />
              {draft ? <Cell page={d} w={w} label={DESIGN_COPY.draft} /> : null}
            </div>
          );
        })}
      </div>
    </Sec>
  );
}

// ------------------------------------------------------------------------------------------------------- the screen

export function DesignScreen(props: { data: DesignScreenData; canPublish: boolean }) {
  const { data, canPublish } = props;
  const { row, store } = data;
  const [dialog, setDialog] = useState<PublishTarget | null>(null);
  const [versionsKey, setVersionsKey] = useState(0);
  const drafts = row?.draft ? [row] : [];
  const blocked = drafts.length
    ? data.draft && !readable(data.draft)
      ? DESIGN_COPY.draftUnreadable(data.draft.error)
      : publishBlockedReason(drafts, store)
    : null;
  const misfits = fitCount(data.draft);
  return (
    <>
      <aside className={colClass} aria-label="Theme, layouts and charts">
        <div className={colHead}>
          <b>{DESIGN_COPY.themes}</b>
          <div className="text-[12px] text-ink-medium">{DESIGN_COPY.themesHint}</div>
        </div>
        <ThemeCard data={data} />
        <ReadOnlyLists data={data} />
      </aside>

      <section className={colClass} aria-label="Design editor">
        <div className={colPad}>
          <div className="mb-3 flex items-center gap-2.5 rounded-lg border border-paper-sand bg-paper-white px-3 py-[9px] text-ink-dark">
            <span aria-hidden="true">✎</span>
            <span>
              <b className="text-ink-black">{DESIGN_COPY.howItWorks}</b>
              {DESIGN_COPY.howItWorksRest}
            </span>
          </div>
          <ThemePane data={data} />
        </div>
        {row ? (
          <VersionsSection
            store={store}
            refreshKey={versionsKey}
            onRollback={(version, liveVersion) =>
              setDialog({ kind: "rollback", version, liveVersion })
            }
          />
        ) : null}
      </section>

      <aside className={colClass} aria-label="Does the sample deck fit">
        <div>
          {row?.draft ? (
            <ChecksSection
              checks={{
                ranAt: hhmm(row.draft.updatedAt),
                groups: [
                  {
                    heading: DESIGN_COPY.onSave,
                    lines: row.draft.tests.map(
                      (t): CheckLine => ({
                        ok: t.ok,
                        ...(t.warn ? { warn: true } : {}),
                        text: t.why ?? t.id,
                        id: t.id,
                      })
                    ),
                  },
                ],
              }}
            />
          ) : null}
          {row ? <FitSection data={data} /> : null}
          {row ? <DeckSection data={data} /> : null}
        </div>
        {drafts.length ? (
          <PublishBlock
            canPublish={canPublish}
            blockedReason={blocked}
            onPublish={() =>
              setDialog({ kind: "publish", drafts, liveVersion: store.data?.liveVersion ?? 0 })
            }
            {...(misfits && !blocked ? { footer: DESIGN_COPY.fitWarn(misfits) } : {})}
          />
        ) : !canPublish && store.data ? (
          <PublishBlock canPublish={false} />
        ) : null}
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
