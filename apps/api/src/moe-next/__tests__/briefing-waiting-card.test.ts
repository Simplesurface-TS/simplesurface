/**
 * Walk 5 Dec, N-B1 (staging run 3b944110): a researched card flagged slide 2 ("The ask"); "Ask Moe to write it" got the
 * material in the answer and no card, so Make slides stayed held. #1349's lines are a first outline's only. A card with a
 * waiting slide now says, in the briefing, that the turn writing it offers the card again before the answer; the
 * button's message is known to the server, and the notes for that turn name the card.
 */
import { describe, expect, it } from "vitest";
import { askWriteOf, askWriteText } from "@simplesurface/shared";
import {
  openFirstOutline,
  openOffersBlock,
  openWaitingCard,
  waitingCardNote,
  type BriefingInput,
} from "../briefing.js";
import { openOfferLine } from "../../routes/moe/briefing.js";

const ID = "00000000-0000-4000-8000-000000000009";
const row = (id: string, title: string, flag?: string) => ({
  id,
  title,
  from: {},
  fromLabel: "",
  ...(flag ? { flag } : {}),
});
const detail = (rows: ReturnType<typeof row>[], hints: Record<string, unknown> = {}) => ({
  documentTitle: "Ward round: the case for a second ward",
  outline: rows,
  hints,
});
const input = (d: unknown): BriefingInput =>
  ({
    files: [],
    report: null,
    lastAddedTo: null,
    lastFiledAt: null,
    openOffers: [openOfferLine({ id: ID, format: "pptx", detail: d })],
  }) as unknown as BriefingInput;

const WAITING = [
  row("r1", "The ask", "Nothing to draw on yet"),
  row("r2", "Occupancy ran at 96% all winter"),
];

describe("an open card with a waiting slide in the briefing", () => {
  it("says the turn that writes it offers the card again before the answer, and is found by its id", () => {
    const block = openOffersBlock(input(detail(WAITING)))!;
    expect(block).toContain("✗ Nothing to draw on yet");
    expect(block).toMatch(/offer this card again in that same turn, before you write the answer/);
    expect(block).toMatch(/Never say the card is back unless you offered it this turn\./);
    expect(openWaitingCard(input(detail(WAITING)).openOffers)).toBe(ID);
    // Not a first outline: #1349's line is not said.
    expect(block).not.toContain("first outline");
    expect(openFirstOutline(input(detail(WAITING)).openOffers)).toBeNull();
  });

  it("a card with every slide drawn on, or a first outline, says nothing of it", () => {
    for (const d of [
      detail([row("r1", "The ask"), row("r2", "Occupancy")]),
      detail([row("r1", ""), row("r2", "")], { firstOutline: true }),
    ]) {
      expect(openOffersBlock(input(d))!).not.toContain("offer this card again");
      expect(openWaitingCard(input(d).openOffers)).toBeNull();
    }
    expect(openWaitingCard(undefined)).toBeNull();
  });

  it("of two waiting cards, the one whose waiting row the button names", () => {
    const OTHER = "00000000-0000-4000-8000-00000000000a";
    const offers = [
      openOfferLine({
        id: OTHER,
        format: "pptx",
        detail: detail([row("r1", "Beds", "Nothing to draw on yet"), row("r2", "Staff")]),
      }),
      openOfferLine({ id: ID, format: "pptx", detail: detail(WAITING) }),
    ];
    expect(openWaitingCard(offers, "The ask")).toBe(ID);
    expect(openWaitingCard(offers, "Beds")).toBe(OTHER);
    // A title no waiting row has (the analyst renamed it): the newest waiting card.
    expect(openWaitingCard(offers, "Something else")).toBe(OTHER);
    expect(openWaitingCard(offers)).toBe(OTHER);
  });

  it("the notes for the turn name the card by its address", () => {
    const left = waitingCardNote("rounds_left", ID);
    expect(left).toContain(`offer://${ID}`);
    expect(left).toMatch(/offer it in your next round/);
    const none = waitingCardNote("no_card", ID);
    expect(none).toContain(`offer://${ID}`);
    expect(none).toMatch(/Never say the card is back or updated/);
  });
});

describe("the button's message", () => {
  it("no longer orders write-then-offer, and the server knows it by its slide", () => {
    const m = askWriteText(2, " The ask ");
    expect(m).toBe(
      'Slide 2 ("The ask") has nothing to draw on yet: write what it needs, and bring the card back with it.'
    );
    expect(m).not.toContain("offer the card again");
    expect(askWriteOf(m)).toEqual({ slide: 2, title: "The ask" });
    // The words the button sent before 5 Dec (a chat's history, a message in flight).
    expect(
      askWriteOf(
        'Slide 12 ("Beds: a "4%" rise (winter)") has nothing to draw on yet: write what it needs and offer the card again.'
      )
    ).toEqual({ slide: 12, title: 'Beds: a "4%" rise (winter)' });
  });

  it("is never found inside a longer message, or in the analyst's own words", () => {
    for (const m of [
      `${askWriteText(2, "The ask")} Also drop slide 5.`,
      "Use that for slide 2 and show me the card again.",
      "Write slide 2 for me",
      "",
    ])
      expect(askWriteOf(m)).toBeNull();
  });
});
