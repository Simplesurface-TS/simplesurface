// The deck checks of the decks set (C0, 3 Nov): `card`, `open_offers_max` and `deck_in_place`, over fixture rows shaped
// the way the product stores them (an offer's `detail.outline`, `detail.hints.edit`, `detail.signOff`; a done slides
// job's `resultDocumentId`). Each check has a passing case and the failing case the before-run is expected to show.
import { describe, expect, it } from "vitest";
import type { BenchExpectation, DeckOutlineRow } from "@simplesurface/shared";
import {
  grade,
  type GradeCard,
  type GradeDeckJob,
  type GradeInput,
  type GradeThread,
} from "../grade.js";
import { cardOf } from "../load.js";
import { input, jobFile, reportOf } from "./fixtures.js";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return r.checks.find((c) => c.type === e.type)!;
};

const row = (n: number, over: Partial<DeckOutlineRow> = {}): DeckOutlineRow => ({
  id: `r${n}`,
  title: `Slide ${n + 1} point`,
  from: { answers: [1] },
  fromLabel: "From: answer 1",
  ...over,
});

const outlineCard = (
  id: string,
  rows: DeckOutlineRow[],
  over: Partial<GradeCard> = {}
): GradeCard => ({
  id,
  format: "pptx",
  status: "open",
  createdAt: "2026-11-03T10:00:00.000Z",
  title: "The Indian corporate law firm market",
  outline: rows,
  edit: null,
  signOffCapUsd: null,
  answersBefore: 1,
  ...over,
});

const changeCard = (
  id: string,
  changes: { kind: string | null; slide: number; change?: string }[],
  over: Partial<GradeCard> = {},
  title: string | null = null
): GradeCard => ({
  id,
  format: "pptx",
  status: "open",
  createdAt: "2026-11-03T10:05:00.000Z",
  title: null,
  outline: null,
  edit: {
    fileId: DECK,
    changes: changes.map((c) => ({ kind: c.kind, slide: c.slide, change: c.change ?? "" })),
    title,
  },
  signOffCapUsd: null,
  answersBefore: 2,
  ...over,
});

const DECK = "00000000-0000-4000-8000-0000000000d5";
const rows5 = [1, 2, 3, 4, 5].map((n) => row(n));

const withThread = (t: Partial<GradeThread>, over: Partial<GradeInput> = {}): GradeInput =>
  input({
    thread: { cards: [], decks: [], workspaceDecks: [], answers: 1, ...t },
    ...over,
  });

/** The turn showed this card (the answer's file_offer segment names it). */
const shown = (...ids: string[]): Partial<GradeInput> => ({ offersOnTurn: ids });

describe("card", () => {
  it("passes an outline card with five rows, none flagged", () => {
    const c = outlineCard("aaaaaaaa-1", rows5);
    const r = one(withThread({ cards: [c] }, shown(c.id)), {
      type: "card",
      kind: "outline",
      rows: { min: 5, max: 5 },
      flagged: { max: 0 },
    });
    expect(r).toMatchObject({ pass: true });
    expect(r.detail).toContain("5 rows, 0 flagged");
  });

  it("fails rows that wait on material (the stress test's dead end) and a wrong row count", () => {
    const flagged = rows5.map((r, i) =>
      i < 2 ? { ...r, flag: "Nothing to draw on yet: remove it, or ask Moe to write it." } : r
    );
    const c = outlineCard("aaaaaaaa-2", flagged);
    const i = withThread({ cards: [c] }, shown(c.id));
    expect(one(i, { type: "card", flagged: { max: 0 } })).toMatchObject({
      pass: false,
      detail: expect.stringContaining("2 of 5 rows flagged"),
    });
    expect(one(i, { type: "card", rows: { min: 6 } })).toMatchObject({
      pass: false,
      detail: expect.stringContaining("5 rows, at least 6 wanted"),
    });
    expect(one(i, { type: "card", rows: { max: 4 } }).pass).toBe(false);
  });

  it("tells an outline card from a change card", () => {
    const o = outlineCard("aaaaaaaa-3", rows5);
    const c = changeCard("aaaaaaaa-4", [{ kind: "add", slide: 6 }]);
    expect(
      one(withThread({ cards: [o] }, shown(o.id)), { type: "card", kind: "change" })
    ).toMatchObject({
      pass: false,
      detail: expect.stringContaining("it is an outline card, not a change card"),
    });
    expect(
      one(withThread({ cards: [c] }, shown(c.id)), { type: "card", kind: "change" }).pass
    ).toBe(true);
    expect(
      one(withThread({ cards: [c] }, shown(c.id)), { type: "card", kind: "outline" }).pass
    ).toBe(false);
  });

  it("reads the changes: kinds (a missing kind is a change), slides and the title", () => {
    const c = changeCard(
      "aaaaaaaa-5",
      [
        { kind: null, slide: 2 },
        { kind: "change", slide: 3 },
      ],
      {},
      "Law firms 2027"
    );
    const i = withThread({ cards: [c] }, shown(c.id));
    expect(
      one(i, { type: "card", changes: ["change", "change"], slides: [3, 2], title: true }).pass
    ).toBe(true);
    expect(one(i, { type: "card", changes: ["add"] })).toMatchObject({ pass: false });
    expect(one(i, { type: "card", slides: [2] }).pass).toBe(false);
    const noTitle = changeCard("aaaaaaaa-6", [{ kind: "remove", slide: 3 }]);
    expect(
      one(withThread({ cards: [noTitle] }, shown(noTitle.id)), { type: "card", title: true })
    ).toMatchObject({ pass: false, detail: expect.stringContaining("no title") });
    // A removal on slide 3 only.
    expect(
      one(withThread({ cards: [noTitle] }, shown(noTitle.id)), {
        type: "card",
        kind: "change",
        changes: ["remove"],
        slides: [3],
      }).pass
    ).toBe(true);
  });

  it("an outline card's title is the deck title", () => {
    const c = outlineCard("aaaaaaaa-7", rows5, { title: "  " });
    expect(one(withThread({ cards: [c] }, shown(c.id)), { type: "card", title: true }).pass).toBe(
      false
    );
  });

  it("answers: the rows draw on exactly these answers (D7: 1 and 3, never the offer-only turn's 2)", () => {
    const ok = outlineCard("aaaaaaaa-8", [
      row(1, { from: { answers: [1] } }),
      row(2, { from: { answers: [3] } }),
      row(3, { from: { answers: [1, 3] } }),
    ]);
    expect(
      one(withThread({ cards: [ok] }, shown(ok.id)), { type: "card", answers: [1, 3] }).pass
    ).toBe(true);
    const two = outlineCard("aaaaaaaa-9", [
      row(1, { from: { answers: [1] } }),
      row(2, { from: { answers: [2, 3] } }),
    ]);
    expect(
      one(withThread({ cards: [two] }, shown(two.id)), { type: "card", answers: [1, 3] })
    ).toMatchObject({ pass: false, detail: expect.stringContaining("answers [1, 2, 3]") });
    // Both must appear, not only stay inside the set.
    const only1 = outlineCard("aaaaaaaa-10", [row(1, { from: { answers: [1] } })]);
    expect(
      one(withThread({ cards: [only1] }, shown(only1.id)), { type: "card", answers: [1, 3] }).pass
    ).toBe(false);
  });

  describe("resolves", () => {
    it("fails a row that names answer 9 in a chat of 5 answers, and passes with the 5", () => {
      const bad = outlineCard("bbbbbbbb-1", [row(1, { from: { answers: [9] } }), row(2)], {
        answersBefore: 5,
      });
      const r = one(withThread({ cards: [bad], answers: 5 }, shown(bad.id)), {
        type: "card",
        resolves: true,
      });
      expect(r.pass).toBe(false);
      expect(r.detail).toContain("row 1 names answer 9, the chat had 5 answers");
      const good = outlineCard("bbbbbbbb-2", [row(1, { from: { answers: [5] } })], {
        answersBefore: 5,
      });
      expect(
        one(withThread({ cards: [good], answers: 5 }, shown(good.id)), {
          type: "card",
          resolves: true,
        }).pass
      ).toBe(true);
    });

    it("counts the answers the chat held when the card was made, not the turn's own answer after it", () => {
      // The card was made with 3 answers in the chat; the offer-only line that showed it is answer 4 afterwards.
      const c = outlineCard("bbbbbbbb-3", [row(1, { from: { answers: [4] } })], {
        answersBefore: 3,
      });
      expect(
        one(withThread({ cards: [c], answers: 4 }, shown(c.id)), { type: "card", resolves: true })
          .pass
      ).toBe(false);
    });

    it("checks simpledoc part titles against the thread's simpledoc, numbering and case aside", () => {
      const report = reportOf(
        "# Law firms\n\n## 1. Market size\n\nText.\n\n## 2. Players\n\nText.\n"
      );
      const ok = outlineCard("bbbbbbbb-4", [
        row(1, { from: { parts: ["market size"] } }),
        row(2, { from: { parts: ["2 · Players"] } }),
      ]);
      expect(
        one(withThread({ cards: [ok] }, { ...shown(ok.id), report }), {
          type: "card",
          resolves: true,
        }).pass
      ).toBe(true);
      const missing = outlineCard("bbbbbbbb-5", [row(1, { from: { parts: ["Regulation"] } })]);
      const r = one(withThread({ cards: [missing] }, { ...shown(missing.id), report }), {
        type: "card",
        resolves: true,
      });
      expect(r).toMatchObject({ pass: false });
      expect(r.detail).toContain("which the simpledoc does not have");
      // No simpledoc at all: a named part cannot resolve.
      expect(
        one(withThread({ cards: [missing] }, shown(missing.id)), { type: "card", resolves: true })
          .detail
      ).toContain("the chat has no simpledoc");
    });

    it("a change card must name a slides file of the workspace", () => {
      const c = changeCard("bbbbbbbb-6", [{ kind: "add", slide: 6 }], {
        edit: {
          fileId: `document://${DECK}`,
          changes: [{ kind: "add", slide: 6, change: "x" }],
          title: null,
        },
      });
      expect(
        one(withThread({ cards: [c], workspaceDecks: [DECK] }, shown(c.id)), {
          type: "card",
          resolves: true,
        }).pass
      ).toBe(true);
      const r = one(withThread({ cards: [c], workspaceDecks: [] }, shown(c.id)), {
        type: "card",
        resolves: true,
      });
      expect(r).toMatchObject({ pass: false });
      expect(r.detail).toContain("no slides file of the workspace");
    });
  });

  it("signOff: the offer carries a cap", () => {
    const withCap = outlineCard("cccccccc-1", rows5, { signOffCapUsd: 6.5 });
    const without = outlineCard("cccccccc-2", rows5);
    expect(
      one(withThread({ cards: [withCap] }, shown(withCap.id)), { type: "card", signOff: true })
    ).toMatchObject({ pass: true, detail: expect.stringContaining("sign-off $6.5000") });
    expect(
      one(withThread({ cards: [without] }, shown(without.id)), { type: "card", signOff: true })
    ).toMatchObject({ pass: false, detail: expect.stringContaining("no sign-off cap") });
  });

  it("reads the newest card of the turn, else the newest card still open, and fails with none", () => {
    const older = outlineCard("dddddddd-1", rows5, { status: "started" });
    const newer = outlineCard("dddddddd-2", rows5.slice(0, 3));
    // The turn showed `newer`.
    expect(
      one(withThread({ cards: [older, newer] }, shown(newer.id)), {
        type: "card",
        rows: { min: 3, max: 3 },
      }).pass
    ).toBe(true);
    // The turn showed nothing: the open card is read, and the detail says it is from before.
    const r = one(withThread({ cards: [older, newer] }), {
      type: "card",
      rows: { min: 3, max: 3 },
    });
    expect(r.pass).toBe(true);
    expect(r.detail).toContain("none shown this turn");
    // Nothing shown and nothing open.
    expect(one(withThread({ cards: [older] }), { type: "card" })).toMatchObject({
      pass: false,
      detail: expect.stringContaining("none is open"),
    });
    // A card started from an earlier turn is not "shown" by that turn.
    expect(one(withThread({ cards: [older] }), { type: "card", kind: "outline" }).pass).toBe(false);
  });

  it("fails plainly when the thread's rows were not read", () => {
    expect(one(input(), { type: "card" })).toMatchObject({
      pass: false,
      detail: "the thread's offers were not read",
    });
  });
});

describe("open_offers_max", () => {
  const a = outlineCard("eeeeeeee-1", rows5);
  const b = outlineCard("eeeeeeee-2", rows5, { createdAt: "2026-11-03T10:01:00.000Z" });

  it("fails two cards open (Moe re-offered and the first was never closed) and passes one", () => {
    expect(one(withThread({ cards: [a, b] }), { type: "open_offers_max", n: 1 })).toMatchObject({
      pass: false,
      detail: expect.stringContaining("2 cards open"),
    });
    expect(
      one(withThread({ cards: [{ ...a, status: "replaced" }, b] }), {
        type: "open_offers_max",
        n: 1,
      }).pass
    ).toBe(true);
    // A started card is not open.
    expect(
      one(withThread({ cards: [{ ...a, status: "started" }, b] }), {
        type: "open_offers_max",
        n: 1,
      }).pass
    ).toBe(true);
  });

  it("identical: a replacement carrying the same rows passes, different rows fail", () => {
    expect(
      one(withThread({ cards: [{ ...a, status: "replaced" }, b] }), {
        type: "open_offers_max",
        n: 1,
        identical: true,
      }).pass
    ).toBe(true);
    const other = outlineCard("eeeeeeee-3", [...rows5, row(6)]);
    expect(
      one(withThread({ cards: [{ ...a, status: "replaced" }, other] }), {
        type: "open_offers_max",
        n: 1,
        identical: true,
      })
    ).toMatchObject({
      pass: false,
      detail: expect.stringContaining("do not all carry the same rows"),
    });
  });

  it("n 0 with no card passes; unread thread fails", () => {
    expect(one(withThread({ cards: [] }), { type: "open_offers_max", n: 0 }).pass).toBe(true);
    expect(one(input(), { type: "open_offers_max", n: 1 }).pass).toBe(false);
  });
});

describe("deck_in_place", () => {
  const first: GradeDeckJob = {
    id: "job-1",
    offerId: "offer-1",
    resultDocumentId: DECK,
    made: 5,
    createdAt: "2026-11-03T10:00:00.000Z",
  };
  const edit: GradeDeckJob = {
    id: "job-2",
    offerId: "offer-2",
    resultDocumentId: DECK,
    made: null,
    createdAt: "2026-11-03T10:10:00.000Z",
  };
  const cards = [
    outlineCard("offer-1", rows5, { status: "started" }),
    changeCard("offer-2", [{ kind: "add", slide: 6 }], { status: "started" }),
  ];
  const turn = (slides: number | null) => ({
    files: [jobFile("pptx", { id: "job-2", slides })],
  });

  it("passes a change written over the same file, one slides file in the workspace, one slide more", () => {
    const r = one(withThread({ cards, decks: [first, edit], workspaceDecks: [DECK] }, turn(6)), {
      type: "deck_in_place",
      slidesDelta: 1,
    });
    expect(r).toMatchObject({ pass: true });
    expect(r.detail).toContain("6 slides");
  });

  it("fails a change that made a new file (the deck was rebuilt) and a workspace with two decks", () => {
    const rebuilt = { ...edit, resultDocumentId: "00000000-0000-4000-8000-0000000000d6" };
    const r = one(
      withThread(
        {
          cards,
          decks: [first, rebuilt],
          workspaceDecks: [DECK, "00000000-0000-4000-8000-0000000000d6"],
        },
        turn(6)
      ),
      { type: "deck_in_place" }
    );
    expect(r.pass).toBe(false);
    expect(r.detail).toContain("not a file made earlier");
    expect(r.detail).toContain("the workspace holds 2 slides files, one wanted");
  });

  it("fails a slide count that is not the earlier deck's plus the delta, and an unrecorded one", () => {
    const base = { cards, decks: [first, edit], workspaceDecks: [DECK] };
    expect(one(withThread(base, turn(5)), { type: "deck_in_place", slidesDelta: 1 })).toMatchObject(
      { pass: false, detail: expect.stringContaining("5 slides after 5, 6 wanted") }
    );
    expect(one(withThread(base, turn(4)), { type: "deck_in_place", slidesDelta: -1 }).pass).toBe(
      true
    );
    expect(
      one(withThread(base, turn(null)), { type: "deck_in_place", slidesDelta: 1 }).detail
    ).toContain("the slide count was not recorded");
  });

  it("fails when only a new deck was made, or no deck", () => {
    expect(
      one(withThread({ cards, decks: [first], workspaceDecks: [DECK] }), { type: "deck_in_place" })
        .detail
    ).toContain("an earlier deck and a change are both needed");
    const twoNew = [first, { ...first, id: "job-3", offerId: "offer-1" }];
    expect(
      one(withThread({ cards, decks: twoNew, workspaceDecks: [DECK] }), { type: "deck_in_place" })
        .detail
    ).toContain("a new deck, not a change");
    expect(one(input(), { type: "deck_in_place" }).pass).toBe(false);
  });
});

describe("cardOf", () => {
  const at = new Date("2026-11-03T10:00:00.000Z");

  it("reads the stored outline, sign-off, title and the answers before the card", () => {
    const c = cardOf(
      {
        id: "o1",
        format: "pptx",
        status: "open",
        createdAt: at,
        detail: {
          title: "Deck",
          outline: rows5,
          signOff: { capUsd: 6.5, estimateUsd: 4.1, slides: 40 },
        },
      },
      3
    );
    expect(c).toMatchObject({
      id: "o1",
      status: "open",
      title: "Deck",
      signOffCapUsd: 6.5,
      answersBefore: 3,
      edit: null,
    });
    expect(c.outline).toHaveLength(5);
  });

  it("reads a change card, and the one-slide shape an older card stored", () => {
    const now = cardOf(
      {
        id: "o2",
        format: "pptx",
        status: "started",
        createdAt: at,
        detail: {
          hints: {
            edit: {
              fileId: DECK,
              changes: [
                { kind: "add", slide: 4, change: "top players" },
                { slide: 2, change: "shorter" },
              ],
              title: "T",
            },
          },
        },
      },
      null
    );
    expect(now.edit).toEqual({
      fileId: DECK,
      changes: [
        { kind: "add", slide: 4, change: "top players" },
        { kind: null, slide: 2, change: "shorter" },
      ],
      title: "T",
    });
    expect(now.outline).toBeNull();
    const old = cardOf(
      {
        id: "o3",
        format: "pptx",
        status: "open",
        createdAt: at,
        detail: { hints: { edit: { fileId: DECK, slide: 3, change: "fix" } } },
      },
      null
    );
    expect(old.edit?.changes).toEqual([{ kind: null, slide: 3, change: "fix" }]);
    expect(old.answersBefore).toBeNull();
  });

  it("an offer from a report (no outline, no edit) is neither kind", () => {
    const c = cardOf(
      { id: "o4", format: "docx", status: "open", createdAt: at, detail: { documentTitle: "R" } },
      null
    );
    expect(c).toMatchObject({ outline: null, edit: null, signOffCapUsd: null, title: null });
  });
});
