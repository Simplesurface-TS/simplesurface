// Report review: Moe checks a long deck the way an analyst refreshes one — slide by slide for outdated or wrong facts,
// plus one pass over the whole deck for slides that contradict each other. Findings become comments on the slides.
import { chatJSON, JSONReplyError, type CallResult } from "./llm.js";
import { calcLine, getSource, type EvidenceStore } from "./evidence.js";
import { slideBlock, type DeckSlide } from "./deck.js";
import type { AgentConfig } from "./agent.js";
import type { Claim } from "./cite.js";
import { MOE } from "./agent.js";
import { characterBrief } from "./chat-kit.js";

export const REVIEWER: AgentConfig = {
  id: "moe-review",
  name: "Moe (report review)",
  model: MOE.model,
  tools: ["search", "read", "calculate"],
  // Read per use, so the request's content scope decides who Moe is.
  get brief() {
    return `${characterBrief("makers")}

You are reviewing one slide of a client report for an analyst who is refreshing it. The slide's content is
given to you with passage ids like [F1.2]. A figure is outdated when a figure for a later period, or a revision of the
same figure, has since been published; a statement is incorrect when a reliable source contradicts it.

What to check: the factual statements a public source could confirm — market sizes, capacities, trade shares, company
facts (founding year, employees, revenue, plants), events and their dates, regulations. Most important facts first. Your
budget is small, so cover several facts per search where you can.
What not to research: forecasts, ratings (High/Medium/Low), recommendations, and figures the slide attributes to the
firm's own analysis or expert interviews. Name them together in one "Could not verify" finding as the analyst's own
judgement or data.
Also flag unfinished placeholders ("xx", "[input]", "[write …]") and content that does not belong to the slide's subject.

Write the answer as:
- First line: one sentence on the slide's overall state.
- Then one finding per bullet line ("- "), most important first, starting with a bold label — **Outdated**,
  **Incorrect**, **Unfinished** or **Could not verify** — then what the slide says (quoted, with its [F1.x] id), what
  current sources say (with their ids), and for Outdated or Incorrect: "Suggested update:" and the exact replacement
  wording for the slide, with its citations.
- Do not list facts that check out one by one; end with a single line starting "Checked and current:" that names them,
  with citations.
Keep each finding under 90 words; at most 8 findings.`;
  },
};

export type SlideFinding = { label: string; text: string; warning?: string };

const ID = /[SFC]\d+(?:\.\d+)?/;
const MARK = new RegExp(`\\[(${ID.source}(?:\\s*,\\s*${ID.source})*)\\]`, "g");

/** Plain text for a slide comment: bold removed, slide ids dropped, web sources numbered and listed at the end. */
export function toCommentText(md: string, ev: EvidenceStore): string {
  const refs: string[] = [];
  let text = md.replace(MARK, (_m, ids: string) => {
    const out: string[] = [];
    for (const id of ids.split(/\s*,\s*/)) {
      if (id.startsWith("F")) continue; // the slide itself
      const src = getSource(ev, id.split(".")[0]);
      if (!src) continue;
      if (src.kind === "calc") {
        out.push(`calc: ${calcLine(src)}`);
        continue;
      }
      const line =
        `${src.title}${src.site ? ` (${src.site}${src.published ? `, ${src.published}` : ""})` : ""} ${src.url || ""}`.trim();
      let k = refs.indexOf(line);
      if (k < 0) {
        refs.push(line);
        k = refs.length - 1;
      }
      out.push(String(k + 1));
    }
    return out.length ? ` [${[...new Set(out)].join(", ")}]` : "";
  });
  text = text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return refs.length
    ? `${text}\n\nSources:\n${refs.map((r, i) => `[${i + 1}] ${r}`).join("\n")}`
    : text;
}

/** Splits a review answer into its findings (one comment each). */
export function findingsFrom(
  answer: string,
  claims: Claim[],
  ev: EvidenceStore
): { verdict: string; findings: SlideFinding[] } {
  const lines = answer.replace(/\r/g, "").split("\n");
  const items: string[] = [];
  const intro: string[] = [];
  // A finding starts at a bullet, or at a paragraph that opens with a bold label (models do not always use bullets).
  const LABELLED = /^\s*\*\*(Outdated|Incorrect|Unfinished|Could not verify)\b/i;
  for (const line of lines) {
    if (/^\s*([-*•]|\d+\.)\s+/.test(line)) items.push(line.replace(/^\s*([-*•]|\d+\.)\s+/, ""));
    else if (LABELLED.test(line)) items.push(line.trim());
    else if (/^\s*checked and current:/i.test(line.replace(/\*/g, ""))) items.push(line.trim());
    else if (line.trim() && items.length) items[items.length - 1] += `\n${line.trim()}`;
    else if (line.trim()) intro.push(line.trim());
  }
  const findings = items.map((raw) => {
    const plain = raw.replace(/\*/g, "");
    const label = /^checked and current/i.test(plain)
      ? "Checked"
      : /^(Outdated|Incorrect|Unfinished|Could not verify)\b/i.exec(plain)?.[1] || "Note";
    // Claims in this finding whose citations did not hold up get a visible warning on the comment.
    const weak = claims.filter(
      (c) =>
        c.cites.length &&
        raw.includes(c.raw.replace(/^[-*]\s+|^\d+\.\s+/, "").slice(0, 60)) &&
        c.verdict &&
        c.verdict !== "supported"
    );
    // A claim the sources do not support is a warning; a partly supported one is a note, so small gaps do not read as alarms.
    const failed = weak.filter((c) => c.verdict === "unsupported" || c.verdict === "unchecked");
    const reasons = (cs: Claim[]) =>
      cs
        .map((c) => (c.verdict === "unchecked" ? "could not be checked" : c.reason || c.verdict))
        .join("; ");
    const warning = failed.length
      ? `⚠ Citation check failed: ${reasons(failed)}. Verify before updating.`
      : weak.length
        ? `Citation note: ${reasons(weak)}.`
        : undefined;
    return { label, text: toCommentText(raw, ev), warning };
  });
  return { verdict: toCommentText(intro.join(" "), ev), findings };
}

// ---------------------------------------------------------------- whole-deck consistency pass

export type ConsistencyIssue = {
  slides: number[];
  kind: string;
  note: string;
  quotes: { slide: number; text: string }[];
};

const norm = (s: string) =>
  s.toLowerCase().replace(/[‐-―]/g, "-").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

type RawIssue = { kind?: unknown; note?: unknown; slides?: unknown; quotes?: unknown };

/** Whole-deck check. One pass finds a different subset each time (4, 7, 9 and 10 issues in four runs on the 70-slide
 *  test deck), so two independent passes run side by side and their verified issues are combined; one failed pass does
 *  not lose the other. Quotes are verified against the slides by code, so an issue a model misremembers is dropped. */
export async function crossCheck(
  slides: DeckSlide[],
  model: AgentConfig["model"],
  onCall: (c: CallResult) => void
): Promise<ConsistencyIssue[]> {
  const passes = await Promise.allSettled([
    onePass(slides, model, onCall),
    onePass(slides, model, onCall),
  ]);
  const ok = passes.filter(
    (p): p is PromiseFulfilledResult<ConsistencyIssue[]> => p.status === "fulfilled"
  );
  if (!ok.length) throw (passes[0] as PromiseRejectedResult).reason;
  const seen = new Set<string>();
  const out: ConsistencyIssue[] = [];
  for (const issue of ok.flatMap((p) => p.value)) {
    const key = `${issue.kind}|${[...issue.slides].sort((a, b) => a - b).join(",")}|${norm(issue.quotes[0]?.text || "").slice(0, 40)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(issue);
    }
  }
  return out;
}

async function onePass(
  slides: DeckSlide[],
  model: AgentConfig["model"],
  onCall: (c: CallResult) => void
): Promise<ConsistencyIssue[]> {
  const deck = slides.map((s) => slideBlock(s).slice(0, 3000)).join("\n\n");
  // Medium effort finds more than low (9–10 issues vs 4 on the test deck). With a 16k allowance its thinking once used
  // all of it and the reply came back empty; at 24k there is room for both.
  const { data, calls } = await chatJSON<{ issues: RawIssue[] }>({
    model,
    effort: "medium",
    maxTokens: 24000,
    messages: [
      {
        role: "system",
        content: `You check a long report for problems between its slides. Find:
- "contradiction": two slides state different values for the same fact (same metric, place and period), or different facts about the same company;
- "duplicate": text that was copied between slides where it cannot be right for both (e.g. the same SWOT for different companies, the same founding year and staff count for different companies);
- "wrong_subject": content that belongs to another topic or company than the slide is about (leftovers from another report);
- "unfinished": placeholders such as "xx", "0.yy", "[input]", "[write ...]".
A contradiction means both statements concern the same metric, place and period and cannot both be true. Do not report
differences explained by different periods, horizons (short vs medium term), regions, groupings (top 10 vs 12 suppliers)
or definitions. Quote the exact words from each slide involved (short, copied exactly).
Return JSON: {"issues":[{"kind":"...","slides":[n,...],"quotes":[{"slide":n,"text":"exact words"}],"note":"<under 40 words>"}]}`,
      },
      { role: "user", content: deck },
    ],
  }).catch((e) => {
    if (e instanceof JSONReplyError) e.calls.forEach(onCall);
    throw e;
  });
  calls.forEach(onCall);
  const bySlide = new Map(slides.map((s) => [s.n, norm(slideBlock(s))]));
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return list(data.issues)
    .map((raw): ConsistencyIssue => {
      const x = (raw || {}) as RawIssue;
      return {
        kind: String(x.kind || "note"),
        note: String(x.note || ""),
        slides: list(x.slides)
          .map(Number)
          .filter((n) => bySlide.has(n)),
        quotes: list(x.quotes).map((q) => {
          const o = (q || {}) as { slide?: unknown; text?: unknown };
          return { slide: Number(o.slide), text: String(o.text || "") };
        }),
      };
    })
    .filter(
      (x: ConsistencyIssue) =>
        x.slides.length &&
        x.quotes.length &&
        x.quotes.every((q) => q.text.length >= 2 && bySlide.get(q.slide)?.includes(norm(q.text)))
    );
}

export function issueComment(x: ConsistencyIssue): string {
  const label =
    {
      contradiction: "Contradiction",
      duplicate: "Copied between slides",
      wrong_subject: "Wrong subject",
      unfinished: "Unfinished",
    }[x.kind] || "Consistency";
  const others = x.slides.length > 1 ? ` (slides ${x.slides.join(", ")})` : "";
  return `${label}${others}: ${x.note}\n${x.quotes.map((q) => `Slide ${q.slide}: "${q.text}"`).join("\n")}`;
}
