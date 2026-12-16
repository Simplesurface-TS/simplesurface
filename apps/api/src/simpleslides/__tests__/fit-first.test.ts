/**
 * fit-first (latency pass, 9 Dec; fixed after review-1424): the writer's word budget for the box its page is drawn in
 * (budget.ts, through the `{{words}}` field), for a new deck only: a deck change's prompts are as before. Step D is
 * staging's: the look is one call over every picture, and code's fit is information to the reviewer, never a reason on
 * its own to send a page. The loop is replayed on the 4 bake-off decks' real look records. No paid call, no browser.
 */
import { describe, expect, it } from "vitest";
import type { SimplePlan, SlideLookRecord } from "@simplesurface/shared";
import type { CallResult, ContentPart, Msg } from "../../moe-next/llm.js";
import { readFacts } from "../../slide-maker/facts.js";
import { Tally } from "../../slide-maker/make.js";
import { paletteOf } from "../../slide-maker/theme.js";
import type { Assembled, Envelope, Failure } from "../assemble.js";
import { withLook } from "../bench/looks.js";
import { budgetBox, wordBudget } from "../budget.js";
import { BODY_H, BODY_W, formOf, writerBoxOf } from "../frame.js";
import {
  keepWhy,
  lookAndFix,
  type LookDeps,
  type LookIssue,
  type LookPage,
  type LookRecord,
} from "../look.js";
import { fixPage, pageMessages, writePage, type DeckContext, type Row } from "../make.js";
import { FORMS_LOOK_ID, formsLook, rowOf } from "./fixtures/forms-look.js";
import records from "./fixtures/latency-pass/look-records.json" with { type: "json" };

const inForms = <T>(fn: () => T, rec: SlideLookRecord = formsLook()): T =>
  withLook(rec, fn, FORMS_LOOK_ID);

describe("the writer's word budget for its box", () => {
  it("the house frame's box keeps an example's budget exactly", () => {
    expect(wordBudget({ min: 120, max: 220 }, null)).toBe("120-220");
    expect(wordBudget({ min: 63, max: 117 }, null)).toBe("63-117");
    expect(wordBudget(null, null)).toBe("120-220");
    expect(wordBudget(undefined, { w: BODY_W, h: BODY_H })).toBe("120-220");
  });

  it("a smaller box scales the budget by its area, to 5 words, never below 10 and never up", () => {
    expect(wordBudget({ min: 120, max: 220 }, { w: BODY_W / 2, h: BODY_H })).toBe("60-110");
    expect(wordBudget({ min: 20, max: 40 }, { w: BODY_W / 4, h: BODY_H / 2 })).toBe("10-15");
    expect(wordBudget({ min: 120, max: 220 }, { w: BODY_W * 2, h: BODY_H })).toBe("120-220");
    expect(wordBudget({ min: 120, max: 220 }, { w: Number.NaN, h: BODY_H })).toBe("120-220");
    expect(wordBudget({ min: 120, max: 220 }, { w: 0, h: BODY_H })).toBe("120-220");
    // Neither end above the example's own: the floor of 10 and the rounding never raise one.
    expect(wordBudget({ min: 8, max: 12 }, { w: BODY_W / 2, h: BODY_H })).toBe("8-12");
    expect(wordBudget({ min: 100, max: 119 }, { w: BODY_W * 0.99, h: BODY_H })).toBe("100-119");
  });

  it("the box is the Style's form's writer box; none in the house frame or for the Style's own example", () => {
    expect(budgetBox("statement", "example-statement")).toBeNull();
    inForms(() => {
      const rail = writerBoxOf(formOf("statement")!);
      expect(rail.w * rail.h).toBeLessThan(BODY_W * BODY_H);
      expect(budgetBox("statement", "example-statement")).toEqual(rail);
      expect(budgetBox("chart")).toEqual(writerBoxOf(formOf("chart")!));
    });
    const own: SlideLookRecord = {
      ...formsLook(),
      forms: { ...formsLook().forms, statement: { frame: "rail", example: "example-statement" } },
    };
    inForms(() => {
      expect(budgetBox("statement", "example-statement")).toBeNull();
      expect(budgetBox("statement", "example-bluf")).not.toBeNull();
    }, own);
  });

  const facts = readFacts({ title: "T", sources: [{ id: "A1", title: "S", text: "x" }] } as never);
  const rows: Row[] = [{ title: "One", settled: "One", sources: ["A1"] }];
  const plan: SimplePlan = { v: 1, rows: [rowOf("statement")] };
  /** The page's call as a new deck (boxBudget) or as a deck change (the default) asks it. */
  const call = (boxBudget?: boolean, fresh = true) =>
    String(
      pageMessages(facts, null, rows, 0, plan, [null], null, null, fresh, boxBudget)[1]!.content
    );
  const budgetIn = (user: string) => /Its word budget: (\d+-\d+) words/.exec(user)?.[1];

  it("a new deck's page reads the budget for its box in the {{words}} field", () => {
    const house = budgetIn(call(true))!;
    const [min, max] = house.split("-").map(Number);
    expect(inForms(() => budgetIn(call(true)))).toBe(
      inForms(() => wordBudget({ min: min!, max: max! }, writerBoxOf(formOf("statement")!)))
    );
    expect(Number(inForms(() => budgetIn(call(true)))!.split("-")[1])).toBeLessThan(max!);
  });

  it("B4: without the flag (a deck change) the {{words}} value is the example's own range, as staging writes it", () => {
    // staging: `ex.words ? \`${min}-${max}\` : "120-220"`, whatever the Style. With the flag, only a formed Style's
    // value changes; the house frame's call is the same string with and without it.
    for (const fresh of [true, false]) {
      const house = call(undefined, fresh);
      expect(inForms(() => budgetIn(call(undefined, fresh)))).toBe(budgetIn(house));
      expect(inForms(() => budgetIn(call(true, fresh)))).not.toBe(budgetIn(house));
      expect(call(true, fresh)).toBe(house);
    }
  });

  /** A deck context as makeDeck (newDeck) or change.ts (none) builds it, with a writer that answers one page. */
  const ctxOf = (newDeck: boolean) => {
    const asked: Msg[][] = [];
    const page = { label: "L", title: "One", html: "<p>x</p>" };
    const chatJSON = async (o: { messages: Msg[] }) => {
      asked.push(o.messages);
      return {
        data: page,
        calls: [{ message: { role: "assistant", content: "{}" }, usd: 0.01 } as CallResult],
      };
    };
    const ctx: DeckContext = {
      tally: new Tally({
        model: { chatJSON: chatJSON as never },
        signal: new AbortController().signal,
      }),
      facts,
      reader: null,
      rows,
      plan,
      palette: paletteOf("classic"),
      signal: new AbortController().signal,
      write: { model: "gpt-6.1-sol", effort: "high" },
      fix: { model: "gpt-6.1-sol", effort: "high" },
      ...(newDeck ? { newDeck: true as const } : {}),
    };
    return { ctx, asked, page };
  };

  it("B4: the writer and the fixer read the box budget only in a new deck's context", async () => {
    const scaled = inForms(() => budgetIn(call(true)));
    const own = budgetIn(call());
    expect(scaled).not.toBe(own);
    for (const newDeck of [true, false]) {
      const w = ctxOf(newDeck);
      await inForms(() => writePage(w.ctx, 0, [null]));
      await inForms(() => fixPage(w.ctx, 0, w.page as Envelope, ["cramped"], [null]));
      expect(w.asked).toHaveLength(2);
      for (const m of w.asked) expect(budgetIn(String(m[1]!.content))).toBe(newDeck ? scaled : own);
    }
  });
});

/* ── Step D with fakes ──────────────────────────────────────────── */

const FACTS = readFacts({
  title: "T",
  sources: [{ id: "A1", title: "Census", text: "Points numbered 53,700 in 2023." }],
  citations: [],
} as never);

function built(failures: Failure[] = []): Assembled {
  return {
    titleHtml: "T",
    label: "L",
    body: "<p>b</p>",
    refs: [],
    charts: [],
    source: "Source: Census",
    sourceNames: [],
    sourceKeys: [],
    sourceList: [],
    failures,
    fit: { height: 300, box: 400, fill: 0.75, band: 0, scale: 1 },
    ground: { asked: null, got: "light" },
  };
}
const env = (title: string): Envelope => ({ label: "L", title, html: "<p>b</p>" }) as Envelope;
const TOO_TALL: Failure = {
  text: "The body is about 560 px tall and its box is 468 px",
  soft: "fit",
};
const high = (what: string): LookIssue => ({ severity: "high", owner: "writer", what, fix: "f" });

const shownIn = (msgs: Msg[]) => {
  const head = ((msgs[1]!.content as ContentPart[])[0] as { text: string }).text;
  return (/shown slides ([\d, ]+),/.exec(head)?.[1] ?? "").split(", ").map(Number);
};
const picturesIn = (msgs: Msg[]) =>
  (msgs[1]!.content as ContentPart[]).filter((p) => p.type === "image_url").length;

function harness(o: {
  pages: number;
  /** The reviewer's reply to the call showing `shown`, the `call`-th look call (0: the first look). */
  reply: (shown: number[], call: number) => unknown;
  fix?: (p: LookPage, round: number) => { env: Envelope; built: Assembled } | null;
  render?: (call: number) => boolean;
  rounds?: number;
  budget?: LookDeps["budget"];
}) {
  const looks: Msg[][] = [];
  const fixes: { page: number; ask: string }[] = [];
  let calls = 0;
  let renders = 0;
  let round = 0;
  const chatJSON = async (x: { messages: Msg[] }) => {
    looks.push(x.messages);
    const data = o.reply(shownIn(x.messages), calls++);
    if (data instanceof Error) throw data;
    return {
      data,
      calls: [
        {
          message: { role: "assistant", content: JSON.stringify(data) },
          finish: "stop",
          usd: 0.01,
        } as CallResult,
      ],
    };
  };
  const tally = new Tally({
    model: { chatJSON: chatJSON as never },
    signal: new AbortController().signal,
    onSpend: () => undefined,
  } as never);
  const pages: LookPage[] = Array.from({ length: o.pages }, (_, i) => ({
    i,
    page: i + 2,
    env: env(`Slide ${i + 2}`),
    built: built(),
    issues: null,
  }));
  const d: LookDeps = {
    tally,
    signal: new AbortController().signal,
    model: "claude-sonnet-5.5",
    facts: FACTS,
    brief: "THE BRIEF",
    plan: pages.map((p) => ({ job: `job ${p.page}`, claim: "c", exhibit: "e" })),
    total: pages.length + 1,
    pages,
    render: async (html) =>
      o.render && !o.render(renders++) ? null : html.map((_, k) => Buffer.from(`png${k}`)),
    frame: (p) => `<p>${p.env.title}</p>`,
    fix: async (p, ask) => {
      fixes.push({ page: p.page, ask: JSON.stringify(ask) });
      return o.fix ? o.fix(p, round) : null;
    },
    fixWorstUsd: () => 0.01,
    fixSees: false,
    rounds: o.rounds ?? 1,
    deadline: Infinity,
    doing: (phase) => void (phase === "fix" && round++),
    ...(o.budget ? { budget: o.budget } : {}),
  };
  return { d, pages, looks, fixes };
}

const okAll = (shown: number[]) => ({
  slides: shown.map((n) => ({ n, verdict: "ok", issues: [] })),
  deck: [],
  brief: [],
});

describe("B1: the look is one call over every picture, so deck-wide points are judged as before", () => {
  it("one call shows every slide's picture: a contradiction between two slides' bodies is in front of the reviewer", async () => {
    const h = harness({ pages: 5, reply: okAll });
    const rec = await lookAndFix(h.d);
    expect(rec).toMatchObject({ ran: true, how: ["one call"], stop: "clean" });
    expect(h.looks).toHaveLength(1);
    expect(shownIn(h.looks[0]!)).toEqual([2, 3, 4, 5, 6]);
    expect(picturesIn(h.looks[0]!)).toBe(5);
  });

  it("two different deck-wide points for the same slides are both kept, on the last slide they name", async () => {
    const point = { slides: [2, 4], severity: "high", fix: "change one" };
    const h = harness({
      pages: 3,
      reply: (shown) => ({
        ...okAll(shown),
        deck: [
          { ...point, what: "Chart colours differ" },
          { ...point, what: "Hero figure repeated" },
        ],
      }),
    });
    await lookAndFix(h.d);
    expect(h.pages[2]!.issues!.map((x) => x.what)).toEqual([
      "Chart colours differ (deck-wide: slides 2, 4; only this slide changes for it)",
      "Hero figure repeated (deck-wide: slides 2, 4; only this slide changes for it)",
    ]);
  });
});

describe("B2 and S1: code's fit is information to the reviewer, never a reason on its own to send a page in step D", () => {
  it("a page the reviewer passed that code measures too tall is not sent, and its reviewed version ships", async () => {
    // review-1424 B2's probe: the fixer would return a fitting page no reviewer saw, and its re-draw fails.
    const h = harness({
      pages: 2,
      reply: okAll,
      fix: () => ({ env: env("Rewritten, never seen"), built: built() }),
      render: (call) => call === 0,
    });
    h.pages[1]!.built = built([TOO_TALL]);
    const rec = await lookAndFix(h.d);
    expect(h.fixes).toHaveLength(0);
    expect(h.pages[1]!.env.title).toBe("Slide 3");
    expect(h.pages[1]!.issues).toEqual([]);
    expect(rec).toMatchObject({ ran: true, stop: "clean", rounds: [], left: [] });
    // The reviewer still reads the measure, as information.
    const head = ((h.looks[0]![1]!.content as ContentPart[])[0] as { text: string }).text;
    expect(head).toContain("560 px tall");
  });

  it("a fix that differs from the page only in fit does not win: fit is no reason in the vote", () => {
    for (const issues of [[], null] as const)
      expect(
        keepWhy({ built: built([TOO_TALL]), issues: [] }, { built: built(), issues }, new Set())
      ).toEqual({ keep: "current", why: "tie" });
  });
});

describe("S3: a failed look is asked again as before, in batches of 4, stopped only by the tally's limits", () => {
  it("a failed whole-deck call is asked again in batches even when the cap's room is below the batches' worst case", async () => {
    const h = harness({
      pages: 6,
      reply: (shown, call) => (call === 0 ? new Error("host down") : okAll(shown)),
      // Room for the first look's worst case; after its call, almost none.
      budget: () => ({ spentUsd: h.looks.length ? 0.999 : 0, limitUsd: 1 }),
    });
    const rec = await lookAndFix(h.d);
    expect(rec).toMatchObject({ ran: true, how: ["batches of 4"], stop: "clean" });
    expect(h.looks.map(shownIn)).toEqual([
      [2, 3, 4, 5, 6, 7],
      [2, 3, 4, 5],
      [6, 7],
    ]);
    expect(h.pages.every((p) => Array.isArray(p.issues))).toBe(true);
  });
});

/* ── The replay on the 4 bake-off decks' real look records ──────── */

type Job = {
  deck: string;
  arm: string;
  tier: "casual" | "serious";
  pages: number[];
  look: {
    how: string[];
    stop: LookRecord["stop"];
    left: number[];
    found: { page: number; issues: number }[];
    rounds: {
      round: number;
      failing: number[];
      asked: number[];
      kept: number[];
      why: { page: number; got: boolean; keep?: string }[];
    }[];
  };
};

/**
 * The job's loop played again from its record: the first look fails the pages the record's first round failed (4 points
 * a page, so a kept fix can always have fewer), each fix is kept or turned back as the record says (a kept fix has one point fewer while the page
 * still fails in the record's next round, none once it does not; a turned-back one has one more), and the rounds are
 * the tier's on staging's Bench (casual 0, serious 2).
 */
async function replay(job: Job) {
  const r = job.look.rounds;
  const stillFails = (page: number, round: number) =>
    (r[round]?.failing ?? job.look.left).includes(page);
  // A page with only code's or low points in the record (found, never failing) has none that count.
  const failing = r[0]?.failing ?? job.look.left;
  const count = new Map(failing.map((page) => [page, 4]));
  const h = harness({
    pages: job.pages.length,
    rounds: job.tier === "serious" ? 2 : 0,
    reply: (shown, call) => ({
      slides: shown.map((n) => {
        const keep = call && r[call - 1]!.why.find((w) => w.page === n)?.keep === "candidate";
        const now = count.get(n) ?? 0;
        const was = call === 0 ? now : keep ? (stillFails(n, call) ? now - 1 : 0) : now + 1;
        if (keep || call === 0) count.set(n, was);
        return {
          n,
          verdict: was ? "fix" : "ok",
          issues: Array.from({ length: was }, (_, k) => high(`slide ${n} look ${call} point ${k}`)),
        };
      }),
      deck: [],
      brief: [],
    }),
    fix: (p, round) =>
      r[round - 1]!.why.find((w) => w.page === p.page)!.got
        ? { env: env(`v${round}`), built: built() }
        : null,
  });
  return lookAndFix(h.d);
}

const jobs = (records as { jobs: Job[] }).jobs;
const sorted = (xs: readonly number[]) => [...xs].sort((a, z) => a - z);

describe("the 4 bake-off decks (8 staging jobs), replayed through step D", () => {
  it("the records are the 4 decks × arms A0 and A1, as exported", () => {
    expect(jobs.map((j) => `${j.deck}-${j.arm}`)).toEqual([
      "1f4bf9e9-A0",
      "1f4bf9e9-A1",
      "64be8718-A0",
      "64be8718-A1",
      "e5c3624f-A0",
      "e5c3624f-A1",
      "e6b27c05-A0",
      "e6b27c05-A1",
    ]);
  });

  for (const job of jobs)
    it(`${job.deck}-${job.arm} (${job.tier}): the replay is the record, round by round`, async () => {
      const rec = await replay(job);
      const asRecorded = (
        rounds: readonly { failing: number[]; asked: number[]; kept: number[] }[]
      ) =>
        rounds.map((x) => ({
          failing: sorted(x.failing),
          asked: sorted(x.asked),
          kept: sorted(x.kept),
        }));
      expect(asRecorded(rec.rounds)).toEqual(asRecorded(job.look.rounds));
      expect(sorted(rec.left)).toEqual(sorted(job.look.left));
    });
});
