/**
 * Why a planned slide was left out, in one of five true causes, and the card's note built from them (the bench's
 * `dropped_reason_true` reads `cause` on every dropped slide). A slide is only ever left out for the failure that is
 * still standing after the repairs (repair.ts), so the first failure names the cause.
 *
 *   typed_figure     the slide wrote a figure of its own: typed in its words, or worked out (a share, a growth) where the
 *                    sources cannot bear it
 *   chart_sum        a chart's parts do not add up to the whole they claim (a donut at 120%), or to a stated total
 *   no_fact          the slide stands on no fact: a figure the sources do not hold, or no slide came back at all
 *   label_mismatch   a label, period or unit on a figure that its source does not give
 *   inconsistent     the slide disagrees with another slide, or will not fit or draw
 *   cost_limit       the job reached its cost limit before the slide was written (handed over as its part's sentences)
 *   time_limit       the same for its time limit
 *
 * Failures are plain sentences from the checks (checks.ts, claims.ts, the design library); this is the one place that
 * reads them, so the wording of a note can never say more than the check found.
 */

export type DropCause =
  | "typed_figure"
  | "chart_sum"
  | "no_fact"
  | "label_mismatch"
  | "inconsistent"
  | "cost_limit"
  | "time_limit";

/** A figure written into the slide's words, or a worked-out figure left where it cannot be drawn. */
const TYPED =
  /\btypes a figure\b|\bprints internal ids\b|^[A-Z][\w -]*(?: \(\w+\))?: (?:share|growth|cagr|change|total|sum)\b/;
/** Parts that do not add up: a donut off 100%, a waterfall's steps, a total a passage states. */
const CHART_SUM =
  /\bparts add to\b|\bsteps add to\b|\bparts are levels\b|\bis under 5% of the whole\b|\bstates a total of\b/;
/** A label, period or unit the fact does not carry. */
const LABEL =
  /^The fact for .* is rejected\b|\bis not the label of\b|, but its fact is for\b|\bis titled\b.*, but it shows\b|^The words give .* for\b/;
/** A figure with nothing behind it. */
const NO_FACT =
  /\bis not a figure in the facts\b|\bis not a number in this section\b|which is not in this slide's "from"|\bhas no fact\b|\bno slide came back\b|\bThe reply is no slide\b|\ba number to check\b|\bhas no value for every\b/;

/** The cause a failure names. Anything that is none of the four is a slide that did not hold together. */
export function causeOf(failure: string): DropCause {
  if (TYPED.test(failure)) return "typed_figure";
  if (CHART_SUM.test(failure)) return "chart_sum";
  if (LABEL.test(failure)) return "label_mismatch";
  if (NO_FACT.test(failure)) return "no_fact";
  return "inconsistent";
}

/** What was taken out of the plan: an element (a figure or a chart) of a slide, or, last, a slide's own content. */
export type Removed = {
  /** The slide (1 is the cover) it was taken out of. */
  slide: number;
  element: "figure" | "chart" | "slide";
  /** figure: left out; chart: shown as text or left out; slide: its part's own sentences or table (never removed). */
  how: "left_out" | "text" | "sentences";
  cause: DropCause;
  headline: string;
  /** The failure that was standing, as a plain sentence. */
  why: string;
  /** A figure that two slides gave differently: what it is called, and the slide whose figure was kept. */
  label?: string;
  kept?: number;
};

const slidesList = (n: number[]) => {
  const u = [...new Set(n)].sort((a, z) => a - z);
  return u.length === 1
    ? `slide ${u[0]}`
    : `slides ${u.slice(0, -1).join(", ")} and ${u[u.length - 1]}`;
};

/**
 * What was taken out, in the analyst's words and nothing else: "The chart on slide 6 didn't add up, so I showed its
 * figures as text." A figure that failed the source check is removed silently (CEO, 22 Oct: no card line about removed
 * figures, ours or two slides' that disagreed). Null when nothing is said (nothing is said on the card then).
 */
export function removedNote(removed: readonly Removed[]): string | null {
  const out: string[] = [];
  for (const how of ["text", "left_out"] as const) {
    const g = removed.filter((r) => r.element === "chart" && r.how === how);
    if (!g.length) continue;
    const one = g.length === 1;
    const reason = g.every((r) => r.cause === "chart_sum")
      ? "didn't add up"
      : "couldn't be drawn from the sources";
    const tail =
      how === "text"
        ? `so I showed ${one ? "its" : "their"} figures as text`
        : `so I left ${one ? "it" : "them"} out`;
    out.push(
      `The chart${one ? "" : "s"} on ${slidesList(g.map((r) => r.slide))} ${reason}, ${tail}.`
    );
  }
  // Slides the job reached its limit before writing: one line each for the cost limit and the time limit.
  for (const cause of ["cost_limit", "time_limit"] as const) {
    const g = removed.filter((r) => r.element === "slide" && r.cause === cause);
    if (g.length)
      out.push(
        `I stopped at the ${cause === "cost_limit" ? "cost" : "time"} limit, so ${slidesList(g.map((r) => r.slide))} show${g.length === 1 ? "s" : ""} their part's own material.`
      );
  }
  for (const r of removed.filter(
    (x) => x.element === "slide" && x.cause !== "cost_limit" && x.cause !== "time_limit"
  ))
    out.push(
      `Slide ${r.slide} had nothing with a source behind it, so it shows its part's own material.`
    );
  return out.length ? out.join(" ") : null;
}

export type Repaired = { headline: string; cause: DropCause; did: string };
