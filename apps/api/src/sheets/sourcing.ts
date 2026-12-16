/**
 * What a simplesheet's file says about where each input comes from, for Moe (walk 18 Nov: after making or changing a
 * simplesheet Moe said its figures were "cited in my answer above", and called an EHPA figure sourced that the file
 * labels Moe's assumption). Moe's words knew only the counts, never which figure the file labels what; this gives him
 * the file's own record, per figure.
 *
 *   provenanceOf    the inputs as code holds them (reconciled inputs.json on a made file; the Sources sheet on a changed
 *                   one), the scenario switch aside: counts, the figures labelled Source with their source, and the
 *                   figures labelled Moe's assumption with why (the record's Where: "No source found", "Carried over
 *                   from Moe's earlier file …"; else the Bench's default reason).
 *   provenanceText  the line Moe reads (prompt:simplesheet.PROVENANCE), then how to speak of it
 *                   (prompt:simplesheet.SOURCING). Code proves the labels; the Bench holds every word.
 */
import { defineTable, defineText, fill } from "../moe-content/store.js";

export type SourcingInput = {
  sheet: string;
  cell: string;
  label: string;
  basis: "source" | "analyst" | "assumption";
  source?: string;
  where?: string;
  switch?: boolean;
};

/** The file's labels, per figure (kept on the made file's job record: file-maker/outcome.ts). */
export type InputProvenance = {
  counts: { source: number; analyst: number; assumption: number };
  sourced: { cell: string; label: string; source: string }[];
  assumptions: { cell: string; label: string; why: string }[];
};

/** How many figures of each list are kept on the record. */
const MAX_KEPT = 40;
/** How many of each list Moe reads by default (the rest are counted). */
const MAX_SAID = 8;

const PROVENANCE = {
  counts:
    "The file labels its {{total}} inputs: {{source}} Source, {{analyst}} the analyst's, {{assumption}} Moe's assumption.",
  sourced: " Source: {{list}}.",
  assumptions: " Moe's assumption: {{list}}.",
  sourced_item: "{{label}} ({{cell}}, {{source}})",
  assumption_item: "{{label}} ({{cell}}): {{why}}",
  why_default: "no cited fact holds it",
  more: "; and {{n}} more",
  elsewhere: " Each figure's label: read {{address}}.",
};
/** The file's labels as Moe reads them (prompt:simplesheet.PROVENANCE). */
const provenanceWords = defineTable("prompt:simplesheet.PROVENANCE", PROVENANCE);

/** How Moe speaks of where the figures come from (prompt:simplesheet.SOURCING): short, said first. */
const sourcingRule = defineText(
  "prompt:simplesheet.SOURCING",
  " Say where these figures come from only as labelled here: Moe's assumption is yours, never sourced or cited above."
);

const at = (sheet: string, cell: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? `${sheet}!${cell}` : `'${sheet}'!${cell}`;

/** The file's labels, per figure, from the inputs as code holds them (the scenario switch aside). */
export function provenanceOf(inputs: readonly SourcingInput[]): InputProvenance {
  const out: InputProvenance = {
    counts: { source: 0, analyst: 0, assumption: 0 },
    sourced: [],
    assumptions: [],
  };
  for (const d of inputs) {
    if (d.switch) continue;
    out.counts[d.basis]++;
    const cell = at(d.sheet, d.cell);
    const label = (d.label || cell).slice(0, 80);
    if (d.basis === "source" && out.sourced.length < MAX_KEPT)
      out.sourced.push({ cell, label, source: (d.source ?? "").slice(0, 100) });
    else if (d.basis === "assumption" && out.assumptions.length < MAX_KEPT)
      out.assumptions.push({ cell, label, why: (d.where ?? "").slice(0, 100) });
  }
  return out;
}

/** How much of the lists a reader gets (the chat briefing steps it down with its level). */
export type ProvenanceSize = {
  /** The figures named per list (the rest are counted); 0 names none and points at `address`. */
  items?: number;
  /** The longest one named figure runs, in characters. */
  itemChars?: number;
  /** Where every figure's label is read in full ("job://…"), said when a list is cut. */
  address?: string;
};

/** A text at most `max` characters. */
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * The line Moe reads after a simplesheet is made or changed: the counts and how to speak of them first, then the
 * figures labelled Source and Moe's assumption, as many as `size` allows. "" when it has no inputs.
 */
export function provenanceText(p: InputProvenance, size: ProvenanceSize = {}): string {
  const { source, analyst, assumption } = p.counts;
  const total = source + analyst + assumption;
  if (!total) return "";
  const w = provenanceWords();
  const items = Math.max(0, size.items ?? MAX_SAID);
  const chars = size.itemChars ?? 300;
  let cutShort = false;
  const list = <T>(xs: readonly T[], n: number, item: (x: T) => string) => {
    if (n > items) cutShort = true;
    return (
      xs
        .slice(0, items)
        .map((x) => cut(item(x), chars))
        .join("; ") + (n > items ? fill(w.more, { n: String(n - items) }) : "")
    );
  };
  const sourced =
    items && p.sourced.length
      ? fill(w.sourced, {
          list: list(p.sourced, source, (x) =>
            fill(w.sourced_item, { label: x.label, cell: x.cell, source: x.source || "-" })
          ),
        })
      : "";
  const assumptions =
    items && p.assumptions.length
      ? fill(w.assumptions, {
          list: list(p.assumptions, assumption, (x) =>
            fill(w.assumption_item, { label: x.label, cell: x.cell, why: x.why || w.why_default })
          ),
        })
      : "";
  if (!items && (source || assumption)) cutShort = true;
  const elsewhere = cutShort && size.address ? fill(w.elsewhere, { address: size.address }) : "";
  return (
    fill(w.counts, {
      total: String(total),
      source: String(source),
      analyst: String(analyst),
      assumption: String(assumption),
    }) +
    sourcingRule() +
    sourced +
    assumptions +
    elsewhere
  );
}
