// The deck titles judge (Phase 0, slice D): the input is the plan's cover and headlines, never the chat; a failed call
// is not graded; the scores are stored on the check row. Built from a fake model call (no real model is called).
import { describe, expect, it, vi } from "vitest";
import { turnOutcome, type BenchExpectation } from "@simplesurface/shared";
import { titlesOf } from "../file-evidence.js";
import { grade } from "../grade.js";
import { extrasFor, judgeDeckTitles, titlesText } from "../judge.js";
import type { Database } from "../../../db/index.js";
import type { PlanFile } from "../../../slide-maker/types.js";
import { input, jobFile } from "./fixtures.js";

const slide = (headline: string, section: string, blocks: string[]) => ({
  section,
  summary: false,
  planned: { skeleton: "panel", blocks, headline, from: [] },
  slide: {},
});

const file = {
  plan: {
    version: 1,
    title: "Indian coffee, 2025",
    reader: "the category head",
    question: "Is coffee worth a second plant?",
    slides: [
      slide("Coffee is a {A1:n1} market growing {A1:n2} a year", "Market", ["column"]),
      slide("Market overview", "Market", ["points"]),
      slide("Two chains hold {A1:n3} of cafes", "Players", ["table"]),
      slide("Spend per head", "Players", ["kpi_tiles"]),
    ],
  },
  facts: {},
} as unknown as PlanFile;

const titles = titlesOf(file);
const CHAT = "CHAT-ONLY-TEXT-the-analyst-asked-about-tea";
const good = {
  data: {
    rows: [
      { row: 1, score: 1, why: "One topic label.", quote: "Market overview" },
      { row: 2, score: 2, why: "The subtitle says it.", quote: "second plant" },
    ],
  },
  calls: [{ usd: 0.0021 }],
};
const exp: BenchExpectation = { type: "deck_titles_judge" };
const deck = (over = {}) => jobFile("pptx", { titles, ...over });

describe("the deck titles judge", () => {
  it("reads the plan: cover, reader, and each headline with section, exhibit and figure-ref count", () => {
    expect(titles.cover).toEqual({
      title: "Indian coffee, 2025",
      subtitle: "Is coffee worth a second plant?",
    });
    expect(titles.slides.map((s) => [s.page, s.exhibit, s.refs])).toEqual([
      [2, "chart", 2],
      [3, "words", 0],
      [4, "table", 1],
      [5, "tiles", 0],
    ]);
    const text = titlesText(titles);
    expect(text).toContain("Coffee is a [figure] market growing [figure] a year");
    expect(text).toContain("the category head");
    expect(text).not.toContain("{A1");
  });

  it("reads the cover subtitle the renderer draws: thesis, else question, else none", () => {
    const withPlan = (over: object) =>
      titlesOf({ ...file, plan: { ...file.plan, ...over } } as unknown as PlanFile).cover?.subtitle;
    expect(withPlan({ thesis: "  Yes: build it.  " })).toBe("Yes: build it.");
    expect(withPlan({ thesis: "   " })).toBe("Is coffee worth a second plant?");
    expect(withPlan({})).toBe("Is coffee worth a second plant?");
    expect(withPlan({ question: null })).toBeNull();
    expect(withPlan({ question: "  ", thesis: undefined })).toBeNull();
  });

  it("sends the headlines and not the chat text", async () => {
    const call = vi.fn().mockResolvedValue(good);
    const db = {} as Database; // any read of the conversation would throw
    const files = [deck()];
    const extras = await extrasFor(
      db,
      { runId: "r", roundId: "q", input: input({ files, threadText: CHAT }) },
      [exp],
      call
    );
    const sent = call.mock.calls[0]![0] as { messages: { content: string }[]; model: string };
    const all = sent.messages.map((m) => m.content).join("\n");
    expect(all).toContain("Market overview");
    expect(all).toContain("Two chains hold [figure] of cafes");
    expect(all).not.toContain(CHAT);
    expect(all).not.toContain("Analyst:");
    expect(extras.titlesJudged).toMatchObject({ fileId: files[0]!.id, usd: 0.0021 });
    expect(extras.judged).toBeUndefined();
  });

  it("stores the scores on the check row; a min below the score fails it", () => {
    const v = { fileId: "job-pptx", usd: 0.0021, scores: good.data.rows as never };
    const r = grade(input({ files: [deck()], titlesJudged: v }), [exp]);
    const row = r.checks.find((c) => c.type === "deck_titles_judge")!;
    expect(row).toMatchObject({ pass: true, usd: 0.0021 });
    expect(row.scores).toEqual(good.data.rows);
    expect(row.detail).toContain("row 1: 1/2");
    expect(row).not.toHaveProperty("ungraded");
    const strict = grade(input({ files: [deck()], titlesJudged: v }), [
      { type: "deck_titles_judge", min: { r1: 2 } },
    ]);
    expect(strict.checks.find((c) => c.type === "deck_titles_judge")).toMatchObject({
      pass: false,
    });
    expect(strict.checks.find((c) => c.type === "deck_titles_judge")!.detail).toContain(
      "row 1 scored 1, needs 2"
    );
    expect(turnOutcome(strict.checks)).toBe("failed");
  });

  it("a failed call, or a reply without a 0-2 score, is ungraded and keeps its cost", async () => {
    const broken = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("host down"), { calls: [{ usd: 0.0004 }] }));
    const a = await judgeDeckTitles("job-pptx", titles, broken);
    expect(a).toMatchObject({ ungraded: true, scores: [], usd: 0.0004 });
    const partial = vi.fn().mockResolvedValue({
      data: {
        rows: [
          { row: 1, score: 2, why: "", quote: "" },
          { row: 2, score: 3 },
        ],
      },
      calls: [{ usd: 0.001 }],
    });
    const b = await judgeDeckTitles("job-pptx", titles, partial);
    expect(b).toMatchObject({ ungraded: true, usd: 0.001 });
    const r = grade(input({ files: [deck()], titlesJudged: a }), [exp]);
    expect(r.checks.find((c) => c.type === "deck_titles_judge")).toMatchObject({
      pass: false,
      ungraded: true,
      usd: 0.0004,
    });
    expect(r.checks.find((c) => c.type === "deck_titles_judge")).not.toHaveProperty("scores");
    expect(turnOutcome(r.checks)).toBe("not_graded");
  });

  it("is ungraded, not failed, when there is no deck, no plan, or no judge run", () => {
    expect(grade(input(), [exp]).checks.find((c) => c.type === "deck_titles_judge")).toMatchObject({
      pass: false,
      ungraded: true,
    });
    const noPlan = deck({ titles: null, readNote: "the file holds no slide plan" });
    const r = grade(input({ files: [noPlan] }), [exp]).checks.find(
      (c) => c.type === "deck_titles_judge"
    )!;
    expect(r).toMatchObject({ ungraded: true });
    expect(r.detail).toContain("no slide plan");
    expect(
      grade(input({ files: [deck()] }), [exp]).checks.find((c) => c.type === "deck_titles_judge")
    ).toMatchObject({ ungraded: true });
  });

  it("does not call the model when no row asks for it", async () => {
    const call = vi.fn();
    const out = await extrasFor(
      {} as Database,
      { runId: "r", roundId: "q", input: input({ files: [deck()] }) },
      [],
      call
    );
    expect(out).toEqual({});
    expect(call).not.toHaveBeenCalled();
  });
});
