"use client";

/**
 * A published Library publication, read in the browser: the page at /library/<slug> and the landing page's preview.
 *
 *   - A deck: the share reader's deck (components/reader/shared-deck.tsx), one page at a time, and under it every figure
 *     on that page; opening one shows what it is in its source's own words and the source it stands for, with its link.
 *   - A workbook: its sheets as a grid, each formula shown when its cell is picked, and the XLSX to download.
 *   - Per item, "Open in Simplesurface": the reader's own copy, free to open and change (use-library-copy.ts).
 *
 * The funnel (lib/library.ts sendLibraryEvent): a view on mount, a page moved, a source opened, Open clicked.
 * `compact` is the landing's preview: a shorter deck, the workbook named rather than shown, and a link to the page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, Download, ExternalLink, Loader2, Table2 } from "lucide-react";
import { SharedDeck } from "@/components/reader/shared-deck";
import {
  fetchLibraryDeck,
  fetchLibraryWorkbook,
  libraryDownloadUrl,
  sendLibraryEvent,
  type LibraryDeck,
  type LibraryFigure,
  type LibraryItem,
  type LibraryPublication,
  type LibraryWorkbook,
} from "@/lib/library";
import { useLibraryCopy } from "./use-library-copy";

const LOAD_FAILED = "Couldn't load this. Check your connection and reload the page.";

const BUTTON_PRIMARY =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md bg-accent-amber px-3.5 py-2 text-[13px] font-medium text-on-accent hover:brightness-95 disabled:opacity-50";
const BUTTON_QUIET =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-paper-parchment bg-paper-white px-3 py-2 text-[13px] text-ink-medium hover:bg-paper-sand";

function OpenButton({ slug, item }: { slug: string; item: LibraryItem }) {
  const copy = useLibraryCopy(slug, item.id);
  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={copy.open}
        disabled={copy.busy}
        className={BUTTON_PRIMARY}
        data-testid={`library-open-${item.role}`}
      >
        {copy.busy ? <Loader2 size={14} className="animate-spin" /> : null}
        {copy.label}
      </button>
      {copy.error ? (
        <p role="alert" className="text-[12px] text-semantic-error">
          {copy.error}
        </p>
      ) : null}
    </div>
  );
}

function FigureRow({
  value,
  figure,
  onOpen,
}: {
  value: string;
  figure: LibraryFigure;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const first = figure.sources[0];
  return (
    <li className="border-b border-paper-parchment last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
        className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-paper-sand/60"
      >
        <span className="min-w-[72px] font-mono text-[13px] font-medium tabular-nums text-ink-black">
          {value}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-medium">
          {first ? first.name : "Source not named"}
        </span>
        <ChevronDown
          size={14}
          className={`flex-shrink-0 text-ink-light transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open ? (
        <div className="pb-3 pl-[84px] pr-2 text-[13px] leading-[1.55] text-ink-dark">
          {figure.context ? (
            <blockquote className="border-l-2 border-accent-amber pl-3 text-ink-dark">
              {figure.context}
            </blockquote>
          ) : null}
          {figure.period ? (
            <p className="mt-1.5 text-[12px] text-ink-medium">Period: {figure.period}</p>
          ) : null}
          {figure.sources.length ? (
            <ul className="mt-2 space-y-1">
              {figure.sources.map((s) => (
                <li key={`${s.name}${s.url ?? ""}`} className="text-[12px] text-ink-medium">
                  {s.url ? (
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="inline-flex items-center gap-1 text-ink-black underline decoration-paper-parchment underline-offset-2 hover:decoration-accent-amber"
                    >
                      {s.name}
                      <ExternalLink size={11} />
                    </a>
                  ) : (
                    <span className="text-ink-black">{s.name}</span>
                  )}
                  {[s.publisher, s.year].filter(Boolean).length ? (
                    <span> · {[s.publisher, s.year].filter(Boolean).join(", ")}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[12px] text-ink-medium">
              Worked out from the document the deck was made from.
            </p>
          )}
        </div>
      ) : null}
    </li>
  );
}

function DeckPanel({ slug, item, compact }: { slug: string; item: LibraryItem; compact: boolean }) {
  const [deck, setDeck] = useState<LibraryDeck | null>(null);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchLibraryDeck(slug, item.id)
      .then((d) => !cancelled && setDeck(d))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [slug, item.id]);

  const onPage = useCallback(
    (n: number) => {
      setAt(n);
      sendLibraryEvent(slug, "slide_moved", { itemId: item.id });
    },
    [slug, item.id]
  );

  const page = deck?.reader?.slides[at];
  const figures = deck?.reader?.figures ?? {};
  const figs = (page?.figs ?? []).filter((ref) => figures[ref]);

  return (
    <section
      aria-label={`Deck: ${item.title}`}
      className="rounded-lg border border-paper-parchment bg-paper-white"
    >
      <div
        className={`w-full bg-paper-cream/60 ${compact ? "h-[300px] sm:h-[380px]" : "h-[300px] sm:h-[460px] md:h-[580px]"} py-3`}
      >
        {deck ? (
          <SharedDeck deck={deck} onPage={onPage} keyboard={false} />
        ) : (
          <div className="flex h-full items-center justify-center text-[13px] text-ink-medium">
            {failed ? LOAD_FAILED : <Loader2 size={18} className="animate-spin text-ink-light" />}
          </div>
        )}
      </div>
      <div className="border-t border-paper-parchment px-4 py-3">
        <h3 className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-medium">
          Figures on this slide
        </h3>
        {figs.length ? (
          <ul className={`mt-1 ${compact ? "max-h-[180px] overflow-y-auto" : ""}`}>
            {figs.map((ref) => (
              <FigureRow
                key={`${at}:${ref}`}
                value={figures[ref]!.value}
                figure={figures[ref]!}
                onOpen={() => sendLibraryEvent(slug, "source_opened", { itemId: item.id })}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-[13px] text-ink-medium">
            {deck ? "No figures on this slide. Move on to see each figure's source." : " "}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-paper-parchment px-4 py-3">
        <p className="text-[12px] text-ink-medium">
          Your own copy of the deck: change it, add sources, make it yours. Free.
        </p>
        <OpenButton slug={slug} item={item} />
      </div>
    </section>
  );
}

/** "A", "B" … "AD": a sheet's column letters. */
function columnName(n: number): string {
  let s = "";
  for (let k = n + 1; k > 0; k = Math.floor((k - 1) / 26))
    s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

function WorkbookPanel({
  slug,
  item,
  compact,
  href,
}: {
  slug: string;
  item: LibraryItem;
  compact: boolean;
  href: string;
}) {
  const [book, setBook] = useState<LibraryWorkbook | null>(null);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState(0);
  const [picked, setPicked] = useState<{ r: number; c: number } | null>(null);

  useEffect(() => {
    if (compact) return;
    let cancelled = false;
    fetchLibraryWorkbook(slug, item.id)
      .then((b) => !cancelled && setBook(b))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [slug, item.id, compact]);

  const sheets = item.sheets ?? [];
  const current = book?.sheets[sheet];
  const cell = picked && current ? current.rows[picked.r]?.[picked.c] : null;

  return (
    <section
      aria-label={`Workbook: ${item.title}`}
      className="rounded-lg border border-paper-parchment bg-paper-white"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-medium">
            <Table2 size={13} /> Companion workbook
          </p>
          <p className="mt-1 truncate text-[14px] font-medium text-ink-black">{item.title}</p>
          {sheets.length ? (
            <p className="mt-0.5 text-[12px] text-ink-medium">
              {sheets.length === 1 ? "1 sheet" : `${sheets.length} sheets`}: {sheets.join(", ")}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {compact ? (
            <Link href={href} className={BUTTON_QUIET}>
              See the workbook
            </Link>
          ) : (
            <a href={libraryDownloadUrl(slug, item.id)} className={BUTTON_QUIET}>
              <Download size={13} /> XLSX
            </a>
          )}
          <OpenButton slug={slug} item={item} />
        </div>
      </div>
      {compact ? null : book && current ? (
        <div className="border-t border-paper-parchment">
          {book.sheets.length > 1 ? (
            <div
              role="tablist"
              aria-label="Sheets"
              className="flex gap-1 overflow-x-auto px-3 pt-2"
            >
              {book.sheets.map((s, k) => (
                <button
                  key={s.name}
                  role="tab"
                  type="button"
                  aria-selected={k === sheet}
                  onClick={() => {
                    setSheet(k);
                    setPicked(null);
                  }}
                  className={`whitespace-nowrap rounded-t-md border border-b-0 px-3 py-1.5 text-[12px] ${
                    k === sheet
                      ? "border-paper-parchment bg-paper-white text-ink-black"
                      : "border-transparent text-ink-medium hover:text-ink-black"
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          ) : null}
          <p
            className="min-h-[34px] border-y border-paper-parchment bg-paper-cream/60 px-3 py-2 font-mono text-[12px] text-ink-dark"
            aria-live="polite"
          >
            {picked ? (
              <>
                <span className="text-ink-medium">{`${columnName(picked.c)}${picked.r + 1}`}</span>
                {cell?.f ? <span> = {cell.f}</span> : null}
                {cell?.t ? <span className="text-ink-medium"> → {cell.t}</span> : null}
              </>
            ) : (
              <span className="text-ink-medium">Pick a cell to see its formula.</span>
            )}
          </p>
          <div className="max-h-[480px] overflow-auto">
            <table className="border-collapse text-[12px]">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 min-w-[40px] border border-paper-parchment bg-paper-sand" />
                  {current.rows[0]?.map((_, c) => (
                    <th
                      key={c}
                      scope="col"
                      className="sticky top-0 z-10 min-w-[88px] border border-paper-parchment bg-paper-sand px-2 py-1 font-mono font-normal text-ink-medium"
                    >
                      {columnName(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {current.rows.map((row, r) => (
                  <tr key={r}>
                    <th
                      scope="row"
                      className="sticky left-0 z-10 border border-paper-parchment bg-paper-sand px-2 py-1 text-right font-mono font-normal text-ink-medium"
                    >
                      {r + 1}
                    </th>
                    {row.map((c, k) => (
                      <td
                        key={k}
                        className={`max-w-[240px] border border-paper-parchment p-0 ${
                          picked?.r === r && picked?.c === k
                            ? "outline outline-2 outline-accent-amber"
                            : ""
                        }`}
                      >
                        {c ? (
                          <button
                            type="button"
                            onClick={() => setPicked({ r, c: k })}
                            title={c.f ? `=${c.f}` : undefined}
                            className={`block w-full max-w-[240px] cursor-cell truncate px-2 py-1 ${
                              /^[-+(]?[\d.,]+%?\)?$/.test(c.t)
                                ? "text-right tabular-nums"
                                : "text-left"
                            } ${c.b ? "font-semibold" : ""} ${c.f ? "text-ink-black" : "text-ink-dark"}`}
                          >
                            {c.t}
                          </button>
                        ) : null}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {current.cut ? (
            <p className="border-t border-paper-parchment px-3 py-2 text-[12px] text-ink-medium">
              This sheet is larger than the page shows. Download the XLSX or open your own copy to
              see all of it.
            </p>
          ) : null}
        </div>
      ) : (
        <div className="border-t border-paper-parchment px-4 py-6 text-center text-[13px] text-ink-medium">
          {failed ? (
            "The workbook can't be shown here. Download the XLSX to read it."
          ) : (
            <Loader2 size={16} className="mx-auto animate-spin text-ink-light" />
          )}
        </div>
      )}
    </section>
  );
}

function ReportPanel({ slug, item }: { slug: string; item: LibraryItem }) {
  return (
    <section
      aria-label={`Report: ${item.title}`}
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-paper-parchment bg-paper-white px-4 py-3"
    >
      <div>
        <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-medium">Report</p>
        <p className="mt-1 text-[14px] font-medium text-ink-black">{item.title}</p>
      </div>
      <OpenButton slug={slug} item={item} />
    </section>
  );
}

export function PublicationReader({
  publication,
  compact = false,
}: {
  publication: LibraryPublication;
  compact?: boolean;
}) {
  const { slug } = publication;
  const href = `/library/${slug}`;
  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    sendLibraryEvent(slug, "view");
  }, [slug]);

  const items = useMemo(() => publication.items, [publication.items]);
  return (
    <div className="flex flex-col gap-5" data-testid="library-reader">
      {items.map((item) =>
        item.role === "deck" && item.format === "simpleslides" ? (
          <DeckPanel key={item.id} slug={slug} item={item} compact={compact} />
        ) : item.role === "workbook" && item.format === "xlsx" ? (
          <WorkbookPanel key={item.id} slug={slug} item={item} compact={compact} href={href} />
        ) : (
          <ReportPanel key={item.id} slug={slug} item={item} />
        )
      )}
    </div>
  );
}
