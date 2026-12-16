/**
 * PRD 3.5.8, 3.5.9 and 3.5.10 (28 Nov): every slide earns its place, slides in Moe's own words, one figure everywhere.
 *
 *   3.5.8   two figures to compare are two bars with the gap named (code draws the gap on two ranked bars; a slide whose
 *           two bars name no gap is sent back to the writer); no three slides in a row look alike (the plan's check,
 *           said back once, then kept and logged); each exhibit fills its part and the ask has owners (the writer's).
 *   3.5.9   the editor may not change the argument or what a slide covers: an edit that adds a negation, turns a rise
 *           into a fall or drops a name is turned back, and the writer's words stay.
 *   3.5.10  a figure code worked out reads as calculated on the page's foot, a chart's included; the references never
 *           run onto a second page; a claim or the cover showing another source's value for a quantity the deck's
 *           answer states is said back to the planner; every slide reads the deck's one sentence and agrees with it.
 */
import { describe, expect, it } from "vitest";
import type { CallResult } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { Tally } from "../../slide-maker/make.js";
import { assemblePage, sourceName, sourcesPages, type Envelope } from "../assemble.js";
import {
  argumentProblem,
  coverageProblem,
  editKeptWriter,
  namesIn,
  pieceProblem,
} from "../edit.js";
import { checkPlan, planDeck, rivalOf, thesisFigures, type PlanInputRow } from "../plan.js";
import { pageMessages, type Row } from "../make.js";
import { lookSystem } from "../look.js";
import { buildLines, planLines, planPrompt, writePrompt } from "../words.js";

const FACTS: Facts = readFacts({
  title: "European heat pumps",
  sources: [
    {
      id: "A1",
      title: "EHPA market report",
      text: "Heat pump sales fell 21% in 2024. Sales were 2.6 million units in 2023 and 2.1 million units in 2024. Germany installed 4.2 GW of heat pumps in 2024 and France installed 1.6 GW in 2024.",
    },
    {
      id: "A2",
      title: "Second market survey",
      text: "Heat pump sales fell 22% in 2024, a second survey found.",
    },
  ],
  citations: [],
} as never);
const ref = (written: string, source = "A1") =>
  [...FACTS.figures.values()].find((f) => f.written === written && f.sourceId === source)!.key;
const palette = paletteOf("classic");
const assemble = (env: Envelope, sources: readonly string[] = ["A1"]) =>
  assemblePage(env, { facts: FACTS, palette, rowTitle: env.title, sources });
const CALC_LINE = "Growth rates, shares, ratios and totals calculated from these figures.";

const columnTwo = (body: string): Envelope =>
  ({
    label: "Sales",
    title: "Sales fell between 2023 and 2024",
    html: `<div data-chart="c1" style="height:340px"></div><p>${body}</p>`,
    charts: [
      {
        id: "c1",
        w: 700,
        h: 340,
        type: "column",
        title: "Heat pump sales, units sold",
        series: [
          {
            points: [
              { label: "2023", value: { ref: ref("2.6 million") } },
              { label: "2024", value: { ref: ref("2.1 million") } },
            ],
          },
        ],
        focus: "2024",
      },
    ],
    facts: [],
  }) as unknown as Envelope;

describe("3.5.8: two figures to compare become two bars with the gap named", () => {
  it("two ranked bars a ratio of 1.5 or more apart draw code's gap, and the foot says it was calculated", () => {
    const env = {
      label: "Capacity",
      title: "Germany installs more than twice France's capacity",
      html: `<div data-chart="c1" style="height:300px"></div><p>Germany leads on installed capacity.</p>`,
      charts: [
        {
          id: "c1",
          w: 700,
          h: 300,
          type: "bar_ranked",
          title: "Heat pumps installed, 2024",
          items: [
            { label: "Germany", value: { ref: ref("4.2") } },
            { label: "France", value: { ref: ref("1.6") } },
          ],
          focus: "Germany",
        },
      ],
      facts: [],
    } as unknown as Envelope;
    const page = assemble(env);
    expect(page.body).toMatch(/<text class="ss-gap"[^>]*>2\.6×<\/text>/);
    expect(page.failures.some((f) => /names the gap/.test(f.text))).toBe(false);
    expect(page.source.endsWith(CALC_LINE)).toBe(true);
  });

  it("two columns whose gap nothing names are sent back to the writer with the token that names it", () => {
    const page = assemble(columnTwo("Sales fell after the subsidy cuts."));
    const gap = page.failures.filter((f) => /names the gap/.test(f.text));
    expect(gap).toHaveLength(1);
    expect(gap[0]!.soft).toBe("check");
    expect(gap[0]!.chart).toBe("c1");
    expect(gap[0]!.text).toContain(`{growth ${ref("2.6 million")} ${ref("2.1 million")}}`);
    // Every figure on it is sourced, so its foot names the source alone.
    expect(page.source.includes(CALC_LINE)).toBe(false);
  });

  it("a slide that names the gap in its words with a worked token passes, and its foot says it was calculated", () => {
    const page = assemble(
      columnTwo(`Sales fell {growth ${ref("2.6 million")} ${ref("2.1 million")}} in a year.`)
    );
    expect(page.failures.some((f) => /names the gap/.test(f.text))).toBe(false);
    expect(page.source.endsWith(CALC_LINE)).toBe(true);
  });

  it("the writer is told two figures are a pair with the gap named, to fill each exhibit's part, and to give each ask an owner", () => {
    const w = writePrompt();
    // fix-chart-density-2 (item 3): two figures are a pair, not a chart; the worked token for the gap stays.
    expect(w).toContain("Two figures are a pair, not a chart");
    expect(w).toContain("{ratio A1:n3 A1:n9}");
    expect(w).toContain("Each exhibit fills its own part of the box");
    expect(w).toContain("has an owner and a time");
    expect(planPrompt()).toContain(
      "its gates or next steps each have an owner and a date or trigger"
    );
    expect(lookSystem()).toContain("a gate or next step with no owner");
  });
});

const ROWS3: PlanInputRow[] = [
  { title: "Sales fell in 2024", sources: ["A1"] },
  { title: "Germany leads on capacity", sources: ["A1"] },
  { title: "France trails", sources: ["A1"] },
];
const row = (n: number, claim: string, example: string, refs: string[] = []) => ({
  row: n,
  job: "Prove it",
  claim,
  refs,
  example,
  exhibit: "An exhibit",
});

describe("3.5.8: no three slides in a row look alike (the plan's check)", () => {
  it("three rows adapting one example are said back to the planner, naming the middle row", () => {
    const r = checkPlan(
      {
        cover: "Sales fell and have not recovered.",
        rows: [1, 2, 3].map((n) => row(n, `Claim ${n}`, "example-kpi-band")),
      },
      ROWS3,
      FACTS
    );
    expect(r.problems).toEqual([
      'Rows 1, 2 and 3 all adapt the example "example-kpi-band": three slides in a row that look alike read as one; give row 2 another example',
    ]);
    // A flag: the plan is kept as planned when the retry still fails on it alone, never a row changed by code.
    expect(r.accepted?.plan.rows.map((x) => x.example)).toEqual(r.plan.rows.map((x) => x.example));
  });

  it("two in a row, then another, pass", () => {
    const r = checkPlan(
      {
        cover: "Sales fell.",
        rows: [
          row(1, "Claim 1", "example-kpi-band"),
          row(2, "Claim 2", "example-kpi-band"),
          row(3, "Claim 3", "hero-exhibit"),
        ],
      },
      ROWS3,
      FACTS
    );
    expect(r.problems).toEqual([]);
  });

  it("the plan goes back once with the flag; a retry that keeps it is kept and logged, never refused", async () => {
    const same = {
      cover: "Sales fell.",
      rows: [1, 2, 3].map((n) => row(n, `Claim ${n}`, "example-kpi-band")),
    };
    const asked: unknown[] = [];
    const tally = new Tally({
      model: {
        chatJSON: async (o: unknown) => {
          asked.push(o);
          return {
            data: same,
            calls: [
              {
                message: { role: "assistant", content: JSON.stringify(same) },
                finish: "stop",
                host: "openrouter",
                model: "gpt-6.1-sol",
                ms: 1,
                inTok: 10,
                cachedTok: 0,
                outTok: 10,
                thinkTok: 0,
                usd: 0.001,
              } as CallResult,
            ],
          };
        },
      } as never,
      signal: new AbortController().signal,
    });
    const warned: unknown[] = [];
    const plan = await planDeck(tally, {
      facts: FACTS,
      reader: null,
      thesis: null,
      rows: ROWS3,
      model: "gpt-6.1-sol",
      log: { warn: (fields) => void warned.push(fields) },
    });
    expect(asked).toHaveLength(2);
    expect(plan.rows).toHaveLength(3);
    expect(JSON.stringify(warned)).toContain("look alike");
  });

  /** A planner that answers each call with the next reply (an Error is thrown), recording the calls. */
  const planner = (replies: unknown[]) => {
    const asked: unknown[] = [];
    const tally = new Tally({
      model: {
        chatJSON: async (o: unknown) => {
          asked.push(o);
          const data = replies[Math.min(asked.length - 1, replies.length - 1)];
          if (data instanceof Error) throw data;
          return {
            data,
            calls: [
              {
                message: { role: "assistant", content: JSON.stringify(data) },
                finish: "stop",
                host: "openrouter",
                model: "gpt-6.1-sol",
                ms: 1,
                inTok: 10,
                cachedTok: 0,
                outTok: 10,
                thinkTok: 0,
                usd: 0.001,
              } as CallResult,
            ],
          };
        },
      } as never,
      signal: new AbortController().signal,
    });
    return { asked, tally };
  };
  const softFirst = {
    cover: "Sales fell.",
    rows: [1, 2, 3].map((n) => row(n, `Claim ${n}`, "example-kpi-band")),
  };

  it("review of #1359: a soft flag never refuses a deck: a worse retry keeps the first plan", async () => {
    const worse = { ...softFirst, rows: [row(1, "Claim 1", "example-made-up")] };
    const h = planner([softFirst, worse]);
    const warned: unknown[] = [];
    const plan = await planDeck(h.tally, {
      facts: FACTS,
      reader: null,
      thesis: null,
      rows: ROWS3,
      model: "gpt-6.1-sol",
      log: { warn: (_f, msg) => void warned.push(msg) },
    });
    expect(h.asked).toHaveLength(2);
    expect(plan.rows.map((r) => r.claim)).toEqual(["Claim 1", "Claim 2", "Claim 3"]);
    expect(warned).toEqual(["simpleslides.plan.soft_flag_kept_first"]);
  });

  it("review of #1359: a retry that fails as a call keeps the first plan too; a hard first plan is refused as before", async () => {
    const h = planner([softFirst, new Error("host down")]);
    const plan = await planDeck(h.tally, {
      facts: FACTS,
      reader: null,
      thesis: null,
      rows: ROWS3,
      model: "gpt-6.1-sol",
    });
    expect(plan.rows).toHaveLength(3);
    const hard = { ...softFirst, rows: [row(1, "Claim 1", "example-made-up")] };
    await expect(
      planDeck(planner([hard]).tally, {
        facts: FACTS,
        reader: null,
        thesis: null,
        rows: ROWS3,
        model: "gpt-6.1-sol",
      })
    ).rejects.toThrow(/plan refused/);
  });
});

describe("3.5.9: the editor may not change the argument or what is covered", () => {
  it("an added negation, or a rise turned into a fall, changes the argument", () => {
    expect(argumentProblem("Sales have recovered in H1.", "Sales have not recovered in H1.")).toBe(
      "argument"
    );
    expect(pieceProblem("Sales rose in Germany.", "Sales fell in Germany.")).toBe("argument");
    expect(pieceProblem("Margins shrank in 2024.", "Margins grew in 2024.")).toBe("argument");
  });

  it('undoing an "X, not Y" contrast, or rewording a claim the same way round, holds', () => {
    expect(pieceProblem("Price, not supply, sets demand.", "Price sets demand.")).toBeNull();
    expect(pieceProblem("Sales rose sharply in Germany.", "Sales climbed in Germany.")).toBeNull();
  });

  it("a name dropped changes what is covered; a name kept in any case or form holds", () => {
    expect(namesIn("Sales fell in Germany and France, the EU says.")).toEqual([
      "Germany",
      "France",
      "EU",
    ]);
    expect(coverageProblem("Sales fell in Germany and France.", "Sales fell in Germany.")).toBe(
      "coverage"
    );
    expect(pieceProblem("Sales fell in Germany and France.", "Sales fell in Germany.")).toBe(
      "coverage"
    );
    expect(
      pieceProblem("UK firms lead installs across Europe.", "UK firms lead European installs.")
    ).toBeNull();
    expect(pieceProblem("Approve the Phase One pilot.", "Approve the phase one pilot.")).toBeNull();
  });

  it("review of #1359: words that read either way, short pieces and title case are never turned back", () => {
    expect(
      pieceProblem("Germany installs more heat pumps.", "Germany installs fewer gas boilers.")
    ).toBeNull();
    expect(
      pieceProblem("Prices are up across the market.", "Prices are lower than rivals.")
    ).toBeNull();
    expect(pieceProblem("Sales with no subsidy held.", "Sales held without a subsidy.")).toBeNull();
    expect(namesIn("Market Size In Europe")).toEqual([]);
    expect(namesIn("Installed base, Germany")).toEqual([]);
    expect(
      pieceProblem("The Board Approves The Pilot Now", "The board approves the pilot")
    ).toBeNull();
  });

  it("review of #1359: a page turned back for its claim or names is said on the card, never silently", () => {
    const record = {
      pages: [
        { page: 2, kept: true, changed: 2 },
        { page: 3, kept: false, why: "argument", changed: 1 },
        { page: 4, kept: false, why: "longer", changed: 1 },
        { page: 5, kept: false, why: "coverage", changed: 1 },
      ],
    };
    expect(editKeptWriter(record)).toEqual([3, 5]);
    expect(buildLines().edit_kept_many).toBe(
      "Slides {{pages}} keep their first wording: the edit changed what they claim or name."
    );
  });

  it("the editor is told so, and figures, numbers and length are still checked as before", () => {
    expect(pieceProblem("Sales were {A1:n2} in 2024.", "Sales were {A1:n3} in 2024.")).toBe(
      "tokens"
    );
    expect(pieceProblem("Sales were {A1:n2} in 2024.", "Sales were {A1:n2} in 2025.")).toBe(
      "numbers"
    );
  });
});

describe("3.5.10: one figure everywhere", () => {
  const r21 = ref("21%");
  const r22 = ref("22%", "A2");
  const ROWS: PlanInputRow[] = [
    { title: "Sales fell in 2024", sources: ["A1", "A2"] },
    { title: "Germany leads", sources: ["A1"] },
  ];

  it("the thesis's figures are the facts that state them; another source's value for the same quantity rivals it", () => {
    const stated = thesisFigures(
      "Europe's heat pump sales fell 21% in 2024 and have not recovered.",
      FACTS
    );
    expect(stated.map((f) => f.key)).toEqual([r21]);
    const rival = rivalOf(FACTS.figures.get(r22)!, stated);
    expect(rival?.own.key).toBe(r21);
    // The answer's own figure, and a figure of another quantity, are no rivals.
    expect(rivalOf(FACTS.figures.get(r21)!, stated)).toBeNull();
    expect(rivalOf(FACTS.figures.get(ref("4.2"))!, stated)).toBeNull();
  });

  it("a claim or the cover leading with the rival value is said back to the planner, naming the answer's fact", () => {
    const thesis = "Europe's heat pump sales fell 21% in 2024 and have not recovered.";
    const data = {
      cover: `Heat pump sales fell {${r22}} in 2024.`,
      rows: [
        row(1, `Sales fell {${r22}} in 2024`, "example-kpi-band", [r22]),
        row(2, "Germany leads", "hero-exhibit"),
      ],
    };
    const r = checkPlan(data, ROWS, FACTS, undefined, undefined, thesis);
    const l = planLines();
    expect(l.rival_claim).toContain("one figure everywhere");
    expect(r.problems).toHaveLength(2);
    expect(r.problems[0]).toContain(
      `The cover shows ${r22} (22%) where the deck's answer says 21% for 2024`
    );
    expect(r.problems[1]).toContain(`Row 1: its claim shows ${r22} (22%)`);
    expect(r.problems[1]).toContain(`use {${r21}}`);
    // A flag: kept after the retry.
    expect(r.accepted).toBeDefined();
    // With the answer's own figure, the plan passes.
    const ok = checkPlan(
      {
        cover: `Heat pump sales fell {${r21}} in 2024.`,
        rows: [
          row(1, `Sales fell {${r21}} in 2024`, "example-kpi-band", [r21]),
          row(2, "Germany leads", "hero-exhibit"),
        ],
      },
      ROWS,
      FACTS,
      undefined,
      undefined,
      thesis
    );
    expect(ok.problems).toEqual([]);
    // A row whose title the analyst wrote keeps their words: never asked to take another figure.
    const own = checkPlan(
      { ...data, cover: `Heat pump sales fell {${r21}} in 2024.` },
      [{ ...ROWS[0]!, own: true }, ROWS[1]!],
      FACTS,
      undefined,
      undefined,
      thesis
    );
    expect(own.problems).toEqual([]);
  });

  it("every page's writer reads the deck's one sentence; the planner, writer and reviewer are told to agree with it", () => {
    const rows: Row[] = [
      { title: "Sales fell in 2024", settled: "Sales fell in 2024", sources: ["A1"] },
    ];
    const plan = {
      v: 1 as const,
      rows: [{ job: "j", claim: "c", refs: [], example: "example-kpi-band", exhibit: "e" }],
    };
    const sentence = `Sales fell {${r21}} in 2024 and have not recovered.`;
    const withIt = pageMessages(FACTS, null, rows, 0, plan, [null], null, sentence);
    expect(String(withIt[1]!.content)).toContain(
      `THE DECK'S ONE SENTENCE (on its cover; every slide's title and body agree with it, figures as tokens): ${sentence}`
    );
    // Without a sentence the call is as before.
    expect(String(pageMessages(FACTS, null, rows, 0, plan, [null])[1]!.content)).not.toContain(
      "THE DECK'S ONE SENTENCE"
    );
    expect(writePrompt()).toContain("never a word that says the opposite of it or of them");
    expect(planPrompt()).toContain("One figure everywhere, one argument throughout.");
    expect(lookSystem()).toContain(
      "A slide whose words say the opposite of the deck's one sentence"
    );
  });
});

describe("3.5.10: the references never run onto a nearly empty page", () => {
  it(
    "from 1 to 80 sources, the deck has one Sources page, drawn at full size and never too tall",
    { timeout: 120_000 },
    () => {
      // Each count where the page's form changes (one column, two, compact two, compact three, "+N more"), and either side.
      for (const n of [1, 2, 5, 8, 9, 10, 12, 14, 15, 16, 18, 20, 24, 28, 30, 32, 40, 48, 60, 80]) {
        const list = Array.from({ length: n }, (_, i) => ({
          key: `u:${i}`,
          name: sourceName(
            `Heat pump market report number ${i + 1} - European Heat Pump Association`
          ),
        }));
        const pages = sourcesPages([list], palette);
        expect(pages, `${n} sources`).toHaveLength(1);
        expect(pages[0]!.fit.over, `${n} sources`).toBeFalsy();
        expect(pages[0]!.fit.scale, `${n} sources`).toBe(1);
      }
    }
  );
});
