/**
 * The design check's record (C6, 3 Nov): what the look at the drawn pages found, what the maker's one fix round changed,
 * and what is left, for the job's outcome. Moe reads it through the two formatters below (the briefing's job line and
 * `read job://…`); code sends nothing back on its own, and Moe decides what to do with it.
 *
 * Code holds the counts (literally true: see DesignCheck), the ranking and the cap of 8; the words are the Bench's
 * (prompt:slides.DESIGN_CHECK). The formatters are pure and read a stored outcome as it comes from the job row, so a
 * job made before C6 (no `designCheck`) gives no line rather than a wrong one.
 */
import { defineTable, fill } from "../moe-content/store.js";
import type { DesignCheck, DesignFinding } from "./types.js";

/** The most findings a job's outcome lists (the count left is always the whole count). */
export const MAX_FINDINGS = 8;

/** High before medium, then by page; at most MAX_FINDINGS. Tolerates plans saved before severities were kept. */
export function rankFindings(findings: readonly DesignFinding[]): DesignFinding[] {
  const rank = (f: DesignFinding) => (f.severity === "high" ? 0 : 1);
  return [...findings].sort((a, z) => rank(a) - rank(z) || a.page - z.page).slice(0, MAX_FINDINGS);
}

const uniq = (ns: readonly number[]) => [...new Set(ns)].sort((a, z) => a - z);
const countOn = (fs: readonly DesignFinding[], page: number) =>
  fs.filter((f) => f.page === page).length;

/** The check did not run, and why. */
export const notRun = (why: "renderer" | "budget" | "failed"): DesignCheck => ({
  ran: false,
  why,
});

/**
 * The check's record and the residue (every finding left, unranked), from the first look and, when the fix round
 * changed pages, the second look at them (`again`: null when that look could not be drawn). A changed page that was
 * not looked at again keeps its first findings: nothing is counted fixed that no look confirmed.
 */
export function designCheckOf(args: {
  looked: readonly number[];
  first: { flags: readonly DesignFinding[]; unchecked: readonly number[] };
  fixRound: boolean;
  changed: readonly number[];
  again?: { flags: readonly DesignFinding[]; unchecked: readonly number[] } | null;
}): { check: DesignCheck; residue: DesignFinding[] } {
  const { first, fixRound } = args;
  const changed = uniq(args.changed);
  const again = args.again ?? null;
  const rechecked = changed.filter((p) => again && !again.unchecked.includes(p));
  const residue = [
    ...first.flags.filter((f) => !rechecked.includes(f.page)),
    ...(again?.flags ?? []).filter((f) => rechecked.includes(f.page)),
  ];
  const fixedBy = rechecked.map((p) => ({
    p,
    n: Math.max(0, countOn(first.flags, p) - countOn(again?.flags ?? [], p)),
  }));
  return {
    check: {
      ran: true,
      looked: uniq(args.looked),
      found: first.flags.length,
      fixRound,
      changed,
      fixed: fixedBy.reduce((n, x) => n + x.n, 0),
      fixedOn: fixedBy.filter((x) => x.n > 0).map((x) => x.p),
      left: residue.length,
      leftOn: uniq(residue.map((f) => f.page)),
      unchecked: uniq(first.unchecked),
      findings: rankFindings(residue),
    },
    residue,
  };
}

/** The design check's words for Moe (Bench content; the counts and slide numbers are code's). */
const lines = defineTable("prompt:slides.DESIGN_CHECK", {
  found: "Design check: {{found}} found",
  clean: "Design check: nothing to fix.",
  fixed: "{{fixed}} fixed on {{slides}}",
  none_fixed: "none fixed",
  no_fix_round: "no fix round",
  left: "{{left}} left: {{slides}}",
  none_left: "none left",
  unchecked: "not looked at: {{slides}}",
  one_slide: "slide {{n}}",
  many_slides: "slides {{list}}",
  renderer: "Design check did not run: the slides could not be drawn.",
  budget: "Design check did not run: the job had reached its cost or time limit.",
  failed: "Design check did not run: the check's model call failed.",
  changed: "Its fix round changed {{slides}}.",
  finding: "Slide {{slide}}: {{text}}",
  finding_fix: "Slide {{slide}}: {{text}} Fix: {{fix}}",
  more: "{{n}} more not listed.",
});

const slidesWord = (pages: readonly number[]): string => {
  const t = lines();
  const ps = uniq(pages);
  return ps.length === 1
    ? fill(t.one_slide, { n: String(ps[0]) })
    : fill(t.many_slides, { list: ps.join(", ") });
};

const nums = (x: unknown): number[] =>
  Array.isArray(x) ? x.filter((n): n is number => Number.isInteger(n)) : [];

/** A stored outcome's design check, or null (a job before C6, a format that has none, a shape this build can't read). */
export function designCheckIn(outcome: unknown): DesignCheck | null {
  const d = (outcome as { designCheck?: unknown } | null | undefined)?.designCheck as
    | Record<string, unknown>
    | undefined;
  if (!d || typeof d !== "object") return null;
  if (d.ran === false)
    return d.why === "renderer" || d.why === "budget" || d.why === "failed" ? notRun(d.why) : null;
  if (d.ran !== true || typeof d.found !== "number" || typeof d.left !== "number") return null;
  const findings = (Array.isArray(d.findings) ? d.findings : [])
    .filter(
      (f): f is DesignFinding =>
        !!f &&
        typeof (f as DesignFinding).page === "number" &&
        typeof (f as DesignFinding).text === "string"
    )
    .slice(0, MAX_FINDINGS);
  return {
    ran: true,
    looked: nums(d.looked),
    found: d.found,
    fixRound: d.fixRound === true,
    changed: nums(d.changed),
    fixed: typeof d.fixed === "number" ? d.fixed : 0,
    fixedOn: nums(d.fixedOn),
    left: d.left,
    leftOn: nums(d.leftOn),
    unchecked: nums(d.unchecked),
    findings,
  };
}

/**
 * The design check in one line, for the briefing's job line: "Design check: 5 found, 3 fixed on slides 2, 4, 6; 2 left:
 * slides 4, 7." / "Design check did not run: …". Null when the outcome holds no design check.
 */
export function designCheckSummary(outcome: unknown): string | null {
  const c = designCheckIn(outcome);
  if (!c) return null;
  const t = lines();
  if (!c.ran) return t[c.why];
  if (!c.found && !c.left && !c.unchecked.length) return t.clean;
  const head = [fill(t.found, { found: String(c.found) })];
  if (c.found)
    head.push(
      !c.fixRound
        ? t.no_fix_round
        : c.fixed
          ? fill(t.fixed, { fixed: String(c.fixed), slides: slidesWord(c.fixedOn) })
          : t.none_fixed
    );
  const tail: string[] = [];
  if (c.left)
    tail.push(
      fill(t.left, {
        left: String(c.left),
        slides: slidesWord(c.leftOn.length ? c.leftOn : c.findings.map((f) => f.page)),
      })
    );
  else if (c.found) tail.push(t.none_left);
  if (c.unchecked.length) tail.push(fill(t.unchecked, { slides: slidesWord(c.unchecked) }));
  return `${[head.join(", "), ...tail].join("; ")}.`;
}

/**
 * The design check as `read job://…` lists it: the summary, the pages the fix round changed, then each finding left
 * with its suggested fix (at most 8, and how many more). Empty when the outcome holds no design check.
 */
export function designCheckLines(outcome: unknown): string[] {
  const summary = designCheckSummary(outcome);
  const c = designCheckIn(outcome);
  if (!summary || !c) return [];
  if (!c.ran) return [summary];
  const t = lines();
  const out = [summary];
  if (c.changed.length) out.push(fill(t.changed, { slides: slidesWord(c.changed) }));
  for (const f of c.findings)
    out.push(
      f.fix
        ? fill(t.finding_fix, { slide: String(f.page), text: f.text, fix: f.fix })
        : fill(t.finding, { slide: String(f.page), text: f.text })
    );
  if (c.left > c.findings.length) out.push(fill(t.more, { n: String(c.left - c.findings.length) }));
  return out;
}
