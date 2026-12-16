// Reads one web page whole, for the record: its text up to a cap, never for the prompt. A `.pdf` address goes through the
// guarded fetch and the PDF reader (every page up to the cap, no provider cost); anything else through Exa's page text
// with the larger cap. What Moe is shown of the page is chosen by the read tool, from the same call's highlights.
import {
  exaRead,
  exaReadFull,
  EXA_READ_CAP,
  type PageRead,
} from "../../lib/search-providers/exa.js";
import { fetchUrlAsPdf } from "../../lib/pdf-url-fetch.js";
import { readPdf } from "./pdf.js";
import { PASSAGE_CHARS, PDF_STORED_CHARS } from "./types.js";

/** The most of a page the record keeps. */
export const WHOLE_PAGE_CAP = EXA_READ_CAP;
/** Passages a 200,000-character page can fill: what a PDF read asks for. */
export const PDF_MAX_PASSAGES = Math.ceil(WHOLE_PAGE_CAP / PASSAGE_CHARS) + 1;
/** A PDF read for the chat is read to its last page: every page's passages, up to this many (PDF_STORED_CHARS). */
export const PDF_WHOLE_PASSAGES = Math.ceil(PDF_STORED_CHARS / PASSAGE_CHARS) + 1;
const MAX_PDF_BYTES = 40 * 1024 * 1024;
/** A PDF link is tried as a PDF this long, then as an ordinary page. */
const PDF_TIMEOUT_MS = 12_000;

const isPdfUrl = (url: string) => /\.pdf(?:$|[?#])/i.test(url);

/** What a read of a whole page gives back. */
export type WholePage = PageRead & {
  /** The fetch hit the cap (or a PDF was read only to its passage limit): the stored page is the start of the source. */
  cut: boolean;
  how: "pdf" | "page";
  /** A PDF's passages in reading order, each labelled "Page N:". */
  passages?: string[];
  /** A PDF read only in part says so in plain words ("Read pages 1–30 of 212."). */
  note?: string;
};

class TimedOut extends Error {}

/** A PDF address read as a PDF: its passages, or null when it can't be fetched or read as one here. */
async function readPdfAt(
  url: string,
  timeoutMs: number,
  maxPassages: number,
  /** Give up on the whole fetch-and-read after this long (the read tool); none for the file maker's patient read. */
  raceMs?: number
): Promise<{ passages: string[]; note?: string } | null> {
  let timer: NodeJS.Timeout | undefined;
  // A read nobody waits for any more (the race was lost) stops downloading and parsing.
  const stop = new AbortController();
  try {
    const job = (async () => {
      const got = await fetchUrlAsPdf(url, {
        maxBytes: MAX_PDF_BYTES,
        timeoutMs,
        signal: stop.signal,
      });
      return readPdf({
        name: "source.pdf",
        mimeType: "application/pdf",
        bytes: got.bytes,
        maxPassages,
        signal: stop.signal,
      });
    })();
    // A fetch that outlives the timeout is left to finish and be dropped.
    job.catch(() => undefined);
    const read = await Promise.race([
      job,
      ...(raceMs
        ? [
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                stop.abort();
                reject(new TimedOut());
              }, raceMs);
            }),
          ]
        : []),
    ]);
    return read.ok ? { passages: read.passages, ...(read.note ? { note: read.note } : {}) } : null;
  } catch {
    // Not reachable as a PDF from here: the page reader takes it.
    stop.abort();
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One page read whole, up to `cap` characters (200,000). The same single call as before: Exa returns the page text and
 * the passages relevant to `focus` together, so a larger cap costs nothing more. Throws only where exaRead does.
 */
export async function readWholePage(
  url: string,
  opts: { focus: string; cap?: number }
): Promise<WholePage> {
  const cap = opts.cap ?? WHOLE_PAGE_CAP;
  if (isPdfUrl(url)) {
    const pdf = await readPdfAt(url, PDF_TIMEOUT_MS, PDF_WHOLE_PASSAGES, PDF_TIMEOUT_MS);
    if (pdf)
      return {
        ok: true,
        text: pdf.passages.join("\n\n"),
        highlights: [],
        usd: 0,
        cut: !!pdf.note,
        how: "pdf",
        passages: pdf.passages,
        ...(pdf.note ? { note: pdf.note } : {}),
      };
  }
  const page = await exaRead(url, opts.focus, { cap });
  return { ...page, cut: page.ok && page.text.length >= cap - 100, how: "page" };
}

/* ───────────────────────── a source read in full, for the file makers ───────────────────────── */

export type FullRead = { text: string; usd: number; how: string };
export type ReadFull = (url: string, signal?: AbortSignal) => Promise<FullRead | null>;

/**
 * Reads a cited page in full: a PDF link through the guarded fetch and the PDF reader (every page, up to the cap),
 * anything else through Exa's page text (up to the cap). Null when it can't be read; the stored text is used then.
 */
export const readSourceFull: ReadFull = async (url, signal) => {
  if (signal?.aborted) throw signal.reason ?? new Error("stopped");
  if (isPdfUrl(url)) {
    const pdf = await readPdfAt(url, 30_000, PDF_MAX_PASSAGES);
    if (pdf) return { text: pdf.passages.join("\n\n"), usd: 0, how: "pdf" };
  }
  try {
    const page = await exaReadFull(url, WHOLE_PAGE_CAP + 1);
    return page.ok && page.text.trim() ? { text: page.text, usd: page.usd, how: "page" } : null;
  } catch {
    return null;
  }
};

/* ───────────────────────── reading some pages of a document ───────────────────────── */

/** The place a passage starts with ("Page 12:", "Slide 4:"), as its number; null for a passage with none. */
export const placeOf = (passage: string): number | null => {
  const m = /^(?:Page|Slide) (\d+):/.exec(passage);
  return m ? Number(m[1]) : null;
};

/** "12-15", "12–15", "7", "3, 9-10" as page numbers; null when the text names none. */
export function parsePages(spec: string): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(/[,;]/)) {
    const m = /^\s*(\d{1,5})\s*(?:[-–—]|to)?\s*(\d{1,5})?\s*$/i.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (b < a || b - a > 500) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out.size ? out : null;
}

/** "pages 12–15 of 212" for the passages chosen, from the pages asked for and the document's last page (if known). */
export function pagesNote(wanted: Set<number>, total: number | null): string {
  const nums = [...wanted].sort((a, b) => a - b);
  const range = nums.length === 1 ? `page ${nums[0]}` : `pages ${nums[0]}–${nums.at(-1)}`;
  return total ? `${range} of ${total}` : range;
}

/** The passages that sit on the pages asked for, in reading order. */
export const passagesOnPages = (passages: string[], wanted: Set<number>): string[] =>
  passages.filter((p) => {
    const n = placeOf(p);
    return n !== null && wanted.has(n);
  });

/**
 * How many pages the document has, when that is known: from "Read pages 1–30 of 212." in the reader's note, else (a
 * document read to its end) the last page its passages reach. A document read only in part with no count has none.
 */
export function lastPageOf(passages: string[], note?: string, complete = !note): number | null {
  const fromNote = /\bof (\d+)\b/.exec(note ?? "")?.[1];
  if (fromNote) return Number(fromNote);
  if (!complete) return null;
  let last = 0;
  for (const p of passages) last = Math.max(last, placeOf(p) ?? 0);
  return last || null;
}
