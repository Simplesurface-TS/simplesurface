/**
 * Doubts (wave 1 batch 1, C9): what the figure records let code doubt about an answer, logged and never shown. The
 * checker model says what each claim is about (the entity) and the period it states; code compares those with the
 * records that back the claim's figures:
 *
 *   entity_in_source  no backing record carries the entity's words in its hints, its sentence or the source's head
 *                     ("What was Atlas Copco's revenue?" answered with a figure from an Ericsson table);
 *   period_matches    the claim's period and every backing record's period are known and differ;
 *   derived_unbacked  a figure of the answer matches no record Moe read, no calculation and no sum written out;
 *   ratio_word        "doubled", "tripled" … with no figures beside it that bear the ratio out.
 *
 * Nothing here blocks an answer or reaches the analyst: each doubt is written as a `check` step row labelled `doubt`.
 */
import {
  backs,
  entityInHints,
  periodMatches,
  ratioWordDoubts,
  type Figure,
} from "@simplesurface/shared/figures";
import { periodIn } from "@simplesurface/shared/report-numbers";
import type { Claim } from "./cite.js";
import { citedRecords, figuresOf, unmarked } from "./cite.js";
import type { EvidenceStore } from "./evidence.js";
import { calcRecords, writtenCalculations } from "./filing/figure-check.js";
import { defineNumber } from "../moe-content/store.js";

export type DoubtKind = "entity_in_source" | "period_matches" | "derived_unbacked" | "ratio_word";
export type Doubt = { kind: DoubtKind; claim: string; why: string };

const SHORT = 200;
const claimChars = defineNumber("setting:doubts.claim_chars", SHORT);
const clipTo = (n: number) => (s: string) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The ratio words of a text that its own figures do not bear out. */
export function ratioDoubts(text: string): Doubt[] {
  const short = clipTo(claimChars());
  return ratioWordDoubts(unmarked(text)).map((d) => ({
    kind: "ratio_word" as const,
    claim: short(d.sentence),
    why:
      d.why === "no_figures"
        ? `"${d.word}" has no two figures beside it to check it`
        : `"${d.word}" says ×${d.says}; the figures beside it give ×${d.ratio?.toFixed(2)}`,
  }));
}

/** The doubts of an answer's claims, against the evidence store's records. */
export function claimDoubts(claims: Claim[], answer: string, ev: EvidenceStore): Doubt[] {
  const out: Doubt[] = [];
  const short = clipTo(claimChars());
  const sums = calcRecords(writtenCalculations(answer).join("\n"));
  const heads = new Map<string, ReturnType<EvidenceStore["ledger"]>>();
  const headOf = (sourceId: string) => {
    if (!heads.has(sourceId)) heads.set(sourceId, ev.ledger(sourceId));
    return heads.get(sourceId)?.head;
  };
  for (const c of claims) {
    const figures = figuresOf(c.raw);
    if (!figures.length) continue;
    const cited = c.cites.length ? citedRecords(ev, c.cites) : [];
    const backing: Figure[] = [];
    const loose: string[] = [];
    for (const f of figures) {
      const hits = cited.filter((r) => backs(f, r));
      if (hits.length) {
        backing.push(...hits);
        continue;
      }
      // Not in what the claim cites: a record of anything Moe read, a calculation, or a sum the answer writes out.
      const known = ev.figures.some((r) => backs(f, r)) || sums.some((r) => backs(f, r));
      if (!known) loose.push(f.raw);
    }
    if (loose.length)
      out.push({
        kind: "derived_unbacked",
        claim: short(c.text),
        why: `${loose.join(", ")} matches no figure Moe read, no calculation and no sum written in the answer`,
      });
    if (!backing.length) continue;
    // A figure worked out has no entity of its own to compare.
    const readOnes = backing.filter((r) => r.how !== "calculate");
    const about = c.about?.trim();
    if (
      about &&
      readOnes.length &&
      !readOnes.some((r) => entityInHints(about, r, headOf(r.sourceId)))
    )
      out.push({
        kind: "entity_in_source",
        claim: short(c.text),
        why: `"${about}" is not in the heading, row, column, sentence or page head of the figures that back it (${readOnes
          .slice(0, 3)
          .map((r) => r.raw)
          .join(", ")})`,
      });
    const period = c.period?.trim() ? periodIn(c.period) : null;
    if (period && !backing.some((r) => periodMatches(period, r)))
      out.push({
        kind: "period_matches",
        claim: short(c.text),
        why: `the claim is for ${c.period}; the figures that back it are for ${[
          ...new Set(backing.map((r) => r.period?.label).filter(Boolean)),
        ].join(", ")}`,
      });
  }
  return out;
}
