/**
 * A slide whose layout is the analyst's own, changed by its words only (decks S4, CEO 4 Nov): a slide they added by
 * hand (Moe has no plan for it), or one of Moe's they put pictures or charts on. Its paragraphs get new words in place
 * (splice.ts rewordSlides), so its layout, pictures and shapes stay exactly as they made them.
 *
 * Model infers, code verifies: a new figure comes only from the deck's facts, written as its ref ({A1:n4}) and printed
 * by code as the facts write it; a figure typed as text must be one the slide already shows. One that fails goes back
 * for a fix round; a change the facts can't carry is declined in plain words, and the slide stays as it was.
 */
import { plainLine } from "./claims.js";
import { factsDigest, figureSpans, type Facts } from "./facts.js";
import { addDigestChars, declined, limitDeclined } from "./edit.js";
import { fillTokens, LimitStop, maxRounds, Tally } from "./make.js";
import { substituteTypedFigures } from "./repair.js";
import { wordsMessages, wordsRepair } from "./prompts.js";
import type { MakerDeps, StepTiming } from "./types.js";
import type { Msg } from "../moe-next/llm.js";

export type WordsTarget = {
  /** The page as the analyst sees it in the file now. */
  page: number;
  change: string;
  /** The slide's paragraphs with words, in order (splice.ts paragraphsOf). */
  paragraphs: string[];
};

/** Each slide's new paragraphs (the whole list, in order), or why it wasn't changed. */
export type WordsResult = {
  done: Map<number, string[]>;
  declined: { page: number; why: string }[];
  usd: number;
  timings: StepTiming[];
  /** A slide was declined at the change's cost or time limit: a retry may make it. */
  limited?: boolean;
};

const REF = /\{([A-Za-z]\d+:n\d+)\}/g;

/** The reply read and checked: the new paragraphs, or what code rejected. */
function readReply(
  data: unknown,
  t: WordsTarget,
  facts: Facts
): { paragraphs: string[] } | { failures: string[] } {
  const list = (data as { paragraphs?: unknown } | null)?.paragraphs;
  if (!Array.isArray(list)) return { failures: ["no paragraphs came back"] };
  const out = [...t.paragraphs];
  const failures: string[] = [];
  const shown = t.paragraphs.flatMap((p) => figureSpans(p).map((s) => s.record.value));
  for (const x of list) {
    const n = Number((x as { n?: unknown })?.n);
    const text = (x as { text?: unknown })?.text;
    if (!Number.isInteger(n) || n < 1 || n > out.length) {
      failures.push(
        `There is no paragraph ${String((x as { n?: unknown })?.n)}: number them 1 to ${out.length}`
      );
      continue;
    }
    if (typeof text !== "string" || !text.trim()) {
      failures.push(`Paragraph ${n} came back with no words: every paragraph keeps words`);
      continue;
    }
    // A figure typed as text must be one the slide already shows (the analyst's own); the facts' come as refs.
    const notShown = (t: string) =>
      figureSpans(t.replace(REF, " ")).filter((s) => !shown.some((v) => v === s.record.value));
    // A figure typed that the slide doesn't show but a fact states becomes that fact's ref (repair.ts, the one pass the
    // build and a deck change use). This only turns a reply the rule below would refuse into the ref the model could
    // have written: the rule is unchanged and decides on the result, and a figure no fact states stays refused.
    let words = text;
    if (notShown(words).length) {
      const fixed = substituteTypedFigures({ words: [words] }, facts);
      const put = (fixed?.slide as { words?: string[] } | undefined)?.words?.[0];
      if (put && notShown(put).length < notShown(words).length) words = put;
    }
    // Every figure written as its ref is printed as the facts write it; a ref the facts don't hold is refused.
    const unknown: string[] = [];
    const printed = words.replace(REF, (m, ref: string) => {
      const f = facts.figures.get(ref);
      if (!f) unknown.push(m);
      return f ? f.written : m;
    });
    if (unknown.length) {
      failures.push(`Paragraph ${n} names refs the facts don't hold: ${unknown.join(", ")}`);
      continue;
    }
    const typed = notShown(words).map((s) => s.written);
    if (typed.length) {
      failures.push(
        `Paragraph ${n} types ${typed.map((w) => `"${w}"`).join(", ")}: write a figure from the facts as its ref, or leave it out`
      );
      continue;
    }
    out[n - 1] = printed.replace(/\s+/g, " ").trim();
  }
  return failures.length ? { failures } : { paragraphs: out };
}

/** The words of each slide changed as asked, all at once; each declined in plain words when it can't be. */
export async function editWords(
  facts: Facts,
  targets: readonly WordsTarget[],
  deps: MakerDeps
): Promise<WordsResult> {
  const tally = new Tally(deps);
  const done = new Map<number, string[]>();
  const no: { page: number; why: string }[] = [];
  let limited = false;
  if (targets.length) {
    tally.start("edit words");
    const got = await Promise.all(
      targets.map(
        async (t): Promise<{ page: number } & ({ why: string } | { paragraphs: string[] })> => {
          const items = factsDigest(
            facts,
            addDigestChars(),
            `${t.change} ${t.paragraphs.join(" ")}`
          );
          let asked: Msg[] = wordsMessages(facts, { ...t, items });
          let failures: string[] = ["no paragraphs came back"];
          for (let round = 0; round <= maxRounds() && failures.length; round++) {
            // At the change's cost or time limit (it stops softly), this slide is declined with why; the others go on.
            const r = await tally.ask(asked, fillTokens()).catch((e: unknown) => {
              if (e instanceof LimitStop && !deps.signal.aborted) return e;
              throw e;
            });
            if (r instanceof LimitStop) {
              limited = true;
              return { page: t.page, why: limitDeclined(r.why, t.page) };
            }
            const decline = (r.data as { decline?: unknown } | null)?.decline;
            if (typeof decline === "string" && decline.trim())
              return { page: t.page, why: declined(plainLine(decline, facts), t.page) };
            const read = readReply(r.data, t, facts);
            if ("paragraphs" in read) return { page: t.page, paragraphs: read.paragraphs };
            failures = read.failures;
            asked = wordsRepair(asked, r.text, failures);
          }
          return { page: t.page, why: declined(plainLine(failures[0]!, facts), t.page) };
        }
      )
    );
    for (const g of got)
      if ("why" in g) no.push({ page: g.page, why: g.why });
      else done.set(g.page, g.paragraphs);
    tally.end();
  }
  return {
    done,
    declined: no,
    usd: tally.usd,
    timings: tally.timings,
    ...(limited ? { limited } : {}),
  };
}
