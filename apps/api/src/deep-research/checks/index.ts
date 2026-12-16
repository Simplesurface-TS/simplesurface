// Deep research's Check targets, registered into L2's catalogue (workflows/catalogue/checks.ts): notfound_cut,
// citation and number_grade. Each reads one item's value (a `section` {markdown, not_found} or `text`), returns one
// flag with the counts a merge totals, and, for notfound_cut, the value with its not-found list cut off. Gate mode
// holds an item whose flag is not ok; which checks run, in which mode, is the workflow definition (bench content), and
// their thresholds (step `params`, else settings) and words are bench content too. Model infers, code verifies.
import type { CheckFlag } from "@simplesurface/shared";
import { cutNotFound } from "../../free-form/not-found.js";
import { defineTable, fill } from "../../moe-content/store.js";
import { resolveCitation, type EvidenceStore } from "../../moe-next/evidence.js";
import {
  registerCheck,
  type CheckContext,
  type CheckInput,
  type CheckTarget,
} from "../../workflows/catalogue/checks.js";
import { citationCheck } from "./citation.js";
import { evidenceFromCited } from "./evidence-pages.js";
import { numberGrade } from "./number-grade.js";

/** Each check's one line on an item, in plain words (shown one layer down, never on the document's face). */
const SUMMARY = defineTable("copy:check.SUMMARY", {
  notfound_cut: "{{count}} figures not found",
  number_grade: "{{numbers}} numbers: {{found}} confirmed, {{check_this}} to check",
  citation: "{{backed}} of {{claims}} cited figures are in their passages",
});

type Readable = {
  markdown: string;
  notFound: string[];
  put: (md: string, nf: string[]) => unknown;
};

/** An item's text and how to write it back: a section's markdown, a note's text, or a text value. */
function readable(value: unknown): Readable | null {
  if (typeof value === "string") return { markdown: value, notFound: [], put: (md) => md };
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { markdown?: unknown }).markdown === "string"
  ) {
    const v = value as { markdown: string; not_found?: unknown };
    const notFound = Array.isArray(v.not_found)
      ? v.not_found.filter((x): x is string => typeof x === "string")
      : [];
    return {
      markdown: v.markdown,
      notFound,
      put: (md, nf) => ({ ...v, markdown: md, not_found: nf }),
    };
  }
  // A note ({text}): its text, written back the same way.
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { text?: unknown }).text === "string"
  ) {
    const v = value as { text: string };
    return { markdown: v.text, notFound: [], put: (md) => ({ ...v, text: md }) };
  }
  return null;
}

const ID = /\[\s*([SFCI]\d+(?:\.\d+)?(?:\s*[,;]\s*[SFCI]\d+(?:\.\d+)?)*)\s*\]/g;

/**
 * The store a check reads: the run's, when it holds every id the text cites; else (after a restart, when the run's
 * store holds only what ran since) one built from the item's saved `cited` passages.
 */
function storeFor(md: string, item: CheckInput, ctx: CheckContext): EvidenceStore {
  const ids = [...md.matchAll(ID)].flatMap((m) => m[1]!.split(/[,;]/).map((x) => x.trim()));
  const missing = ids.some((id) => !resolveCitation(ctx.evidence, id));
  return missing && item.cited && Object.keys(item.cited).length
    ? evidenceFromCited(item.cited)
    : ctx.evidence;
}

const param = (ctx: CheckContext, name: string): number | undefined =>
  typeof ctx.params[name] === "number" ? (ctx.params[name] as number) : undefined;

const unreadable = (check: CheckFlag["check"]): { flags: CheckFlag[] } => ({
  flags: [{ check, ok: false, text: "This item has no section text to check." }],
});

export const NOTFOUND_CUT: CheckTarget = {
  id: "notfound_cut",
  accepts: ["section", "text", "note"],
  async run(item) {
    const r = readable(item.value);
    if (!r) return unreadable("notfound_cut");
    const cut = cutNotFound(r.markdown);
    const notFound = [...new Set([...r.notFound, ...cut.notFound])];
    return {
      flags: [
        {
          check: "notfound_cut",
          ok: true,
          text: fill(SUMMARY().notfound_cut!, { count: String(notFound.length) }),
          counts: { not_found: notFound.length },
          data: { notFound },
        },
      ],
      value: r.put(cut.markdown, notFound),
    };
  },
};

export const CITATION: CheckTarget = {
  id: "citation",
  accepts: ["section", "text", "note"],
  async run(item, ctx) {
    // A note ({text}) is read as its text and written back the same way.
    const r = readable(item.value);
    if (!r) return unreadable("citation");
    const res = await citationCheck(r.markdown, storeFor(r.markdown, item, ctx), {
      gateBackedPct: param(ctx, "gate_backed_pct"),
    });
    // Ids that resolve to nothing are removed from the item itself, so none reaches the document as a dead chip.
    const cleaned = res.dropped.length
      ? {
          value: r.put(res.markdown, r.notFound),
        }
      : {};
    return {
      ...cleaned,
      flags: [
        {
          check: "citation",
          ok: !res.holds,
          text: fill(SUMMARY().citation!, {
            backed: String(res.backed),
            claims: String(res.figureClaims),
          }),
          counts: {
            figure_claims: res.figureClaims,
            backed: res.backed,
            unbacked: res.flagged.length,
          },
          data: {
            dropped: res.dropped,
            flagged: res.flagged.map((c) => ({
              text: c.text,
              cites: c.cites,
              missing: c.missingNumbers,
              uncited: c.uncitedNumbers,
            })),
          },
        },
      ],
    };
  },
};

export const NUMBER_GRADE: CheckTarget = {
  id: "number_grade",
  accepts: ["section", "text", "note"],
  async run(item, ctx) {
    const r = readable(item.value);
    if (!r) return unreadable("number_grade");
    const ev = storeFor(r.markdown, item, ctx);
    const res = numberGrade(r.markdown, ev, { gateFoundPct: param(ctx, "gate_found_pct") });
    const sources = new Set(res.graded.flatMap((g) => (g.source ? [g.source.url] : []))).size;
    return {
      flags: [
        {
          check: "number_grade",
          ok: !res.holds,
          text: fill(SUMMARY().number_grade!, {
            numbers: String(res.summary.numbers),
            found: String(res.summary.found),
            check_this: String(res.summary.checkThis),
          }),
          counts: {
            numbers: res.summary.numbers,
            found: res.summary.found,
            check_this: res.summary.checkThis,
            sources,
          },
          data: { graded: res.graded, reasons: res.summary.reasons },
        },
      ],
    };
  },
};

/** The deep-research checks, by id (registered in L2's catalogue when this module loads). */
export const DEEP_CHECKS = {
  notfound_cut: NOTFOUND_CUT,
  citation: CITATION,
  number_grade: NUMBER_GRADE,
} as const;

for (const t of Object.values(DEEP_CHECKS)) registerCheck(t);
