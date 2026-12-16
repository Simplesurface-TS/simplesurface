// P3: the page store (PROBE-0-BRIEF-2026-09-24.md §7 "P3. Rank and read", §12 step 4).
// Keyed by the FULL url (query string kept, unlike moe-next/evidence.ts's normUrl -- see §4
// "Deliberately not reused": normUrl drops the query string, a defect (E04 §0 item 8); two
// URLs differing only by ?id= must be two sources here). Assigns sequential source ids S1, S2,
// ... in add() order, and (when given an output directory) saves each page's text to
// pages/S<n>.txt, the file the audit pack (§11) and the chase's `read` tool (P8b) both need.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { Source } from "./types.js";
import { detectConvention } from "./numbers.js";
import type { Registry } from "./plan.js";

const READ_IN_FULL_CHAR_LIMIT = 29_900; // §7 P3: "readInFull = chars < 29,900" (the 30k request cap)
const PDF_MARKER = "%PDF-"; // the PDF file signature

const MONTHS =
  "January|February|March|April|May|June|July|August|September|October|November|December";
// Most specific first (day-month-year), so "12 March 2026" is not cut short to "March 2026".
const DATE_PATTERN = new RegExp(
  `(\\d{1,2}\\s+(?:${MONTHS})\\s+\\d{4})|((?:${MONTHS})\\s+\\d{4})|(\\d{4}-\\d{2}-\\d{2})`
);

export function detectFormat(url: string, text: string): "html" | "pdf" {
  if (/\.pdf(?:[?#]|$)/i.test(url)) return "pdf";
  if (text.startsWith(PDF_MARKER)) return "pdf";
  return "html";
}

/** The first date pattern in the first 2,000 characters, independent of whether Exa also gave a
 *  publishedDate -- §7 P3 says "both are stored", so this always runs. */
export function extractTextDate(text: string): string | null {
  const m = DATE_PATTERN.exec(text.slice(0, 2000));
  return m ? m[0] : null;
}

/** §5 "Source tiers by host pattern" -- registry.sourceTiers is keyed "1".."4", checked in
 *  that order (a host is tier 1 only if it matches one of tier 1's own patterns, never by
 *  falling out of a later tier's empty pattern list). A pattern starting with "." is a suffix
 *  match (".gov" matches "commerce.gov", not "governor.com"); anything else is a substring
 *  match ("worldbank.org" matches "data.worldbank.org"). No tier's patterns match -> tier 4
 *  ("other", §5), which is also what every tier 2/3 host gets today -- the registry gives no
 *  patterns for those two, only labels (§5 lists none), so nothing else could tell them apart. */
export function tierForHost(host: string, registry: Registry): Source["tier"] {
  for (const tier of [1, 2, 3, 4] as const) {
    const patterns = registry.sourceTiers[String(tier)]?.hostPatterns ?? [];
    const matched = patterns.some((p) => (p.startsWith(".") ? host.endsWith(p) : host.includes(p)));
    if (matched) return tier;
  }
  return 4;
}

/** Exa's own publishedDate wins when present; otherwise the text-pattern date (§7 P3). */
export function choosePageDate(
  exaPublished: string | null,
  textDate: string | null
): { pageDate: string | null; pageDateFrom: Source["pageDateFrom"] } {
  if (exaPublished) return { pageDate: exaPublished, pageDateFrom: "exa" };
  if (textDate) return { pageDate: textDate, pageDateFrom: "text" };
  return { pageDate: null, pageDateFrom: "none" };
}

export type AddPageInput = {
  url: string;
  title: string;
  host: string;
  text: string;
  exaPublished?: string | null;
  via: Source["via"];
  readMs: number;
  fetchedAt?: string;
};

export class PageStore {
  private readonly byUrl = new Map<string, Source>();
  private readonly textByUrl = new Map<string, string>();
  private nextSeq = 1;

  /** `registry`, when given, drives real tier assignment (tierForHost); every existing call
   *  site that omits it (steps 4-8's own tests) keeps today's tier 4 default unchanged. */
  constructor(
    private readonly outDir: string | null = null,
    private readonly registry: Registry | null = null
  ) {
    if (outDir) mkdirSync(outDir, { recursive: true });
  }

  has(url: string): boolean {
    return this.byUrl.has(url);
  }

  get(url: string): Source | undefined {
    return this.byUrl.get(url);
  }

  text(url: string): string | undefined {
    return this.textByUrl.get(url);
  }

  get all(): readonly Source[] {
    return [...this.byUrl.values()];
  }

  /** Idempotent: re-adding an already-seen URL returns its existing Source unchanged (P8b's
   *  `read` tool: "a URL already read costs nothing"). */
  add(input: AddPageInput): Source {
    const existing = this.byUrl.get(input.url);
    if (existing) return existing;

    const id = `S${this.nextSeq++}`;
    const exaPublished = input.exaPublished ?? null;
    const textDate = extractTextDate(input.text);
    const { pageDate, pageDateFrom } = choosePageDate(exaPublished, textDate);
    const format = detectFormat(input.url, input.text);
    const source: Source = {
      id,
      url: input.url,
      title: input.title,
      host: input.host,
      tier: this.registry ? tierForHost(input.host, this.registry) : 4,
      format,
      exaPublished,
      textDate,
      pageDate,
      pageDateFrom,
      chars: input.text.length,
      readInFull: input.text.length < READ_IN_FULL_CHAR_LIMIT,
      convention: detectConvention(input.text),
      contentSha256: createHash("sha256").update(input.text).digest("hex"),
      via: input.via,
      readMs: input.readMs,
      fetchedAt: input.fetchedAt ?? new Date().toISOString(),
    };
    this.byUrl.set(input.url, source);
    this.textByUrl.set(input.url, input.text);
    if (this.outDir) {
      writeFileSync(join(this.outDir, `${id}.txt`), input.text);
    }
    return source;
  }
}
