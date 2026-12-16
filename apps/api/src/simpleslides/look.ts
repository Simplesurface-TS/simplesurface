/**
 * simpleslides step D: look at every page as drawn, fix only the failing ones, keep the better version of each.
 *
 *   draw     every written page as the viewer shows it (lib/slide-render.ts, the slide-render service). No renderer, or
 *            one that is down: the deck ships as written, and only the job's record says so.
 *   look     one call on the tier's eyes (model:slides_look) over every picture, with the brief, the plan, each slide's
 *            figures with the sentence each comes from, and code's measures (fit is information, never a verdict). A
 *            failed or malformed reply is asked again in batches of 4; a batch that still fails leaves its pages
 *            unreviewed, and when none came back the deck ships as written. What the reviewer looks for is Bench
 *            content (prompt:slides.LOOK_REVIEW); the reply's shape is code's (zod below).
 *   fix      each failing page at once, through the caller's fixer (simpleslides/make.ts fixPage on model:slides_fix):
 *            its issues, code's measures and, when the fixer's model reads images, its picture. A page fails when the
 *            reviewer has a high or medium point for the writer on it (a whole-deck point goes to one slide; an
 *            unanswered brief point to the slide that should answer it), or a figure still fails code's check.
 *   keep     each fixed page is drawn and looked at again (only the pages touched), then keepBetter decides per page.
 *   stop     after setting:slides.fix_rounds.<tier> rounds; when the same issues come back; when the next round's calls,
 *            at their worst case, would pass the job's cap; at the deadline. The caller then applies the one deletion
 *            (a sentence or chart cell holding a figure that still fails), never before.
 *
 * Nothing here reaches the analyst's card: the caller keeps the record in the job's outcome, for us.
 */
import { z } from "zod";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import { deckNow } from "./bench/catalogue.js";
import type { ContentPart, Msg } from "../moe-next/llm.js";
import type { ModelKey, Tier } from "../moe-next/models.js";
import { LimitStop, type Tally } from "../slide-maker/make.js";
import type { Facts } from "../slide-maker/facts.js";
import { isInfo, type Assembled, type Envelope } from "./assemble.js";
import { lookHints, maxBand, minCardInk } from "./hints.js";
import { lookEffort } from "./switch.js";

/* ── Bench ──────────────────────────────────────────────────────── */

/** Fix rounds after the first look, per tier (0: look only, nothing is fixed). */
const fixRoundsOf: Record<Tier, () => number> = {
  casual: defineNumber("setting:slides.fix_rounds.casual", 1),
  serious: defineNumber("setting:slides.fix_rounds.serious", 2),
};
export const fixRounds = (tier: Tier): number =>
  Math.max(0, Math.min(4, Math.round(fixRoundsOf[tier]())));
/** The reviewer's output allowance (its verdicts and issues for every page shown). */
const lookTokens = defineNumber("setting:slides.look_tokens", 8_000);
/**
 * The time the look and its fix rounds may take after the pages are written: the deadline the loop stops at. A review
 * of ten pictures takes about a minute, a round of fixes at the writer's effort about two, and its look again one.
 */
export const lookTimeMs = defineNumber("setting:slides.look_time_ms", 360_000);

const LOOK_REVIEW = `You are the deck's second pair of eyes: a senior engagement manager looking at the drawn slides the night before the board meets. The analyst's name is on this deck, and a board member who finds one wrong number, or one slide that does not prove its own title, stops trusting the rest. So you look the way that reader will.

Code has already guaranteed one thing: every figure on a page is a figure from the sources, written by code from its source. You check what code cannot see, using the picture of each slide, the source sentence behind each figure, and the brief:
- Does each slide prove what its title claims? A title its body does not bear out, or contradicts (a market called "leading" beside a chart where it ranks third), is the worst fault a slide can have.
- Do the figures read right as drawn? A unit written twice or missing, a chart label that does not match its bar, two different measures on one chart, a figure set beside one of a different scope, period or place as if they were one comparison (Europe 2030 beside the UK 2035).
- Does the deck agree with itself? The same quantity shown with different values on two slides (fixed by showing one value, or by labelling each with its own scope and period, never by a note), the same headline figure leading two or more slides, a claim on one slide that another undercuts. A slide whose words say the opposite of the deck's one sentence (THE DECK'S ONE SENTENCE, below) or of another slide ("a fragile recovery" on one, "sales have not recovered" on the next) is high: the fix rewrites that slide in the sentence's terms.
- Is the brief answered? Every point it names has a slide that answers it, with the figure the facts give for it if there is one{{deck_look}}. An ask repeated on slide after slide, or a slide that is not the recommendation ending on an instruction, is a medium point; so is an ask that does not say what is decided and by when, or a gate or next step with no owner.
- Does it look finished? Any text cut off at an edge or clipped (a unit that ends "skilled wor"); elements that overlap (a source line over the meta rows); large empty areas or bands; one clear point per slide.
- Does every sentence read right? A word or phrase said twice ("in January 2021 to 2021 to"); a number missing the noun it counts ("cut nearly 3,000 and reviewed plans", "2.31 million were sold"); internal ids, field names or notes left on the slide ("P7.p1", "A1:n4", "supplied briefing, P10", "Cross-slide comparability: do not infer…", "the source does not date this snapshot").
- Is any word stronger than its facts ("leading", "fastest", "triple", "binding")?

Code's layout measures come with each slide (how full its box is, empty bands, values too wide); they are information, not verdicts: the picture decides.

Your points are instructions to the writer, never words for the slide: a fix never asks to add a note, caveat or box about the data, the sources, the review or another slide; it changes the slide's own content (one value instead of two, a label that says the figure's scope and period, a sharper title).

Be specific and practical: name the slide, say what a reader would trip on, and give the change that fixes the cause ("relabel the hero 'Europe, 2030' and drop the UK 2035 chart, so the two are not read as one gap"). Never ask to delete a correct proof point just to make a slide shorter; ask to make it fit. Leave alone what works: a slide a careful board member would not trip on is "ok". Severity: high = wrong or misleading to a reader, a brief point unanswered, text clipped or cut off, elements overlapping, words doubled, an id or a note about the data or the review visible; medium = looks unfinished or confusing (a number missing its noun, a large empty area, a headline figure repeated); low = polish. Some faults are code's, not the writer's (a source line that reads as a sentence or boilerplate rather than a document's name): give those owner "code" so the slide is not rewritten for them.`;
/** What the reviewer looks for (Bench content). The reply's shape is code's (RETURN_SHAPE), so the parse always matches. */
export const lookReview = defineText("prompt:slides.LOOK_REVIEW", LOOK_REVIEW);

const RETURN_SHAPE = `Return JSON only: {"slides": [{"n": 2, "verdict": "ok" | "fix", "issues": [{"severity": "high" | "medium" | "low", "owner": "writer" | "code", "what": string, "fix": string, "remove"?: [refs]}]}], "deck": [{"slides": [numbers], "severity": "high" | "medium" | "low", "owner": "writer" | "code", "what": string, "fix": string, "remove"?: [refs]}], "brief": [{"point": string, "slides": [numbers], "answered": true | false}]}. Every slide you were shown appears once in "slides". "remove" lists the refs (as each slide's figures name them, e.g. "A1:n4") of figures your fix asks to take off the slide; leave it out otherwise. For a brief point not answered, "slides" names the slide that should answer it.`;

/** The look's framing lines, the measures it reads, and the fixer's lines. */
export const lookLines = defineTable("prompt:slides.LOOK_LINES", {
  brief: "THE BRIEF:\n{{brief}}",
  count:
    "THE DECK: {{n}} slides, the cover included (the cover is drawn by code and is not shown to you).",
  // 28 Nov (3.5.8/3.5.10): the cover's sentence, as drawn, so a slide that says its opposite is seen.
  sentence: "THE DECK'S ONE SENTENCE (on its cover): {{sentence}}",
  plan: "HOW THE DECK IS PLANNED (one row a slide):",
  plan_row: "{{n}}. job: {{job}} | claim: {{claim}} | exhibit: {{exhibit}}",
  deck: "THE WHOLE DECK, AS TEXT (each slide's title, its figures with the sentence each comes from, its source line and code's measures):",
  slide:
    "Slide {{n}}: {{title}}\n  figures: {{figures}}\n  source line: {{source}}\n  code's measures: {{measures}}",
  figure: '{{ref}} = {{written}} (from: "{{sentence}}")',
  no_figures: "none",
  shown:
    "IN THIS CALL you are shown slides {{pages}}, as pictures in this order; judge the deck-wide points from the text above.",
  picture: "Slide {{n}}:",
  fill_pct: "box {{pct}}% full",
  band: "an empty band {{px}}px high ({{pct}}% of the box)",
  hollow: "stretched cards only {{pct}}% filled",
  scale: "drawn at {{scale}} to fit",
  over: "too tall even at its smallest",
  wide: "{{n}} values wider than their box",
  hard: "figure check failing (code takes these sentences out if they are not fixed): {{list}}",
  notes: "code's notes: {{list}}",
  fix_lead:
    "A reviewer looked at the drawn slide and the deck, and code measured it. Fix the cause of each point below on this slide and return the whole JSON again. Keep what works and every correct proof point; if the slide is too full, make it fit rather than cut what proves the title. If the title claims more than the facts show, change the title. You may change the slide's form (its exhibit, its layout) when that is what fixes it. The points are for you, not the reader: never write them, or any note about the data, the sources, the review or another slide, on the slide; fix what they point at in the slide's own content.",
  fix_issue: "- [{{severity}}] {{what}} → {{fix}}",
  fix_remove: "  (the reviewer asks to take off: {{refs}})",
  fix_measures: "CODE'S MEASURES: {{measures}}",
  fix_picture: "THE SLIDE AS DRAWN NOW:",
  deck_issue: "{{what}} (deck-wide: slides {{slides}}; only this slide changes for it)",
  brief_what: 'The brief point "{{point}}" is not answered',
  brief_fix: "answer it on this slide with the figure the facts give",
  hard_fix: "write every figure as a token of this slide's own facts",
  check_fix: "code found this on the slide and checks it again: fix it in the slide's own content",
});

/* ── The reply ──────────────────────────────────────────────────── */

const text = (max: number) => z.string().transform((s) => s.trim().slice(0, max));
const IssueSchema = z.object({
  severity: z.enum(["high", "medium", "low"]),
  owner: z.enum(["writer", "code"]).optional(),
  what: text(400).refine((s) => s.length > 0),
  fix: text(400).default(""),
  remove: z.array(z.string()).optional(),
});
const pageNo = z.number().int();
/** The reviewer's reply, as code reads it; anything else is no review. */
const LookReplySchema = z.object({
  slides: z.array(
    z.object({
      n: pageNo,
      verdict: z.enum(["ok", "fix"]),
      issues: z.array(IssueSchema).default([]),
    })
  ),
  deck: z.array(IssueSchema.extend({ slides: z.array(pageNo) })).default([]),
  brief: z
    .array(
      z.object({ point: text(200), slides: z.array(pageNo).default([]), answered: z.boolean() })
    )
    .default([]),
});

export type LookIssue = z.infer<typeof IssueSchema>;

/* ── The pages ──────────────────────────────────────────────────── */

/**
 * A written page the loop may look at and fix: its row (i), its number in the deck (page), its current reply and how
 * it assembles (before the one deletion), its picture as drawn now, and the issues of its last look (null: not looked
 * at, or its look failed).
 */
export type LookPage = {
  i: number;
  page: number;
  env: Envelope;
  built: Assembled;
  png?: Buffer;
  issues: LookIssue[] | null;
};

/** The figure failures code's check still finds on a page (soft findings are information only). */
const hardOf = (b: Pick<Assembled, "failures">) => b.failures.filter((f) => !f.soft);
/**
 * What code proves wrong on a page that only the writer can fix (assemble.ts "check": two measures on a chart, a rate's
 * base shown as an amount, a chart whose figures do not all state their unit). 17 Nov r2: the reviewer flagged C7's
 * chart, the fixer was asked, and keepBetter turned the fix back; code's own findings now send the page and count in the
 * vote. A hint never does (G1): only the reviewer's points, which may take one up, send a page or decide the vote.
 */
const checksOf = (b: Pick<Assembled, "failures">) => b.failures.filter((f) => f.soft === "check");

/** The review issues that count: the writer's (never code's), high or medium. */
const countedIssues = (is: readonly LookIssue[] | null): LookIssue[] =>
  (is ?? []).filter(
    (x) => x.owner !== "code" && (x.severity === "high" || x.severity === "medium")
  );

/** What a page is sent back for: the review's counted issues, and its figure check if it still fails. */
function todoOf(p: Pick<LookPage, "built" | "issues">): LookIssue[] {
  const hard = hardOf(p.built);
  const checks = checksOf(p.built);
  return [
    ...countedIssues(p.issues),
    ...checks.map((f) => ({
      severity: "high" as const,
      owner: "writer" as const,
      what: f.text,
      fix: lookLines().check_fix,
    })),
    ...(hard.length
      ? [
          {
            severity: "high" as const,
            owner: "writer" as const,
            what: hard.map((f) => f.text).join(" | "),
            fix: lookLines().hard_fix,
          },
        ]
      : []),
  ];
}

/**
 * Code's measures of a page, for the reviewer and the fixer: information, never a verdict. Code's hints (what it noticed
 * in the words and the space and cannot prove, assemble.ts "hint") go to the reviewer only, who raises one as a point
 * when a reader would trip on it; the fixer hears of a hint only through the reviewer.
 */
function measuresOf(b: Pick<Assembled, "fit" | "failures">, reviewer = false): string {
  const l = lookLines();
  const f = b.fit;
  const pct = (x: number) => String(Math.round(x * 100));
  const bits = [fill(l.fill_pct, { pct: pct(f.fill) })];
  if (f.box > 0 && f.band > maxBand() * f.box)
    bits.push(fill(l.band, { px: String(Math.round(f.band)), pct: pct(f.band / f.box) }));
  if (f.hollow !== undefined && f.hollow < minCardInk())
    bits.push(fill(l.hollow, { pct: pct(f.hollow) }));
  if (f.scale < 1) bits.push(fill(l.scale, { scale: String(f.scale) }));
  if (f.over) bits.push(l.over);
  if (f.wide) bits.push(fill(l.wide, { n: String(f.wide) }));
  const hard = hardOf(b).map((x) => x.text);
  if (hard.length) bits.push(fill(l.hard, { list: hard.join(" | ") }));
  const soft = b.failures.filter((x) => x.soft && !isInfo(x)).map((x) => x.text);
  if (soft.length) bits.push(fill(l.notes, { list: soft.join(" | ") }));
  const hints = b.failures.filter((x) => x.soft === "hint").map((x) => x.text);
  if (reviewer && hints.length) bits.push(fill(lookHints().hints, { list: hints.join(" | ") }));
  return bits.join("; ");
}

/* ── Keeping the better version ─────────────────────────────────── */

type Version = {
  built: Pick<Assembled, "failures" | "refs">;
  /** Its look's issues; null when it was not looked at (its look failed or was not asked for). */
  issues: readonly LookIssue[] | null;
};

/** The refs a version shows whose figure passes code's check. */
const tracedRefs = (b: Version["built"]): string[] => {
  const bad = new Set(hardOf(b).flatMap((f) => f.refs ?? []));
  return b.refs.filter((r) => !bad.has(r));
};

/** Why keepBetter decided as it did, for the job's record. */
export type KeepWhy = "lost a figure" | "figure check" | "code's checks" | "review" | "tie";

/**
 * Which version of a page is kept: (3, first, as a veto) a candidate that lost a traced figure the reviewer or code's
 * checks did not ask to remove never wins; (1) fewer figure failures wins; (2) then fewer of code's "check" findings;
 * (3) then fewer high and medium review issues, when both were looked at. A tie keeps the current version.
 */
export function keepBetter(
  current: Version,
  candidate: Version,
  removable: ReadonlySet<string>
): "current" | "candidate" {
  return keepWhy(current, candidate, removable).keep;
}

export function keepWhy(
  current: Version,
  candidate: Version,
  removable: ReadonlySet<string>
): { keep: "current" | "candidate"; why: KeepWhy } {
  const shows = new Set(candidate.built.refs);
  if (tracedRefs(current.built).some((r) => !shows.has(r) && !removable.has(r)))
    return { keep: "current", why: "lost a figure" };
  const hard = hardOf(current.built).length - hardOf(candidate.built).length;
  if (hard !== 0) return { keep: hard > 0 ? "candidate" : "current", why: "figure check" };
  const checks = checksOf(current.built).length - checksOf(candidate.built).length;
  if (checks !== 0) return { keep: checks > 0 ? "candidate" : "current", why: "code's checks" };
  if (current.issues && candidate.issues) {
    const was = countedIssues(current.issues).length;
    const now = countedIssues(candidate.issues).length;
    if (now < was) return { keep: "candidate", why: "review" };
    if (now > was) return { keep: "current", why: "review" };
  }
  return { keep: "current", why: "tie" };
}

/** A round's failing pages and their issues, compared across rounds without the noise of spacing or order. */
export function signatureOf(pages: readonly Pick<LookPage, "page" | "built" | "issues">[]): string {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return pages
    .map((p) => ({ p: p.page, t: todoOf(p) }))
    .filter((x) => x.t.length)
    .map(
      (x) =>
        `${x.p}:${x.t
          .map((i) => `${i.severity} ${norm(i.what)}`)
          .sort()
          .join("|")}`
    )
    .sort()
    .join("\n");
}

/* ── The look ───────────────────────────────────────────────────── */

export type LookDeps = {
  tally: Tally;
  signal: AbortSignal;
  /** The tier's eyes (model:slides_look). */
  model: ModelKey;
  facts: Facts;
  /** The brief, as the pages' calls read it (headLines). */
  brief: string;
  /** The plan's rows, one a page, in order: the reviewer reads what each slide is for. */
  plan: readonly { job: string; claim: string; exhibit: string }[];
  /** The deck's one sentence as its cover draws it (words, figures written): every slide agrees with it. */
  sentence?: string | null;
  /** Slides in the deck, the cover included. */
  total: number;
  /** The written pages (never a title-only page: there is no reply to fix), in order. Updated in place. */
  pages: LookPage[];
  /** Each page drawn, in order of the HTML given; null when the renderer is unavailable. */
  render: (html: readonly string[]) => Promise<Buffer[] | null>;
  /** A page framed as the viewer shows it, with the given assembly. */
  frame: (p: LookPage, built: Assembled) => string;
  /** One fix call on the fixer: the user turn it reads. Null when its reply is no page. Throws LimitStop at a limit. */
  fix: (p: LookPage, ask: ContentPart[]) => Promise<{ env: Envelope; built: Assembled } | null>;
  /** That call's worst-case cost. */
  fixWorstUsd: (p: LookPage, ask: ContentPart[]) => number;
  /** Whether the fixer's model reads images (models.ts `vision`): only then does it get the page's picture. */
  fixSees: boolean;
  rounds: number;
  /** The job's spend and cap; absent: no cost check here (the tally's own limit still stops calls). */
  budget?: () => { spentUsd: number; limitUsd: number };
  /** No round starts that would end past this (ms since the epoch); the tally's deadline stops calls too. */
  deadline: number;
  /**
   * Hears each phase as it starts, for the running line: the look over every page ("look", n pages), a fix round ("fix",
   * n pages sent back), the look again at the fixed pages ("again", n pages). Words only; nothing here reaches the card.
   */
  doing?: (phase: "look" | "fix" | "again", n: number) => void;
};

/** What the loop did, for the job's record (never the card). */
export type LookRecord = {
  /** False when no look came back: the deck ships as written. */
  ran: boolean;
  skipped?: "renderer" | "review" | "cost" | "time";
  /** How each look was asked: "one call", or "batches of 4" after a failed or malformed reply. */
  how: string[];
  rounds: {
    round: number;
    failing: number[];
    asked: number[];
    kept: number[];
    /** Per page asked: whether its fix came back, and why keepBetter kept or turned it back. */
    why?: { page: number; got: boolean; keep?: "current" | "candidate"; why?: KeepWhy }[];
  }[];
  stop?: "clean" | "rounds" | "same issues" | "cost" | "time";
  /** Pages still failing when the loop stopped. */
  left: number[];
  /**
   * What the first look sent back, per page: the writer's high and medium points, and (marked "code:") the points it gave
   * code, which no fix round can act on, so the record shows them (17 Nov r2: "150 GW GW" and a clipped axis).
   */
  found: { page: number; issues: string[] }[];
  /** The renderer's own notes (busy, refused, unavailable). */
  notes: string[];
};

/** Pages a look batch holds when the whole-deck call fails. */
const LOOK_BATCH = 4;

type Shot = { p: LookPage; env: Envelope; built: Assembled; png: Buffer };

/** A page as the reviewer reads it in the whole-deck text. */
function slideText(d: LookDeps, p: LookPage, env: Envelope, built: Assembled): string {
  const l = lookLines();
  const figures = built.refs
    .map((ref) => {
      const f = d.facts.figures.get(ref);
      return f
        ? fill(l.figure, { ref, written: f.written, sentence: f.sentence.slice(0, 240) })
        : "";
    })
    .filter(Boolean);
  return fill(l.slide, {
    n: String(p.page),
    title: env.title,
    figures: figures.length ? figures.join("; ") : l.no_figures,
    source: built.source,
    measures: measuresOf(built, true),
  });
}

/** The reviewer's system message: what it looks for (Bench content), then the reply's shape (code's). */
export const lookSystem = (): string =>
  `${fill(lookReview(), { deck_look: deckNow()?.look_lines ?? "" })}\n\n${RETURN_SHAPE}`;

/** The look's messages for these pictures, with the whole deck as text (the shown pages as they are drawn). */
function lookMessages(d: LookDeps, shots: readonly Shot[]): Msg[] {
  const l = lookLines();
  const shown = new Map(shots.map((s) => [s.p.page, s]));
  const head = [
    fill(l.brief, { brief: d.brief }),
    fill(l.count, { n: String(d.total) }),
    d.sentence ? fill(l.sentence, { sentence: d.sentence }) : "",
    [
      l.plan,
      ...d.plan.map((r, k) =>
        fill(l.plan_row, { n: String(k + 2), job: r.job, claim: r.claim, exhibit: r.exhibit })
      ),
    ].join("\n"),
    [
      l.deck,
      ...d.pages.map((p) => {
        const s = shown.get(p.page);
        return slideText(d, p, s?.env ?? p.env, s?.built ?? p.built);
      }),
    ].join("\n"),
    fill(l.shown, { pages: shots.map((s) => s.p.page).join(", ") }),
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: lookSystem() },
    {
      role: "user",
      content: [
        { type: "text", text: head },
        ...shots.flatMap((s): ContentPart[] => [
          { type: "text", text: fill(l.picture, { n: String(s.p.page) }) },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${s.png.toString("base64")}` },
          },
        ]),
      ],
    },
  ];
}

/**
 * One look over these pictures: each shown page's issues (its own, a whole-deck point sent to the last slide it names,
 * an unanswered brief point to the first). Null when no reply came back usable. A cost or time limit throws LimitStop;
 * a Stop throws.
 */
async function look(
  d: LookDeps,
  shots: readonly Shot[],
  how: string[]
): Promise<Map<number, LookIssue[]> | null> {
  const ask = async (part: readonly Shot[]) => {
    try {
      const r = await d.tally.ask(lookMessages(d, part), lookTokens(), {
        model: d.model,
        ...lookEffort(),
      });
      const parsed = LookReplySchema.safeParse(r.data);
      return parsed.success ? { part, reply: parsed.data } : null;
    } catch (e) {
      if (d.signal.aborted || e instanceof LimitStop) throw e;
      return null;
    }
  };
  let got = [await ask(shots)];
  how.push("one call");
  if (!got[0] && shots.length > 1) {
    how[how.length - 1] = `batches of ${LOOK_BATCH}`;
    const parts: Shot[][] = [];
    for (let k = 0; k < shots.length; k += LOOK_BATCH) parts.push(shots.slice(k, k + LOOK_BATCH));
    got = await Promise.all(parts.map(ask));
  }
  const ok = got.filter((g): g is NonNullable<typeof g> => g !== null);
  if (!ok.length) return null;
  const l = lookLines();
  const out = new Map<number, LookIssue[]>();
  for (const { part, reply } of ok) {
    const here = new Set(part.map((s) => s.p.page));
    for (const s of reply.slides) if (here.has(s.n) && !out.has(s.n)) out.set(s.n, s.issues);
    const seen = (n: number) => here.has(n) && out.has(n);
    for (const x of reply.deck) {
      const ns = [...new Set(x.slides.filter(seen))];
      if (!ns.length) continue;
      const { slides: _s, ...issue } = x;
      void _s;
      out.get(Math.max(...ns))!.push({
        ...issue,
        what: fill(l.deck_issue, { what: x.what, slides: ns.join(", ") }),
      });
    }
    for (const b of reply.brief) {
      const host = b.answered ? undefined : b.slides.find(seen);
      if (host === undefined) continue;
      out.get(host)!.push({
        severity: "high",
        owner: "writer",
        what: fill(l.brief_what, { point: b.point }),
        fix: l.brief_fix,
      });
    }
  }
  return out;
}

/** The fixer's user turn: the lead, the issues, code's measures, and the picture when its model reads images. */
function fixAsk(p: LookPage, issues: readonly LookIssue[], sees: boolean): ContentPart[] {
  const l = lookLines();
  const lines = issues.flatMap((x) => [
    fill(l.fix_issue, { severity: x.severity, what: x.what, fix: x.fix }),
    ...(x.remove?.length ? [fill(l.fix_remove, { refs: x.remove.join(", ") })] : []),
  ]);
  const words = [
    l.fix_lead,
    ...lines,
    "",
    fill(l.fix_measures, { measures: measuresOf(p.built) }),
  ].join("\n");
  return [
    { type: "text", text: words },
    ...(sees && p.png
      ? ([
          { type: "text", text: l.fix_picture },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${p.png.toString("base64")}` },
          },
        ] as ContentPart[])
      : []),
  ];
}

/** How bad a page is, for spending the room left on the worst pages first. */
const rank = (p: LookPage) => {
  const t = todoOf(p);
  return (
    hardOf(p.built).length * 100 +
    t.filter((x) => x.severity === "high").length * 10 +
    t.filter((x) => x.severity === "medium").length
  );
};

/**
 * The loop: draw, look, then up to `rounds` rounds of fixing the failing pages, each fixed page drawn and looked at
 * again and kept only when better (keepBetter). Pages are updated in place; the caller applies the one deletion after.
 * Never fails the deck: a renderer or a look that does not answer ends the loop with the pages as they are. A Stop
 * throws.
 */
export async function lookAndFix(d: LookDeps): Promise<LookRecord> {
  const rec: LookRecord = { ran: false, how: [], rounds: [], left: [], found: [], notes: [] };
  const { tally, pages } = d;
  const now = () => tally.now();
  if (!pages.length) return rec;
  const room = () => {
    const b = d.budget?.();
    return b ? b.limitUsd - b.spentUsd : Infinity;
  };
  const lookWorst = (shots: readonly Shot[]) =>
    tally.worstUsd(lookMessages(d, shots), lookTokens(), { model: d.model, ...lookEffort() });
  /** The pages drawn, as shots, in order; null when the renderer did not answer. */
  const draw = async (
    ps: readonly { p: LookPage; env: Envelope; built: Assembled }[]
  ): Promise<Shot[] | null> => {
    const pngs = await d.render(ps.map((x) => d.frame(x.p, x.built)));
    if (!pngs || pngs.length !== ps.length) return null;
    return ps.map((x, k) => ({ ...x, png: pngs[k]! }));
  };

  if (now() >= d.deadline) return { ...rec, skipped: "time" };
  tally.start("draw the pages");
  const first = await draw(pages.map((p) => ({ p, env: p.env, built: p.built })));
  tally.end(first ? undefined : "no renderer");
  if (!first) return { ...rec, skipped: "renderer" };
  for (const s of first) s.p.png = s.png;
  if (lookWorst(first) > room()) return { ...rec, skipped: "cost" };
  d.doing?.("look", first.length);
  tally.start("look");
  let seen: Map<number, LookIssue[]> | null;
  try {
    seen = await look(d, first, rec.how);
  } catch (e) {
    tally.end();
    if (d.signal.aborted || !(e instanceof LimitStop)) throw e;
    return { ...rec, skipped: e.why };
  }
  tally.end(seen ? undefined : "no usable reply");
  if (!seen) return { ...rec, skipped: "review" };
  rec.ran = true;
  for (const p of pages) p.issues = seen.get(p.page) ?? null;
  rec.found = pages
    .map((p) => ({
      page: p.page,
      issues: [
        ...countedIssues(p.issues).map((x) => `[${x.severity}] ${x.what}`.slice(0, 300)),
        ...(p.issues ?? [])
          .filter((x) => x.owner === "code")
          .map((x) => `code: [${x.severity}] ${x.what}`.slice(0, 300)),
        ...checksOf(p.built).map((f) => `check: ${f.text}`.slice(0, 300)),
      ],
    }))
    .filter((x) => x.issues.length);

  let before = "";
  let lastMs = 0;
  for (let round = 1; ; round++) {
    const failing = pages.filter((p) => todoOf(p).length);
    if (!failing.length) {
      rec.stop = "clean";
      break;
    }
    if (round > d.rounds) {
      rec.stop = "rounds";
      break;
    }
    const sig = signatureOf(failing);
    if (sig === before) {
      rec.stop = "same issues";
      break;
    }
    before = sig;
    // A round that would end past the deadline (taken to last what the last one did) is not started.
    if (now() + lastMs >= d.deadline) {
      rec.stop = "time";
      break;
    }
    // The room left buys the worst pages first: each fix at its worst case, and the look again at the pages chosen.
    const asks = new Map(failing.map((p) => [p.page, fixAsk(p, todoOf(p), d.fixSees)]));
    const chosen: LookPage[] = [];
    let reserved = 0;
    const left = room();
    for (const p of [...failing].sort((a, z) => rank(z) - rank(a))) {
      const cost = d.fixWorstUsd(p, asks.get(p.page)!);
      const again = lookWorst(
        [...chosen, p].map((q) => ({
          p: q,
          env: q.env,
          built: q.built,
          png: q.png ?? Buffer.alloc(0),
        }))
      );
      if (reserved + cost + again <= left) {
        chosen.push(p);
        reserved += cost;
      }
    }
    if (!chosen.length) {
      rec.stop = "cost";
      break;
    }
    const t0 = now();
    let limited: "cost" | "time" | null = null;
    d.doing?.("fix", chosen.length);
    tally.start(`fix round ${round}`);
    const made = await Promise.all(
      chosen.map(async (p) => {
        try {
          return await d.fix(p, asks.get(p.page)!);
        } catch (e) {
          // One fix that fails keeps its page as it is; a limit ends the loop after this round; a Stop stops.
          if (d.signal.aborted) throw e;
          if (e instanceof LimitStop) limited = e.why;
          return null;
        }
      })
    );
    tally.end();
    const tried = chosen
      .map((p, k) => ({ p, c: made[k] }))
      .filter((x): x is { p: LookPage; c: { env: Envelope; built: Assembled } } => !!x.c);
    // The fixed pages drawn and looked at again (only those): without the look, keepBetter decides on figures alone.
    let shots: Shot[] | null = null;
    let again: Map<number, LookIssue[]> | null = null;
    if (tried.length && !limited) {
      shots = await draw(tried.map((x) => ({ p: x.p, env: x.c.env, built: x.c.built })));
      if (shots) {
        d.doing?.("again", shots.length);
        tally.start(`look round ${round}`);
        try {
          again = await look(d, shots, rec.how);
        } catch (e) {
          if (d.signal.aborted || !(e instanceof LimitStop)) throw e;
          limited = e.why;
        }
        tally.end();
      }
    }
    const kept: number[] = [];
    const why: NonNullable<LookRecord["rounds"][number]["why"]> = chosen
      .filter((p) => !tried.some((x) => x.p === p))
      .map((p) => ({ page: p.page, got: false }));
    for (const [k, x] of tried.entries()) {
      // A figure code's check names (a rate's base shown as an amount) may go: the fix that drops it is the right one. It
      // is never a "take off" line for the fixer (fixAsk prints only the reviewer's).
      const removable = new Set([
        ...todoOf(x.p).flatMap((i) => i.remove ?? []),
        ...checksOf(x.p.built).flatMap((f) => f.refs ?? []),
      ]);
      const issues = again?.get(x.p.page) ?? null;
      const verdict = keepWhy(
        { built: x.p.built, issues: x.p.issues },
        { built: x.c.built, issues },
        removable
      );
      why.push({ page: x.p.page, got: true, keep: verdict.keep, why: verdict.why });
      if (verdict.keep !== "candidate") continue;
      x.p.env = x.c.env;
      x.p.built = x.c.built;
      x.p.issues = issues;
      x.p.png = shots?.[k]?.png;
      kept.push(x.p.page);
    }
    rec.rounds.push({
      round,
      failing: failing.map((p) => p.page),
      asked: chosen.map((p) => p.page),
      kept,
      why: why.sort((a, z) => a.page - z.page),
    });
    lastMs = now() - t0;
    if (limited) {
      rec.stop = limited;
      break;
    }
  }
  rec.left = pages.filter((p) => todoOf(p).length).map((p) => p.page);
  return rec;
}
