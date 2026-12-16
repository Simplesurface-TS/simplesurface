/**
 * fact-library (latency pass, 10 Dec; outbox contract 3.1-3.7): the deck's fact sheet, built once by code before the
 * plan, what the planner and each writer read of it, and the check every new page's sentences are held to at save.
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import "../../moe-content/all-sites.js";
import { readFacts } from "../../slide-maker/facts.js";
import {
  buildSheet,
  factCheck,
  planSheetBlock,
  rivalsRecord,
  sheetFile,
  sheetIndex,
  sheetLine,
  sheetPath,
  slideFacts,
  wordFigures,
} from "../fact-sheet.js";
import { checkPlan, planMessages } from "../plan.js";
import { pageMessages } from "../make.js";
import { kitCheckFor, kitCheckOf, statedOf, writerCheck } from "../writer-check.js";

/** Three sources: two count 2024's installations differently (rivals), a third restates the first. */
const facts = readFacts({
  title: "UK heat pump installer training",
  sources: [
    {
      id: "A1",
      title: "Installations",
      text: "Installations reached 57,918 in 2024 [1]. The scheme cost £450 million in 2024 [1].\n\nThe needed installer workforce is to be confirmed before it can anchor the plan. Training places rose to 3,200 in 2024 [1].",
      publisher: "",
    },
    {
      id: "A2",
      title: "MCS counts",
      text: "MCS counted 60,200 installations in 2024 [2].",
      publisher: "",
    },
    {
      id: "A3",
      title: "Restated",
      text: "In 2024, 57,918 installations were made [3].",
      publisher: "",
    },
  ],
  citations: [
    { n: 1, title: "DESNZ statistics" },
    { n: 2, title: "MCS data dashboard" },
    { n: 3, title: "Nesta review" },
  ],
  figureReader: 2,
});
const ref = (written: string, source: string) =>
  [...facts.figures.values()].find((f) => f.sourceId === source && f.written.startsWith(written))!
    .key;
/** A check's finding as a line: a flag (soft) reads "(check) …", a refusal reads as itself. */
const said = (x: { text: string; soft?: string }) => (x.soft ? `(${x.soft}) ${x.text}` : x.text);
const rows = [
  { title: "Installations hit a record in 2024", sources: ["A1", "A3"] },
  { title: "Another count runs higher", sources: ["A2"] },
];

describe("the sheet (contract 3.1, 3.2)", () => {
  const sheet = buildSheet(facts, rows);

  it("one row per quantity: a restatement folds into the row it restates", () => {
    const installs = sheet.rows.find((r) => r.ref === ref("57,918", "A1"))!;
    expect(installs.same).toEqual([ref("57,918", "A3")]);
    expect(installs.id).toBe("f1");
    expect(installs.confidence).toBe("cited");
    expect(installs.source).toEqual({ id: "A1", cites: [1] });
  });

  it("another source's value for the same quantity is a rival, kept by the rule and logged", () => {
    expect(sheet.rivals).toHaveLength(1);
    const [v] = rivalsRecord(sheet);
    expect(v).toEqual({
      kept: ref("57,918", "A1"),
      written: "57,918",
      dropped: [{ ref: ref("60,200", "A2"), written: "60,200" }],
      why: "first",
    });
    // The deck's answer states the other value: that one is kept.
    const stated = buildSheet(facts, rows, new Set([ref("60,200", "A2")]));
    expect(rivalsRecord(stated)[0]).toMatchObject({ kept: ref("60,200", "A2"), why: "stated" });
  });

  it("different quantities never rival: a cost, a count of places, another year", () => {
    const { dropped } = sheetIndex(sheet);
    expect([...dropped.keys()]).toEqual([ref("60,200", "A2")]);
    expect(dropped.get(ref("60,200", "A2"))).toBe(ref("57,918", "A1"));
  });

  it("a passage's process-note sentence is counted, and the passage goes whole (never cut by regex)", () => {
    expect(sheet.notes).toBe(1);
    const mine = slideFacts(facts, sheet, ["A1"], [ref("3,200", "A1")]);
    expect(mine.items.map((it) => it.text).join(" ")).toMatch(/to be confirmed/);
    expect(mine.items.map((it) => it.text).join(" ")).toMatch(/3,200/);
  });

  it("how sure a row is comes from its source alone, never from what its words read as", () => {
    const noted = readFacts({
      title: "t",
      sources: [
        {
          id: "B1",
          title: "a",
          text: "Installations reached 57,918 in 2024, a figure still to be confirmed [1].",
          publisher: "",
        },
      ],
      citations: [{ n: 1, title: "x" }],
      figureReader: 2,
    });
    const s2 = buildSheet(noted, [{ sources: ["B1"] }]);
    expect(s2.rows[0]).toMatchObject({ confidence: "cited" });
  });

  it("is frozen with its deck: stored under its workspace by its own sha, which the kit names", () => {
    const file = sheetFile(sheet);
    expect(file.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(sheetFile(sheet).sha).toBe(file.sha);
    expect(JSON.parse(file.bytes.toString())).toEqual(JSON.parse(JSON.stringify(sheet)));
    expect(sheetPath("ws1", file.sha)).toBe(`workspaces/ws1/facts/sheet-${file.sha}.json`);
    const kept = kitCheckOf(JSON.parse(JSON.stringify(kitCheckFor(sheet, file.sha)))).check;
    expect(kept?.sheet?.file).toBe(file.sha);
  });
});

describe("what the planner and the writers read (contract 3.3, 3.5, 3.7)", () => {
  const sheet = buildSheet(facts, rows);

  it("the planner reads the kept rows, one line each, never a dropped rival", () => {
    const block = planSheetBlock(sheet);
    expect(block).toMatch(/57,918/);
    expect(block).not.toMatch(/60,200/);
    expect(sheetLine(sheet.rows[0]!)).toMatch(
      /^\{A1:n\d+\} \| 57,918 \| .+ \| 2024 \| A1 \| cited$/
    );
  });

  it("a writer reads only its rows and their passages; a dropped rival's ref reads as the row kept", () => {
    const mine = slideFacts(facts, sheet, ["A1", "A2"], [ref("60,200", "A2")]);
    expect(mine.rows.map((r) => r.ref)).toEqual([ref("57,918", "A1")]);
    // Never a row of a source the slide may not cite (its check would refuse it as another source's).
    expect(slideFacts(facts, sheet, ["A2"], [ref("60,200", "A2")]).rows).toEqual([]);
    const plain = slideFacts(facts, sheet, ["A1"], [ref("£450", "A1")]);
    expect(plain.rows.map((r) => r.written)).toEqual(["£450 million"]);
    expect(plain.items.every((it) => it.refs.includes(ref("£450", "A1")) || !it.refs.length)).toBe(
      true
    );
  });

  it("the plan from the approved outline: titles are the claims, refs are the sheet's kept rows", () => {
    const msgs = planMessages(facts, null, null, rows, undefined, 0, false, sheet);
    const user = String(msgs[1]!.content);
    expect(user).toMatch(/THE OUTLINE IS APPROVED/);
    expect(user).toMatch(/THE DECK'S FACT SHEET/);
    const reply = {
      rows: [
        { row: 1, refs: [ref("57,918", "A1")], example: "x", claim: "ignored" },
        { row: 2, refs: [ref("60,200", "A2")], example: "x" },
      ],
    };
    const out = checkPlan(
      reply,
      rows.map((r) => ({ ...r, settled: `${r.title}.` })),
      facts,
      undefined,
      0,
      null,
      sheet
    );
    expect(out.plan.rows[0]?.claim).toBe("Installations hit a record in 2024.");
    expect(out.problems.join("\n")).toMatch(/another source's value .* use \{A1:n\d+\}/);
    // A flag (sent back once, the plan kept): the rival was read from words.
    expect((out.soft ?? []).join("\n")).toMatch(/another source's value .* use \{A1:n\d+\}/);
    expect(out.problems.join("\n")).not.toMatch(/has no claim/);
  });

  it("a title the approved outline states wins its rivalry, so its claim never fails the plan", () => {
    const titled = [
      rows[0]!,
      { title: "MCS counted 60,200 installations in 2024", sources: ["A2"] },
    ].map((r) => ({ ...r, settled: r.title.replace("60,200", `{${ref("60,200", "A2")}}`) }));
    const stated = new Set(titled.flatMap((r) => r.settled.match(/[A-Z]\d+:n\d+/g) ?? []));
    const s2 = buildSheet(facts, titled, stated);
    expect(rivalsRecord(s2)[0]).toMatchObject({ kept: ref("60,200", "A2"), why: "stated" });
    const out = checkPlan(
      {
        rows: [
          { row: 1, refs: [], example: "x" },
          { row: 2, refs: [], example: "x" },
        ],
      },
      titled,
      facts,
      undefined,
      0,
      null,
      s2
    );
    expect(out.problems.join("\n")).not.toMatch(/another source's value/);
    // Two titles stating both rivals: both are kept and logged, and never worked out one from the other.
    const both = buildSheet(facts, rows, new Set([ref("60,200", "A2"), ref("57,918", "A1")]));
    expect(rivalsRecord(both)[0]).toMatchObject({
      dropped: [],
      also: [{ ref: expect.any(String) }],
      why: "stated",
    });
    const { dropped, together } = sheetIndex(both);
    const [a, b] = [ref("57,918", "A1"), ref("60,200", "A2")];
    const check = factCheck(facts, dropped, together);
    expect(
      check({
        text: `{growth ${b} ${a}}`,
        where: "Slide 3",
        figures: [{ refs: [b, a], op: "growth" }],
      })
        .map(said)
        .join()
    ).toMatch(/^\(check\) .*two sources' values for one quantity/);
    expect(
      check({
        text: `{${a}}, or {${b}} by MCS's count`,
        where: "Slide 3",
        figures: [{ refs: [a] }, { refs: [b] }],
      })
    ).toEqual([]);
    expect(
      writerCheck(kitCheckFor(both), facts)!({
        text: "",
        where: "x",
        figures: [{ refs: [b, a], op: "growth" }],
      }).length
    ).toBe(1);
    // A change rebuilds the sheet from the kit: both stated rows are kept again, never dropped by "first".
    const again = buildSheet(
      facts,
      rows,
      statedOf(kitCheckOf(JSON.parse(JSON.stringify(kitCheckFor(both)))).check)
    );
    expect(rivalsRecord(again)).toEqual(rivalsRecord(both));
  });

  it("the writer's shared part comes first and is the same on every slide's call", () => {
    const plan = {
      v: 1 as const,
      rows: [
        { job: "j", claim: "c", refs: [ref("57,918", "A1")], example: "e", exhibit: "x" },
        { job: "j", claim: "c", refs: [ref("60,200", "A2")], example: "e", exhibit: "x" },
      ],
    };
    const pageRows = rows.map((r) => ({ ...r, settled: r.title }));
    const a = String(
      pageMessages(facts, null, pageRows, 0, plan, [null, null], null, null, true, false, sheet)[1]!
        .content
    );
    const b = String(
      pageMessages(
        facts,
        null,
        pageRows,
        1,
        plan,
        [
          { title: "Installations hit a record", html: `<p>{${ref("57,918", "A1")}} installs</p>` },
          null,
        ],
        null,
        null,
        true,
        false,
        sheet
      )[1]!.content
    );
    const shared = a.slice(0, a.indexOf("THE DECK'S FACT SHEET")) + "THE DECK'S FACT SHEET";
    expect(b.startsWith(shared)).toBe(true);
    // An earlier slide is one line: its title, its example, the figure it leads with.
    expect(b).toMatch(
      /--- Slide 2: Installations hit a record \| adapts e \| leads with \{A1:n\d+\}/
    );
    expect(b).not.toMatch(/installs<\/p>/);
  });
});

describe("the check at save (contract 3.3)", () => {
  const sheet = buildSheet(facts, rows);
  const check = factCheck(facts, sheetIndex(sheet).dropped);
  const at = (
    text: string,
    figures: { refs: string[]; op?: "growth" | "ratio" | "share" | "pp" }[]
  ) => check({ text, where: "Slide 3", figures });

  it("a dropped rival is flagged for the fix round, naming the row kept (rivals are read from words: never a drop)", () => {
    const r = ref("60,200", "A2");
    expect(
      at(`MCS counted {${r}} installs.`, [{ refs: [r] }])
        .map(said)
        .join()
    ).toMatch(/^\(check\) Slide 3: .*another source's value.*57,918/);
    const k = ref("57,918", "A1");
    expect(at(`Installs reached {${k}}.`, [{ refs: [k] }])).toEqual([]);
  });

  it("a worked figure over a count and an amount of money (two units) is refused", () => {
    const a = ref("57,918", "A1");
    const b = ref("£450", "A1");
    expect(
      at(`Growth of {growth ${a} ${b}}.`, [{ refs: [a, b], op: "growth" }])
        .map(said)
        .join()
    ).toMatch(/^Slide 3: .*(count|money)/);
    // A dropped rival in the token is flagged, and the units are still read: the refusal never hides behind the flag.
    const r = ref("60,200", "A2");
    const found = at(`Growth of {growth ${r} ${b}}.`, [{ refs: [r, b], op: "growth" }]).map(said);
    expect(found.join("\n")).toMatch(/^\(check\) .*another source's value/m);
    expect(found.join("\n")).toMatch(/^Slide 3: .*(count|money)/m);
  });

  it("a figure called a kind of quantity its source's words do not say is flagged for the fix round, never refused", () => {
    const c = ref("£450", "A1");
    expect(
      at(`The scheme saved {${c}} in savings.`, [{ refs: [c] }])
        .map(said)
        .join()
    ).toMatch(/^\(check\) .*saving/);
    expect(at(`The scheme cost {${c}}.`, [{ refs: [c] }])).toEqual([]);
  });

  it("a number in words that no figure of the sentence stands for is flagged, never refused", () => {
    const k = ref("57,918", "A1");
    expect(
      at(`Installs grew fivefold to {${k}}.`, [{ refs: [k] }])
        .map(said)
        .join()
    ).toMatch(/^\(check\) .*fivefold/);
    expect(at(`Installers train five times a week.`, [])).toEqual([]);
  });

  it("the kit keeps the dropped rivals, so a redraw and a change hold pages to the same check", () => {
    const kc = kitCheckFor(sheet);
    expect(kc.sheet?.rivals).toEqual({ [ref("60,200", "A2")]: ref("57,918", "A1") });
    expect(kitCheckOf(JSON.parse(JSON.stringify(kc)))).toEqual({ check: kc });
    const r = ref("60,200", "A2");
    expect(
      writerCheck(kc, facts)!({
        text: `{${r}} installs`,
        where: "Slide 3",
        figures: [{ refs: [r] }],
      }).length
    ).toBe(1);
  });
});

describe("numbers in words", () => {
  it("reads multiples, per cents and fractions, and leaves a frequency alone", () => {
    expect(wordFigures("a fivefold rise")).toEqual([
      { said: "fivefold rise", value: 5, unit: "x" },
    ]);
    expect(wordFigures("costs are three times the average")[0]?.value).toBe(3);
    for (const t of [
      "installs are up fivefold",
      "rose nearly fivefold",
      "a five-fold rise",
      "fivefold since 2020",
    ])
      expect(wordFigures(t)[0]?.value, t).toBe(5);
    expect(wordFigures("three fifths of homes")[0]?.value).toBe(60);
    expect(wordFigures("four fifths of homes")[0]?.value).toBe(80);
    expect(wordFigures("eighty per cent of homes")).toEqual([
      { said: "eighty per cent", value: 80, unit: "%" },
    ]);
    expect(wordFigures("twenty-five per cent")[0]?.value).toBe(25);
    expect(wordFigures("two thirds of installers")[0]?.value).toBeCloseTo(66.67, 1);
    expect(wordFigures("three times a week")).toEqual([]);
    // Never a span of time, a count of times, or a word that only looks like a fraction (review).
    for (const t of [
      "above 18% for two quarters",
      "The first three quarters of 2024",
      "The board met three times in 2024",
      "five times since 2020",
      "The challenge is twofold",
      "one third-party supplier",
      "the third year running",
      "the first three quarters of this year",
      "three quarters of a million homes",
      "the first two thirds of the year",
    ])
      expect(wordFigures(t), t).toEqual([]);
  });
});

describe("no false refusals (review of the fact-library PR)", () => {
  const f2 = readFacts({
    title: "Trade and heating",
    sources: [
      {
        id: "B1",
        title: "Trade",
        text: "Exports rose to £5.1 billion in 2024 [1]. Heat pump installations reached 57,918 in 2024 [1].\n\nThe scheme cost £450 million in 2024 and installations reached 61,000 in 2023 [1].\n\nUtilisation was 18% in 2023 [1]. Utilisation rose to 24% in 2024 [1].",
        publisher: "",
      },
      {
        id: "B2",
        title: "Other",
        text: "Imports rose to £4.5 billion in 2024 [2]. Boiler installations reached 60,200 in 2024 [2].",
        publisher: "",
      },
    ],
    citations: [
      { n: 1, title: "ONS" },
      { n: 2, title: "HMRC" },
    ],
    figureReader: 2,
  });
  const r2 = (w: string) => [...f2.figures.values()].find((f) => f.written.startsWith(w))!.key;
  const sheet = buildSheet(f2, [{ sources: ["B1", "B2"] }]);
  const check = factCheck(f2, sheetIndex(sheet).dropped);

  it("different things that share a verb or a noun are never rivals", () => {
    expect(sheet.rivals).toEqual([]);
    // A rise in per cent and a share of the same thing are different kinds.
    const f3 = readFacts({
      title: "t",
      sources: [
        {
          id: "C1",
          title: "a",
          text: "In 2024 there were 22% more installations [1].",
          publisher: "",
        },
        {
          id: "C2",
          title: "b",
          text: "In 2024, 25% of installations were heat pumps [2].",
          publisher: "",
        },
      ],
      citations: [
        { n: 1, title: "x" },
        { n: 2, title: "y" },
      ],
      figureReader: 2,
    });
    expect(buildSheet(f3, [{ sources: ["C1", "C2"] }]).rivals).toEqual([]);
  });

  it("a kind word is read where the figure itself stands, never inside another figure or past its clause", () => {
    const f4 = readFacts({
      title: "t",
      sources: [
        {
          id: "D1",
          title: "a",
          text: "Spending rose 145% in 2024; household savings grew 45% over the period [1]. The scheme cost £450 million and saved households £120 million [1].",
          publisher: "",
        },
      ],
      citations: [{ n: 1, title: "x" }],
      figureReader: 2,
    });
    const k = (w: string) => [...f4.figures.values()].find((f) => f.written === w)!.key;
    const c4 = factCheck(f4, new Map());
    const s45 = k("45%");
    expect(
      c4({ text: `Household savings grew {${s45}}.`, where: "S", figures: [{ refs: [s45] }] })
    ).toEqual([]);
    const cost = [...f4.figures.values()].find((f) => f.written.startsWith("£450"))!.key;
    expect(
      c4({ text: `The scheme saved {${cost}}.`, where: "S", figures: [{ refs: [cost] }] })
        .map(said)
        .join()
    ).toMatch(/saving/);
  });

  it("a kind word is read from the figure's label too, which stops at a conjunction", () => {
    const f5 = readFacts({
      title: "t",
      sources: [
        {
          id: "E1",
          title: "a",
          text: "The retrofit programme delivered £1.2 billion in net household savings in 2024 [1]. Spending fell by £120 million in total household savings [1].",
          publisher: "",
        },
      ],
      citations: [{ n: 1, title: "x" }],
      figureReader: 2,
    });
    const k = (w: string) => [...f5.figures.values()].find((f) => f.written.startsWith(w))!.key;
    const c5 = factCheck(f5, new Map());
    const saved = k("£1.2");
    expect(
      c5({
        text: `The retrofit programme cost {${saved}}.`,
        where: "S",
        figures: [{ refs: [saved] }],
      })
        .map(said)
        .join()
    ).toMatch(/cost/);
    const f6 = readFacts({
      title: "t",
      sources: [
        {
          id: "E2",
          title: "a",
          text: "Households saved £120 million, spending £450 million [1]. Households saved £90 million, costing the scheme £300 million [1].",
          publisher: "",
        },
      ],
      citations: [{ n: 1, title: "x" }],
      figureReader: 2,
    });
    const c6 = factCheck(f6, new Map());
    for (const w of ["£450", "£300"]) {
      const spent = [...f6.figures.values()].find((f) => f.written.startsWith(w))!.key;
      expect(
        c6({
          text: `Households saved {${spent}}.`,
          where: "S",
          figures: [{ refs: [spent] }],
        })
          .map(said)
          .join(),
        w
      ).toMatch(/cost/);
    }
    const fell = k("£120");
    expect(
      c5({ text: `Households saved {${fell}}.`, where: "S", figures: [{ refs: [fell] }] })
    ).toEqual([]);
  });

  it("a kind word is read from the figure's own clause, never another figure's", () => {
    const k = r2("61,000");
    expect(
      check({
        text: `Total installations reached {${k}}.`,
        where: "Slide 2",
        figures: [{ refs: [k] }],
      })
    ).toEqual([]);
    const c = r2("£450");
    expect(
      check({
        text: `The scheme's total cost was {${c}}.`,
        where: "Slide 2",
        figures: [{ refs: [c] }],
      })
    ).toEqual([]);
  });

  it("a rise between two per cents of one quantity is a worked figure, not unlike rows", () => {
    const [a, b] = [r2("24%"), r2("18%")];
    expect(
      check({
        text: `Utilisation grew {growth ${a} ${b}}.`,
        where: "Slide 2",
        figures: [{ refs: [a, b], op: "growth" }],
      })
    ).toEqual([]);
  });
});
