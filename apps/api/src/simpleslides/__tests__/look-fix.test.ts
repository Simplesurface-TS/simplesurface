/**
 * Step D's look-and-fix loop (look.ts) with a fake reviewer, a fake fixer and a fake renderer: no paid call, no browser.
 * Keep-better's ranking; the stop rules (rounds, the same issues twice, the cost cap, the deadline); a renderer that is
 * down and a review that is malformed both ship the pages as written; the fixer reads the issues, code's measures and,
 * when its model reads images, the page's picture.
 */
import { describe, expect, it } from "vitest";
import type { CallResult, ContentPart, Msg } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { Tally } from "../../slide-maker/make.js";
import type { Assembled, Envelope, Failure } from "../assemble.js";
import {
  keepBetter,
  lookAndFix,
  lookLines,
  lookSystem,
  signatureOf,
  type LookDeps,
  type LookIssue,
  type LookPage,
} from "../look.js";

const FACTS: Facts = readFacts({
  title: "T",
  sources: [
    { id: "A1", title: "Census", text: "Points numbered 53,700 in 2023 and 73,300 in 2024." },
  ],
  citations: [],
} as never);

/** A page as code assembled it: its refs, its hard figure failures, a fit that is fine. */
function built(o: { refs?: string[]; hard?: Failure[] } = {}): Assembled {
  return {
    titleHtml: "T",
    label: "L",
    body: "<p>b</p>",
    refs: o.refs ?? [],
    charts: [],
    source: "Source: Census",
    sourceNames: [],
    sourceKeys: [],
    sourceList: [],
    failures: o.hard ?? [],
    fit: { height: 300, box: 400, fill: 0.75, band: 0, scale: 1 },
    ground: { asked: null, got: "light" },
  };
}
const env = (title: string): Envelope => ({ label: "L", title, html: "<p>b</p>" }) as Envelope;
const issue = (
  severity: LookIssue["severity"],
  what: string,
  extra: Partial<LookIssue> = {}
): LookIssue => ({
  severity,
  what,
  fix: "do it",
  ...extra,
});

describe("keepBetter (per slide)", () => {
  const hard: Failure = { text: "typed 42%", refs: ["A1:n9"] };
  it("fewer figure failures wins, more loses", () => {
    expect(
      keepBetter(
        { built: built({ hard: [hard] }), issues: [] },
        { built: built(), issues: [] },
        new Set()
      )
    ).toBe("candidate");
    expect(
      keepBetter(
        { built: built(), issues: [] },
        { built: built({ hard: [hard] }), issues: [] },
        new Set()
      )
    ).toBe("current");
  });

  it("then fewer high and medium review issues (the writer's only); a tie keeps the current version", () => {
    const two = [issue("high", "a"), issue("medium", "b")];
    const one = [
      issue("high", "a"),
      issue("low", "polish"),
      issue("high", "code's", { owner: "code" }),
    ];
    expect(
      keepBetter({ built: built(), issues: two }, { built: built(), issues: one }, new Set())
    ).toBe("candidate");
    expect(
      keepBetter({ built: built(), issues: one }, { built: built(), issues: two }, new Set())
    ).toBe("current");
    expect(
      keepBetter(
        { built: built(), issues: one },
        { built: built(), issues: [issue("medium", "z")] },
        new Set()
      )
    ).toBe("current");
    // A candidate not looked at again cannot win on review issues.
    expect(
      keepBetter({ built: built(), issues: two }, { built: built(), issues: null }, new Set())
    ).toBe("current");
  });

  it("a version that lost a traced figure the reviewer did not ask to remove never wins", () => {
    const cur = {
      built: built({ refs: ["A1:n1", "A1:n2"], hard: [hard] }),
      issues: [issue("high", "x")],
    };
    const lost = { built: built({ refs: ["A1:n1"] }), issues: [] };
    expect(keepBetter(cur, lost, new Set())).toBe("current");
    expect(keepBetter(cur, lost, new Set(["A1:n2"]))).toBe("candidate");
    // A failing figure that went is not a loss.
    const failing = { built: built({ refs: ["A1:n1", "A1:n9"], hard: [hard] }), issues: [] };
    expect(keepBetter(failing, { built: built({ refs: ["A1:n1"] }), issues: [] }, new Set())).toBe(
      "candidate"
    );
  });
});

/* ── The loop, with fakes ───────────────────────────────────────── */

function callOf(data: unknown, usd = 0.01): CallResult {
  return {
    message: { role: "assistant", content: JSON.stringify(data) },
    finish: "stop",
    host: "openrouter",
    model: "claude-sonnet-5.5",
    ms: 1,
    inTok: 1000,
    cachedTok: 0,
    outTok: 500,
    thinkTok: 0,
    usd,
  } as CallResult;
}

/** The pages a look call was shown, from its own line. */
const shownIn = (msgs: Msg[]) => {
  const parts = msgs[1]!.content as ContentPart[];
  const head = (parts[0] as { text: string }).text;
  return (/shown slides ([\d, ]+),/.exec(head)?.[1] ?? "").split(", ").map(Number);
};

type Reply = (pages: number[], call: number) => unknown;

function harness(o: {
  pages?: number;
  reply: Reply;
  render?: (n: number) => Buffer[] | null;
  fix?: (p: LookPage, ask: ContentPart[]) => { env: Envelope; built: Assembled } | null;
  rounds?: number;
  budget?: { spentUsd: number; limitUsd: number };
  deadline?: number;
  fixSees?: boolean;
  clock?: () => number;
}) {
  const looks: Msg[][] = [];
  const fixes: { page: number; ask: ContentPart[] }[] = [];
  const renders: number[] = [];
  let call = 0;
  const chatJSON = async (x: { messages: Msg[]; model: string }) => {
    expect(x.messages[0]!.content).toContain(lookSystem());
    looks.push(x.messages);
    const data = o.reply(shownIn(x.messages), call++);
    if (data instanceof Error) throw data;
    return { data, calls: [callOf(data)] };
  };
  const tally = new Tally({
    model: { chatJSON: chatJSON as never },
    signal: new AbortController().signal,
    onSpend: () => undefined,
    ...(o.clock ? { now: o.clock } : {}),
  } as never);
  const pages: LookPage[] = Array.from({ length: o.pages ?? 2 }, (_, i) => ({
    i,
    page: i + 2,
    env: env(`Slide ${i + 2}`),
    built: built({ refs: [] }),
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
    render: async (html) => {
      renders.push(html.length);
      return o.render ? o.render(html.length) : html.map((_, k) => Buffer.from(`png${k}`));
    },
    frame: (p) => `<p>${p.env.title}</p>`,
    fix: async (p, ask) => {
      fixes.push({ page: p.page, ask });
      return o.fix ? o.fix(p, ask) : null;
    },
    fixWorstUsd: () => 0.25,
    fixSees: o.fixSees ?? false,
    rounds: o.rounds ?? 1,
    ...(o.budget ? { budget: () => o.budget! } : {}),
    deadline: o.deadline ?? Infinity,
  };
  return { d, pages, looks, fixes, renders };
}

const okAll = (pages: number[]) => ({
  slides: pages.map((n) => ({ n, verdict: "ok", issues: [] })),
  deck: [],
  brief: [],
});
const failPage =
  (bad: number, what = "the title is not proved") =>
  (pages: number[]) => ({
    slides: pages.map((n) =>
      n === bad
        ? {
            n,
            verdict: "fix",
            issues: [{ severity: "high", owner: "writer", what, fix: "relabel" }],
          }
        : { n, verdict: "ok", issues: [] }
    ),
    deck: [],
    brief: [],
  });

describe("lookAndFix", () => {
  it("code's hints reach the reviewer only: a page with only a hint is not sent back, and the fixer never reads one (G1)", async () => {
    const HINT = 'chart c1: the label "Other" names no period, place or case';
    const withHint = (h: ReturnType<typeof harness>) => {
      h.pages[0]!.built = { ...built(), failures: [{ text: HINT, soft: "hint" }] };
    };
    const quiet = harness({ reply: okAll });
    withHint(quiet);
    const rec = await lookAndFix(quiet.d);
    expect(rec.stop).toBe("clean");
    expect(quiet.fixes).toHaveLength(0);
    const head = ((quiet.looks[0]![1]!.content as ContentPart[])[0] as { text: string }).text;
    expect(head).toContain(HINT);
    expect(head).toContain("code's hints");
    // The reviewer raises a point on the page: the fixer reads the reviewer's point and code's measures, not the hint.
    const loud = harness({ reply: failPage(2), fix: () => null });
    withHint(loud);
    await lookAndFix(loud.d);
    expect(loud.fixes.map((f) => f.page)).toEqual([2]);
    expect(JSON.stringify(loud.fixes[0]!.ask)).not.toContain("names no period");
  });

  it("says each phase as it starts, for the running line (live 23 Nov: the step sat unexplained for minutes)", async () => {
    const h = harness({
      pages: 3,
      reply: (shown, k) => (k === 0 ? failPage(3)(shown) : okAll(shown)),
      fix: () => ({ env: env("fixed"), built: built() }),
    });
    const said: [string, number][] = [];
    await lookAndFix({ ...h.d, doing: (phase, n) => void said.push([phase, n]) });
    expect(said).toEqual([
      ["look", 3],
      ["fix", 1],
      ["again", 1],
    ]);
  });

  it("renderer down: no look, no fix, the pages as written", async () => {
    const h = harness({ reply: okAll, render: () => null });
    const rec = await lookAndFix(h.d);
    expect(rec).toMatchObject({ ran: false, skipped: "renderer" });
    expect(h.looks).toHaveLength(0);
    expect(h.fixes).toHaveLength(0);
  });

  it("a malformed reply is asked again in batches of 4; malformed again: no review, the pages as written", async () => {
    const h = harness({ pages: 6, reply: () => ({ verdicts: "all fine" }) });
    const rec = await lookAndFix(h.d);
    expect(rec).toMatchObject({ ran: false, skipped: "review", how: ["batches of 4"] });
    // The whole deck once, then 4 + 2.
    expect(h.looks.map(shownIn)).toEqual([
      [2, 3, 4, 5, 6, 7],
      [2, 3, 4, 5],
      [6, 7],
    ]);
    expect(h.fixes).toHaveLength(0);
  });

  it("a failed whole-deck call whose batches answer is a review", async () => {
    const h = harness({
      pages: 5,
      reply: (pages, call) => (call === 0 ? new Error("host down") : failPage(6)(pages)),
      fix: () => ({ env: env("fixed"), built: built() }),
    });
    const rec = await lookAndFix(h.d);
    expect(rec.ran).toBe(true);
    expect(rec.how[0]).toBe("batches of 4");
    expect(h.fixes.map((f) => f.page)).toEqual([6]);
  });

  it("fixes only the failing slides, with their issues and code's measures; the picture only for a fixer that reads images", async () => {
    for (const sees of [false, true]) {
      const h = harness({ reply: failPage(3), fixSees: sees });
      await lookAndFix(h.d);
      expect(h.fixes.map((f) => f.page)).toEqual([3]);
      const ask = h.fixes[0]!.ask;
      const words = (ask[0] as { text: string }).text;
      expect(words.startsWith(lookLines().fix_lead)).toBe(true);
      expect(words).toContain("- [high] the title is not proved → relabel");
      expect(words).toContain("CODE'S MEASURES: box 75% full");
      const img = ask.find((x) => x.type === "image_url") as
        | { image_url: { url: string } }
        | undefined;
      if (sees)
        expect(img!.image_url.url).toBe(
          `data:image/png;base64,${Buffer.from("png1").toString("base64")}`
        );
      else expect(img).toBeUndefined();
    }
  });

  it("the look reads every picture, the brief, the plan, and each slide's measures", async () => {
    const h = harness({ reply: okAll });
    const rec = await lookAndFix(h.d);
    expect(rec).toMatchObject({ ran: true, stop: "clean", rounds: [] });
    const parts = h.looks[0]![1]!.content as ContentPart[];
    const head = (parts[0] as { text: string }).text;
    expect(head).toContain("THE BRIEF");
    expect(head).toContain("2. job: job 2");
    expect(head).toContain("Slide 3: Slide 3");
    expect(head).toContain("code's measures: box 75% full");
    expect(parts.filter((p) => p.type === "image_url")).toHaveLength(2);
  });

  it("a fixed page is drawn and looked at again (only it), and kept when better", async () => {
    const h = harness({
      reply: (pages, call) => (call === 0 ? failPage(3)(pages) : okAll(pages)),
      fix: () => ({ env: env("Better"), built: built() }),
    });
    const rec = await lookAndFix(h.d);
    expect(h.renders).toEqual([2, 1]);
    expect(h.looks.map(shownIn)).toEqual([[2, 3], [3]]);
    expect(h.pages[1]!.env.title).toBe("Better");
    expect(rec).toMatchObject({
      ran: true,
      stop: "clean",
      rounds: [{ round: 1, failing: [3], kept: [3] }],
    });
  });

  it("a worse fix is not kept", async () => {
    const h = harness({
      reply: (pages, call) =>
        call === 0
          ? failPage(3)(pages)
          : {
              slides: [
                {
                  n: 3,
                  verdict: "fix",
                  issues: [issue("high", "new a"), issue("medium", "new b")],
                },
              ],
            },
      fix: () => ({ env: env("Worse"), built: built() }),
    });
    const rec = await lookAndFix(h.d);
    expect(h.pages[1]!.env.title).toBe("Slide 3");
    expect(rec.rounds[0]!.kept).toEqual([]);
  });

  it("stops after the tier's rounds", async () => {
    for (const rounds of [0, 1, 2]) {
      let k = 0;
      const h = harness({
        rounds,
        reply: (pages) => failPage(3, `issue ${k++}`)(pages),
        // Each fix is a little better on figures, so it is kept and the issues change every round.
        fix: () => ({ env: env(`v${k}`), built: built() }),
      });
      h.pages[1]!.built = built({ hard: [{ text: "typed", refs: [] }] });
      const rec = await lookAndFix(h.d);
      expect(h.fixes).toHaveLength(rounds);
      expect(rec.stop).toBe("rounds");
    }
  });

  it("stops when the same issues come back twice", async () => {
    const h = harness({ rounds: 4, reply: failPage(3), fix: () => null });
    const rec = await lookAndFix(h.d);
    expect(h.fixes).toHaveLength(1);
    expect(rec.stop).toBe("same issues");
    expect(rec.left).toEqual([3]);
  });

  it("stops when the round's worst-case cost would pass the job's cap, fixing the worst pages first", async () => {
    // Room for no fix: nothing is asked.
    const none = harness({ reply: failPage(3), budget: { spentUsd: 1.0, limitUsd: 1.12 } });
    expect((await lookAndFix(none.d)).stop).toBe("cost");
    expect(none.fixes).toHaveLength(0);
    // Room for one fix and its look: the page with a figure failure goes first.
    const one = harness({
      pages: 3,
      reply: (pages) => ({
        slides: pages.map((n) => ({ n, verdict: "fix", issues: [issue("medium", `m${n}`)] })),
      }),
      budget: { spentUsd: 0, limitUsd: 0.45 },
      fix: () => null,
    });
    one.pages[2]!.built = built({ hard: [{ text: "typed", refs: [] }] });
    await lookAndFix(one.d);
    expect(one.fixes.map((f) => f.page)).toEqual([4]);
    // No room even for the look: the deck ships as written.
    const broke = harness({ reply: okAll, budget: { spentUsd: 1, limitUsd: 1 } });
    expect(await lookAndFix(broke.d)).toMatchObject({ ran: false, skipped: "cost" });
    expect(broke.looks).toHaveLength(0);
  });

  it("stops at the deadline", async () => {
    let t = 1_000;
    const late = harness({ reply: okAll, deadline: 1_000, clock: () => t });
    expect(await lookAndFix(late.d)).toMatchObject({ ran: false, skipped: "time" });
    // The first round runs; the second would end past the deadline (it is taken to last what the first did).
    const h = harness({
      rounds: 3,
      reply: (pages, call) => failPage(3, `issue ${call}`)(pages),
      fix: () => {
        t += 600;
        return { env: env("v"), built: built() };
      },
      deadline: 2_000,
      clock: () => t,
    });
    h.pages[1]!.built = built({ hard: [{ text: "typed", refs: [] }] });
    const rec = await lookAndFix(h.d);
    expect(h.fixes).toHaveLength(1);
    expect(rec.stop).toBe("time");
  });

  it("a whole-deck point goes to the last slide it names; an unanswered brief point to the slide named", async () => {
    const h = harness({
      pages: 3,
      reply: (pages, call) =>
        call === 0
          ? {
              slides: pages.map((n) => ({ n, verdict: "ok", issues: [] })),
              deck: [
                {
                  slides: [2, 3],
                  severity: "high",
                  what: "the same hero twice",
                  fix: "change one",
                },
              ],
              brief: [
                { point: "payback", slides: [4], answered: false },
                { point: "size", slides: [2], answered: true },
              ],
            }
          : okAll(pages),
      fix: () => null,
    });
    await lookAndFix(h.d);
    expect(h.fixes.map((f) => f.page).sort()).toEqual([3, 4]);
    const words = (p: number) =>
      (h.fixes.find((f) => f.page === p)!.ask[0] as { text: string }).text;
    expect(words(3)).toContain(
      "the same hero twice (deck-wide: slides 2, 3; only this slide changes for it)"
    );
    expect(words(4)).toContain('The brief point "payback" is not answered');
  });

  it("code's own faults and low points send nothing back", async () => {
    const h = harness({
      reply: (pages) => ({
        slides: pages.map((n) => ({
          n,
          verdict: "fix",
          issues: [
            issue("high", "source line reads as a sentence", { owner: "code" }),
            issue("low", "polish"),
          ],
        })),
      }),
    });
    expect((await lookAndFix(h.d)).stop).toBe("clean");
    expect(h.fixes).toHaveLength(0);
  });

  it("the signature ignores spacing and order", () => {
    const a = [{ page: 2, built: built(), issues: [issue("high", "A  b"), issue("medium", "c")] }];
    const b = [{ page: 2, built: built(), issues: [issue("medium", "c"), issue("high", "a b")] }];
    expect(signatureOf(a)).toBe(signatureOf(b));
  });
});
