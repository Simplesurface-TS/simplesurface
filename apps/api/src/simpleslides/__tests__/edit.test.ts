/**
 * The editor (edit.ts) with a fake model: it gets the deck's words only, and code keeps an edit per slide only when every
 * rule holds (one for one, tokens and numbers as written, length within its bounds, no tag, the page no worse as
 * assembled); a slide that fails keeps the writer's words while the others keep theirs. Off, cost and time skip it; a
 * failed or unreadable reply ships the writer's pages. No paid call.
 */
import { describe, expect, it } from "vitest";
import type { CallResult, Msg } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { Tally } from "../../slide-maker/make.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../moe-content/store.js";
import { assemblePage, type Envelope } from "../assemble.js";
import {
  editDeck,
  editMessages,
  editPrompt,
  pieceProblem,
  withWords,
  wordsOf,
  type EditPage,
} from "../edit.js";
import { derivedSimpleSlidesUsd } from "../switch.js";

const FACTS: Facts = readFacts({
  title: "T",
  sources: [
    {
      id: "A1",
      title: "Census",
      text: "Manufacturers cut nearly 3,000 jobs in 2024. Installed capacity reached 890 GW in 2024.",
      publisher: "Agency",
    },
  ],
});
const ref = (w: string) => [...FACTS.figures.values()].find((x) => x.written === w)!.key;
const JOBS = ref("3,000");
const GW = ref("890");

const assemble = (env: Envelope) =>
  assemblePage(env, {
    facts: FACTS,
    palette: paletteOf("classic"),
    rowTitle: "T",
    sources: ["A1"],
  });

const ENV = (n: number): Envelope =>
  ({
    label: "Jobs",
    title: `Job cuts <em>follow the downturn</em> in Europe${n > 2 ? " again" : ""}`,
    html: `<div class="ss-card"><p class="ss-kicker">Jobs</p><p><b>Manufacturers cut nearly {${JOBS}} jobs in 2024.</b> <span class="ss-follow">It is worth noting that this plays a pivotal role in the landscape.</span></p></div><div style="height:320px"></div>`,
    charts: [],
    facts: [],
  }) as Envelope;

function callOf(data: unknown): CallResult {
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
    usd: 0.01,
  } as CallResult;
}

/** A fake editor: `reply` gets the slides it was shown and returns the reply's slides (or an Error to throw). */
function harness(
  reply: (slides: { n: number; texts: string[] }[]) => unknown,
  o: { pages?: number; budget?: { spentUsd: number; limitUsd: number }; deadline?: number } = {}
) {
  const asked: Msg[][] = [];
  const chatJSON = async (x: { messages: Msg[] }) => {
    asked.push(x.messages);
    const shown = (
      JSON.parse(String(x.messages[1]!.content)) as { slides: { n: number; texts: string[] }[] }
    ).slides;
    const data = reply(shown);
    if (data instanceof Error) throw data;
    return { data, calls: [callOf(data)] };
  };
  const tally = new Tally({
    model: { chatJSON: chatJSON as never },
    signal: new AbortController().signal,
    onSpend: () => undefined,
  } as never);
  const pages: EditPage[] = Array.from({ length: o.pages ?? 2 }, (_, i) => {
    const env = ENV(i + 2);
    return { i, page: i + 2, env, built: assemble(env) };
  });
  const run = () =>
    editDeck({
      tally,
      signal: new AbortController().signal,
      tier: "casual",
      model: "claude-sonnet-5.5",
      pages,
      assemble: (_p, env) => assemble(env),
      ...(o.budget ? { budget: () => o.budget! } : {}),
      deadline: o.deadline ?? Date.now() + 600_000,
    });
  return { asked, pages, run };
}

/** The editor's tightening: the stock follow-on cut to a plain one, everything else as given. */
const tighten = (t: string) =>
  t === "It is worth noting that this plays a pivotal role in the landscape."
    ? "Most cuts were in heat pump plants across Europe."
    : t;

describe("the editor's words: the deck's text pieces only, spliced back one for one", () => {
  it("reads the title's pieces and the body's, tokens kept, never the markup", () => {
    expect(wordsOf(ENV(2))).toEqual([
      "Job cuts",
      "follow the downturn",
      "in Europe",
      "Jobs",
      `Manufacturers cut nearly {${JOBS}} jobs in 2024.`,
      "It is worth noting that this plays a pivotal role in the landscape.",
    ]);
    const msgs = editMessages([{ i: 0, page: 2, env: ENV(2), built: assemble(ENV(2)) }]);
    expect(msgs[0]!.content).toContain(editPrompt());
    // The noun after a token is kept (defect 1 must not come back through the editor).
    expect(editPrompt()).toContain('"{A1:n2} jobs" keeps "jobs"');
    expect(String(msgs[1]!.content)).not.toContain("ss-card");
  });

  it("splices the edit into the writer's markup: every tag, class and style as written", () => {
    const env = ENV(2);
    const out = withWords(env, wordsOf(env).map(tighten))!;
    expect(out.html.replace(/>[^<]*</g, "><")).toBe(env.html.replace(/>[^<]*</g, "><"));
    expect(out.html).toContain("Most cuts were in heat pump plants across Europe.");
    expect(out.title).toBe(env.title);
    expect(withWords(env, ["one"])).toBeNull();
  });

  it.each([
    ["a token dropped", `Manufacturers cut nearly jobs in 2024.`, "tokens"],
    ["a token changed", `Manufacturers cut nearly {${GW}} jobs in 2024.`, "tokens"],
    ["a year changed", `Manufacturers cut nearly {${JOBS}} jobs in 2025.`, "numbers"],
    ["a figure typed", `Manufacturers cut nearly {${JOBS}} jobs (3,000) in 2024.`, "numbers"],
    [
      "more than a tenth longer",
      `Manufacturers across the whole European market cut nearly {${JOBS}} jobs in 2024.`,
      "longer",
    ],
    ["under half", `Cut {${JOBS}} in 2024.`, "shorter"],
    ["a tag", `Manufacturers cut <b>nearly</b> {${JOBS}} jobs in 2024.`, "tags"],
    ["emptied", "", "empty"],
  ])("a piece is turned back for %s", (_, now, why) => {
    expect(pieceProblem(`Manufacturers cut nearly {${JOBS}} jobs in 2024.`, now)).toBe(why);
  });

  it("a piece that holds: shorter, same tokens and numbers", () => {
    expect(
      pieceProblem(
        `Manufacturers cut nearly {${JOBS}} jobs in 2024.`,
        `Makers cut nearly {${JOBS}} jobs in 2024.`
      )
    ).toBeNull();
    // A year moved within its sentence, its punctuation changed with it: the same numbers.
    expect(
      pieceProblem(
        `Manufacturers cut nearly {${JOBS}} jobs in 2024.`,
        `In 2024, makers cut nearly {${JOBS}} jobs.`
      )
    ).toBeNull();
    // A short piece has a few characters of slack ("Market size" → "Market sizes").
    expect(pieceProblem("Jobs", "Job cuts")).toBeNull();
  });
});

describe("editDeck", () => {
  it("keeps each slide's edit that holds; a slide that breaks a rule keeps its writer's words, the others keep theirs", async () => {
    const h = harness((slides) => ({
      slides: slides.map((s) => ({
        n: s.n,
        // Slide 3's editor drops its token: turned back.
        texts:
          s.n === 3
            ? s.texts.map((t) => tighten(t).replace(/\{[^{}]*\}/, "many"))
            : s.texts.map(tighten),
      })),
    }));
    const { kept, record } = await h.run();
    expect(h.asked).toHaveLength(1);
    expect(kept.map((k) => k.p.page)).toEqual([2]);
    expect(kept[0]!.env.html).toContain("Most cuts were in heat pump plants across Europe.");
    expect(kept[0]!.built.refs).toEqual(h.pages[0]!.built.refs);
    expect(record).toMatchObject({
      ran: true,
      pages: [
        { page: 2, kept: true, changed: 1 },
        { page: 3, kept: false, why: "tokens", changed: 2 },
      ],
    });
  });

  it("turns back a slide whose edit assembles worse (a new finding code proves: a typed source line)", async () => {
    const h = harness((slides) => ({
      slides: slides.map((s) => ({
        n: s.n,
        texts: s.texts.map((t) =>
          t.startsWith("It is worth") ? "Source: Agency report on job cuts in Europe." : t
        ),
      })),
    }));
    const { kept, record } = await h.run();
    expect(kept).toEqual([]);
    expect(record.pages.every((p) => p.why === "code's findings")).toBe(true);
  });

  it("keeps an edit that only adds a hint (talk about the deck): the reviewer reads hints, they never turn an edit back (G1)", async () => {
    const h = harness((slides) => ({
      slides: slides.map((s) => ({
        n: s.n,
        texts: s.texts.map((t) =>
          t.startsWith("It is worth")
            ? // No negation added (28 Nov: an added "not" turns an edit back as a changed argument).
              "The prior slide's baseline sets the scale for this figure."
            : t
        ),
      })),
    }));
    const { kept } = await h.run();
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((k) => k.built.failures.every((f) => f.soft === "hint"))).toBe(true);
  });

  it("a reply missing a slide, or with a piece too many, keeps those slides as written", async () => {
    const h = harness((slides) => ({
      slides: [{ n: slides[0]!.n, texts: [...slides[0]!.texts, "extra"] }],
    }));
    const { kept, record } = await h.run();
    expect(kept).toEqual([]);
    expect(record.pages.map((p) => p.why)).toEqual(["count", "missing"]);
  });

  it("off on the tier: no call, the writer's words", async () => {
    setSnapshot({
      version: 99,
      values: new Map<string, unknown>([["setting:slides.edit.casual", 0]]),
      hashes: new Map([["setting:slides.edit.casual", "off"]]),
    });
    try {
      const h = harness(() => {
        throw new Error("no call");
      });
      const { kept, record } = await h.run();
      expect(h.asked).toHaveLength(0);
      expect(kept).toEqual([]);
      expect(record.skipped).toBe("off");
    } finally {
      setSnapshot(EMPTY_SNAPSHOT);
    }
  });

  it("skipped when its worst case would pass the job's cap, or the look's deadline is near", async () => {
    const poor = harness(() => ({ slides: [] }), { budget: { spentUsd: 1.99, limitUsd: 2 } });
    expect((await poor.run()).record.skipped).toBe("cost");
    expect(poor.asked).toHaveLength(0);
    const late = harness(() => ({ slides: [] }), { deadline: Date.now() + 30_000 });
    expect((await late.run()).record.skipped).toBe("time");
    expect(late.asked).toHaveLength(0);
  });

  it("a failed call or an unreadable reply ships the writer's pages", async () => {
    const down = harness(() => new Error("host down"));
    expect(await down.run()).toMatchObject({ kept: [], record: { ran: false, skipped: "reply" } });
    const junk = harness(() => ({ nope: true }));
    expect((await junk.run()).record.skipped).toBe("reply");
  });

  it("a long deck is edited in several calls at once", async () => {
    const h = harness(
      (slides) => ({ slides: slides.map((s) => ({ n: s.n, texts: s.texts.map(tighten) })) }),
      {
        pages: 20,
      }
    );
    const { kept } = await h.run();
    expect(h.asked).toHaveLength(2);
    expect(kept).toHaveLength(20);
  });
});

describe("money", () => {
  it("the editor is in the derived cost, and a 10-slide deck still sits under the Bench caps", () => {
    const usd = derivedSimpleSlidesUsd(10, "casual");
    expect(usd).toBeLessThan(2.0);
    expect(derivedSimpleSlidesUsd(10, "serious")).toBeLessThan(3.0);
  });
});
