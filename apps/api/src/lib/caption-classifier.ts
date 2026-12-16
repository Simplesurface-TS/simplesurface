/**
 * Sprint 39B Phase 1 — caption shape classifier.
 *
 * Pure, deterministic functions used by the one-off survey script
 * (`apps/api/scripts/survey-captions.ts`). Lives under `src/lib` so
 * the existing vitest config (`src/**\/*.test.ts`) picks up the
 * sibling test file without configuration changes.
 *
 * Why these five categories: see Sprint 39B agent brief
 * (`.claude/plans/sprint-39b-agent-brief.md`). The Phase 2 parser
 * shape (strict / tolerant / wide-fallback) is gated on the
 * percentage of rows that fall into `exact_match`.
 *
 * Design call Q2 (locked): free-text captions migrate to
 * `{ text: rawString, sourceId: undefined }`, NEVER
 * `sourceId: "legacy"`. The "legacy" sentinel would render fake
 * citation pills on user-typed notes. Phase 1 only counts shapes;
 * Phase 2 enforces the rule.
 */

export type CaptionCategory = "exact_match" | "pageish" | "fileish" | "free_text" | "empty";

/** Documented Sprint 15.5 shape: `Page 3 · acme-10k.pdf`. */
const EXACT_MATCH_RE = /^Page \d+ · .+\.\w+$/u;
/** Starts with "Page <digits>" but missing the file-extension tail. */
const PAGEISH_RE = /^Page \d+\b/u;
/** Ends with a file-extension-looking suffix (`.pdf`, `.docx`, etc.). */
const FILEISH_RE = /\.\w+$/u;

/**
 * Classify a single caption string into one of five shape buckets.
 *
 * `null` / `undefined` are treated as `empty` — the survey script
 * filters these at the SQL layer too, but defending in code keeps
 * the function total over `unknown`-shaped JSONB.
 */
export function classifyCaption(value: unknown): CaptionCategory {
  if (typeof value !== "string") return "empty";
  if (value.trim().length === 0) return "empty";

  if (EXACT_MATCH_RE.test(value)) return "exact_match";
  if (PAGEISH_RE.test(value)) return "pageish";
  if (FILEISH_RE.test(value)) return "fileish";
  return "free_text";
}

/**
 * Redact obvious PII from caption sample strings before they land
 * in survey output. Captions are user- or extraction-authored free
 * text; conservative regex passes catch the common shapes (emails,
 * phone numbers, name-ish "Firstname Lastname" pairs).
 *
 * This is BEST-EFFORT, not a security boundary. The survey output
 * file (`*.example.json`) is checked in with synthetic data only;
 * real survey output is gitignored. Use the redacted samples for
 * orchestrator review only — never paste them into PRs or issues
 * without a human re-read.
 *
 * Redaction strategy:
 *  - emails  → `[email]`
 *  - phones  → `[phone]` (loose: 7+ consecutive digits with optional
 *              separators, including international dial-codes)
 *  - names   → `[name]`  (two consecutive Capitalised words; will
 *              also flag legitimate proper nouns like "New York" —
 *              acceptable false-positive for a survey sample)
 */
export function redactPii(value: string): string {
  let out = value;
  // Emails first — they contain @ and dots that the phone regex
  // would otherwise nibble at.
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, "[email]");
  // Phone-ish: optional +, digits/spaces/dashes/parens, 7+ digits total.
  out = out.replace(/\+?\d[\d\s().-]{6,}\d/gu, (match) => {
    const digitCount = (match.match(/\d/gu) ?? []).length;
    return digitCount >= 7 ? "[phone]" : match;
  });
  // Name-ish: two consecutive capitalised words. Conservative — only
  // matches ASCII letters; will miss accented names but won't over-
  // redact common tokens like "Page 3" or "Q1 2025".
  out = out.replace(/\b[A-Z][a-z]{1,}\s+[A-Z][a-z]{1,}\b/gu, "[name]");
  return out;
}

export interface CategoryBucket {
  count: number;
  samples: string[];
}

export type Histogram = Record<CaptionCategory, CategoryBucket>;

export function emptyHistogram(): Histogram {
  return {
    exact_match: { count: 0, samples: [] },
    pageish: { count: 0, samples: [] },
    fileish: { count: 0, samples: [] },
    free_text: { count: 0, samples: [] },
    empty: { count: 0, samples: [] },
  };
}

export const SAMPLE_LIMIT = 5;

/**
 * Mutating accumulator used by both the dry-run path and the (future,
 * gated) DB path. Caller passes the histogram in so streaming row
 * iteration stays O(1) memory regardless of dataset size.
 */
export function accumulate(
  histogram: Histogram,
  caption: unknown,
  options: { redact: boolean } = { redact: true }
): void {
  const category = classifyCaption(caption);
  const bucket = histogram[category];
  bucket.count += 1;
  if (
    bucket.samples.length < SAMPLE_LIMIT &&
    typeof caption === "string" &&
    caption.trim().length > 0
  ) {
    // We sample only non-empty strings: whitespace-only entries
    // are noise in the histogram report. The COUNT still includes
    // them (they're real rows in the DB) — only the samples list
    // is filtered.
    bucket.samples.push(options.redact ? redactPii(caption) : caption);
  }
}
