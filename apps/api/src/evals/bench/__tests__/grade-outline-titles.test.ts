// The outline titles judge (Phase 1, S7): the input is the card's rows and thesis, never the chat; the stage is read from
// the research the chat held; a failed call is not graded; the scores are stored on the check row. Built from a fake
// model call (no real model is called).
import { describe, expect, it, vi } from "vitest";
import { BenchExpectationSchema, turnOutcome, type DeckOutlineRow } from "@simplesurface/shared";
import type { BenchExpectation } from "@simplesurface/shared";
import { cardOf } from "../load.js";
import { grade, type GradeCard, type GradeInput } from "../grade.js";
import { extrasFor, judgeOutlineTitles, outlineStage, outlineText } from "../judge.js";
import type { Database } from "../../../db/index.js";
import { input } from "./fixtures.js";

const row = (n: number, over: Partial<DeckOutlineRow> = {}): DeckOutlineRow => ({
  id: `r${n}`,
  title: `Slide ${n} point`,
  from: { answers: [1] },
  fromLabel: "From: answer 1",
  ...over,
});

const rows: DeckOutlineRow[] = [
  row(1, {
    title: "Cold chain is a USD 12 billion market growing 14% a year",
    message: "magnitude",
    material: { figures: 4, tables: 1, series: 1 },
  }),
  row(2, {
    title: "Market overview",
    fromLabel: "From: answer 2",
    note: "The title names no figure.",
  }),
  row(3, {
    title: "Three players hold 40% of capacity",
    message: "ranking",
    flag: "nothing to draw on",
  }),
];

const card = (over: Partial<GradeCard> = {}): GradeCard => ({
  id: "offer-1",
  format: "pptx",
  status: "open",
  createdAt: "2026-11-07T10:00:00.000Z",
  title: "Indian cold chain",
  outline: rows,
  thesis: "Cold chain is the capacity bottleneck holding back Indian food exports",
  edit: null,
  signOffCapUsd: null,
  answersBefore: 0,
  ...over,
});

const withCard = (c: GradeCard, over: Partial<GradeInput> = {}): GradeInput =>
  input({
    thread: { cards: [c], decks: [], workspaceDecks: [], answers: 0 },
    offersOnTurn: [c.id],
    ...over,
  });

const CHAT = "CHAT-ONLY-TEXT-the-analyst-asked-about-tea";
const good = {
  data: {
    rows: [
      { row: 1, score: 1, why: "One topic label.", quote: "Market overview" },
      { row: 2, score: 2, why: "The thesis states it.", quote: "capacity bottleneck" },
    ],
  },
  calls: [{ usd: 0.0018 }],
};
const exp: BenchExpectation = { type: "outline_titles_judge" };
const checkOf = (i: GradeInput, e: BenchExpectation = exp) =>
  grade(i, [e]).checks.find((c) => c.type === "outline_titles_judge")!;

describe("the outline titles judge", () => {
  it("is a valid expectation with optional minimums on rows 1 and 2 only", () => {
    expect(BenchExpectationSchema.parse(exp)).toEqual(exp);
    expect(BenchExpectationSchema.safeParse({ ...exp, min: { r1: 2, r2: 1 } }).success).toBe(true);
    expect(BenchExpectationSchema.safeParse({ ...exp, min: { r4: 1 } }).success).toBe(false);
  });

  it("reads the card: thesis, titles, message word and material summary, with the stage", () => {
    const text = outlineText(card(), "hypotheses");
    expect(text).toContain("Stage: hypotheses");
    expect(text).toContain("Thesis: Cold chain is the capacity bottleneck");
    expect(text).toContain("magnitude");
    expect(text).toContain("4 figures, 1 table, 1 series");
    expect(text).toContain("(not recorded)");
    expect(text).toContain("The title names no figure.");
    expect(text).toContain("HELD: nothing to draw on");
    expect(outlineText(card({ thesis: null }), "findings")).toContain("Thesis: (none)");
  });

  it("takes the stage from the research the chat held when the card was made", () => {
    expect(outlineStage(card({ answersBefore: 0 }), 3)).toBe("hypotheses");
    expect(outlineStage(card({ answersBefore: 2 }), 0)).toBe("findings");
    expect(outlineStage(card({ answersBefore: null }), 1)).toBe("findings");
    expect(outlineStage(card({ answersBefore: null }), 0)).toBe("hypotheses");
  });

  it("sends the card's rows and thesis, not the chat text", async () => {
    const call = vi.fn().mockResolvedValue(good);
    const db = {} as Database; // any read of the conversation would throw
    const i = withCard(card(), { threadText: CHAT });
    const extras = await extrasFor(db, { runId: "r", roundId: "q", input: i }, [exp], call);
    const sent = call.mock.calls[0]![0] as { messages: { role: string; content: string }[] };
    const all = sent.messages.map((m) => m.content).join("\n");
    expect(all).toContain("Market overview");
    expect(all).toContain("capacity bottleneck");
    expect(all).toContain("Stage: hypotheses");
    expect(all).not.toContain(CHAT);
    expect(all).not.toContain("Analyst:");
    expect(sent.messages[0]!.content).toContain("Hypotheses:");
    expect(sent.messages[0]!.content).toContain("Findings:");
    expect(extras.outlineJudged).toMatchObject({
      cardId: "offer-1",
      stage: "hypotheses",
      usd: 0.0018,
    });
    expect(extras.judged).toBeUndefined();
    expect(extras.titlesJudged).toBeUndefined();
  });

  it("judges as findings once the chat held research", async () => {
    const call = vi.fn().mockResolvedValue(good);
    const i = withCard(card({ answersBefore: 2 }));
    const extras = await extrasFor(
      {} as Database,
      { runId: "r", roundId: "q", input: i },
      [exp],
      call
    );
    expect(extras.outlineJudged?.stage).toBe("findings");
    expect(
      (call.mock.calls[0]![0] as { messages: { content: string }[] }).messages[1]!.content
    ).toContain("Stage: findings");
  });

  it("uses the same model as the deck titles judge", async () => {
    const call = vi.fn().mockResolvedValue(good);
    await judgeOutlineTitles(card(), "hypotheses", call);
    const deckCall = vi.fn().mockResolvedValue(good);
    const { judgeDeckTitles } = await import("../judge.js");
    await judgeDeckTitles("job", { cover: null, reader: null, slides: [] }, deckCall);
    expect((call.mock.calls[0]![0] as { model: string }).model).toBe(
      (deckCall.mock.calls[0]![0] as { model: string }).model
    );
  });

  it("stores the scores on the check row; a min above the score fails it", () => {
    const v = {
      cardId: "offer-1",
      stage: "hypotheses" as const,
      usd: 0.0018,
      scores: good.data.rows as never,
    };
    const i = withCard(card(), { outlineJudged: v });
    const r = checkOf(i);
    expect(r).toMatchObject({ pass: true, usd: 0.0018 });
    expect(r.scores).toEqual(good.data.rows);
    expect(r.detail).toContain("read as hypotheses");
    expect(r.detail).toContain("row 1: 1/2");
    expect(r).not.toHaveProperty("ungraded");
    const strict = checkOf(i, { type: "outline_titles_judge", min: { r1: 2 } });
    expect(strict).toMatchObject({ pass: false });
    expect(strict.detail).toContain("row 1 scored 1, needs 2");
    expect(turnOutcome(grade(i, [{ type: "outline_titles_judge", min: { r1: 2 } }]).checks)).toBe(
      "failed"
    );
  });

  it("a failed call, or a reply without a 0-2 score, is ungraded and keeps its cost", async () => {
    const broken = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("host down"), { calls: [{ usd: 0.0004 }] }));
    const a = await judgeOutlineTitles(card(), "hypotheses", broken);
    expect(a).toMatchObject({ cardId: "offer-1", ungraded: true, scores: [], usd: 0.0004 });
    const partial = vi.fn().mockResolvedValue({
      data: {
        rows: [
          { row: 1, score: 2, why: "", quote: "" },
          { row: 2, score: 3 },
        ],
      },
      calls: [{ usd: 0.001 }],
    });
    const b = await judgeOutlineTitles(card(), "hypotheses", partial);
    expect(b).toMatchObject({ ungraded: true, usd: 0.001 });
    const r = checkOf(withCard(card(), { outlineJudged: a }));
    expect(r).toMatchObject({ pass: false, ungraded: true, usd: 0.0004 });
    expect(r).not.toHaveProperty("scores");
    expect(turnOutcome(grade(withCard(card(), { outlineJudged: a }), [exp]).checks)).toBe(
      "not_graded"
    );
  });

  it("is ungraded, not failed, when there is no card, no rows, unread rows, or no judge run", async () => {
    expect(checkOf(input())).toMatchObject({ pass: false, ungraded: true });
    expect(checkOf(withCard(card({ outline: null })))).toMatchObject({ ungraded: true });
    expect(checkOf(withCard(card({ rowsUnread: true })))).toMatchObject({ ungraded: true });
    expect(checkOf(withCard(card()))).toMatchObject({ ungraded: true });
    // A verdict about another card is not this card's.
    const other = {
      cardId: "offer-2",
      stage: "hypotheses" as const,
      usd: 0,
      scores: good.data.rows as never,
    };
    expect(checkOf(withCard(card(), { outlineJudged: other }))).toMatchObject({ ungraded: true });
    // Nothing to read, so no call.
    const call = vi.fn();
    const out = await extrasFor(
      {} as Database,
      { runId: "r", roundId: "q", input: withCard(card({ outline: null })) },
      [exp],
      call
    );
    expect(out).toEqual({});
    expect(call).not.toHaveBeenCalled();
  });

  it("does not call the model when no row asks for it", async () => {
    const call = vi.fn();
    const out = await extrasFor(
      {} as Database,
      { runId: "r", roundId: "q", input: withCard(card()) },
      [],
      call
    );
    expect(out).toEqual({});
    expect(call).not.toHaveBeenCalled();
  });

  it("the stored offer's thesis reaches the card (hints.thesis)", () => {
    const made = (hints: unknown) =>
      cardOf(
        {
          id: "o",
          format: "pptx",
          status: "open",
          createdAt: new Date("2026-11-07T10:00:00Z"),
          detail: { outline: rows, hints },
        },
        0
      );
    expect(made({ thesis: "The answer" }).thesis).toBe("The answer");
    expect(made({}).thesis).toBeNull();
    expect(made(undefined).thesis).toBeNull();
  });
});
