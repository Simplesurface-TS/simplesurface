/**
 * Walk 5 Dec, N-B1 (staging run 3b944110), steps 1-3 replayed on the in-memory store: no database, no paid model.
 *   1. After research, the card flags the slide whose part the answer did not write ("The ask"); Make waits.
 *   2. "Ask Moe to write it": the card is offered again before the answer, its row naming the part this answer writes
 *      (the briefing says so now), and once the answer is stored the row is no longer flagged: the card is back, and
 *      Make can start.
 *   3. The material already written in an earlier answer (step 2 as it went on staging, with no card): the card offered
 *      again names that answer's part, and comes back with the row clear.
 * The same card asked again with nothing new behind it comes back with the slide still waiting, and make_file says so.
 */
import { describe, expect, it } from "vitest";
import { askWriteText } from "@simplesurface/shared";
import {
  createOffer,
  keepTurnCardFlags,
  offerShown,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileTool, type MakeFileDeps } from "../make-file.js";
import { openOffersBlock, openWaitingCard, type BriefingInput } from "../../moe-next/briefing.js";
import { openOfferLine } from "../../routes/moe/briefing.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { DECK_SOURCES, fakeServices, THREAD, USER, WS } from "./helpers.js";

const PARTS = ["The market", "The ask", "Prices"];

function chatTurns() {
  let chat: ThreadMessage[] = [];
  const made = fakeServices({
    deckSources: async () => ({
      messages: chat,
      sessionSources: DECK_SOURCES,
      report: null,
      turnRunning: false,
    }),
  });
  /** The analyst's message, then Moe's answer (its segments, and the card it offered, if any). */
  const turn = (ask: string, segments: ThreadMessage["segments"], offerId?: string) => {
    const n = chat.length;
    chat = [
      ...chat,
      { sequenceNum: n + 1, role: "user", segments: [{ type: "text", text: ask }], toolCalls: [] },
      {
        sequenceNum: n + 2,
        role: "assistant",
        segments: [...segments, ...(offerId ? [{ type: "file_offer" as const, offerId }] : [])],
        toolCalls: [],
      },
    ];
  };
  return { ...made, turn };
}

/** make_file as the turn calls it, before its answer is stored (the answer may be named by its number-to-be). */
const offerOf =
  (svc: FileServices): MakeFileDeps["offer"] =>
  (format, request, hints) =>
    createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format,
      request,
      ...(hints ? { hints } : {}),
      answerToCome: true,
    }) as never;
const makeFile = (svc: FileServices) => makeFileTool({ offer: offerOf(svc) });

/** A part of an answer: its heading, then a sentence with a citation mark. */
const part = (heading: string, sentence: string, source = "s1"): ThreadMessage["segments"] => [
  { type: "text", text: `\n\n## ${heading}\n\n${sentence}` },
  { type: "cite", sourceIds: [source] },
  { type: "text", text: "." },
];
const rowsFrom = (from: (p: string) => object) =>
  PARTS.map((p) => ({ title: `${p}: the slide's point as a sentence`, from: from(p) }));
const offerIdOf = (r: { segment?: unknown }) => (r.segment as { offerId: string }).offerId;
const flagsOf = async (t: ReturnType<typeof chatTurns>, id: string) =>
  (await offerShown(t.svc, t.mem.offers.get(id)!)).outline!.map((r) => !!r.flag);
const briefingOf = (t: ReturnType<typeof chatTurns>, id: string) =>
  ({
    files: [],
    report: null,
    lastAddedTo: null,
    lastFiledAt: null,
    openOffers: [openOfferLine({ id, format: "pptx", detail: t.mem.offers.get(id)!.detail })],
  }) as unknown as BriefingInput;

/** Step 1: the researched card, slide 3 ("The ask") with nothing to draw on. */
async function stepOne(t: ReturnType<typeof chatTurns>) {
  const r = await makeFile(t.svc)({
    format: "pptx",
    what: "slides",
    outline: rowsFrom((p) => ({ answerParts: [{ answer: 1, part: p }] })),
  });
  const id = offerIdOf(r);
  t.turn(
    "go",
    [
      ...part("The market", "The German coffee pod market reached €1.9B in 2025"),
      ...part("Prices", "Discounters sell private-label pods at €2.49 for ten", "s2"),
    ],
    id
  );
  const left = await keepTurnCardFlags(t.svc, [id]);
  expect(left.map((x) => x.slide)).toEqual([3]);
  expect(await flagsOf(t, id)).toEqual([false, true, false]);
  return id;
}

describe("walk 5 Dec (N-B1): the card comes back after “Ask Moe to write it”", () => {
  it("step 1: the waiting card's briefing says the turn that writes it offers the card again first", async () => {
    const t = chatTurns();
    const id = await stepOne(t);
    const brief = briefingOf(t, id);
    expect(openWaitingCard(brief.openOffers)).toBe(id);
    expect(openOffersBlock(brief)).toMatch(
      /offer this card again in that same turn, before you write the answer/
    );
  });

  it("step 2: offered before the answer, naming the part this answer writes: the row is clear once it is stored", async () => {
    const t = chatTurns();
    const first = await stepOne(t);
    // The button's message; the turn offers the card again first (answer 2 is the one being written)...
    const r = await makeFile(t.svc)({
      format: "pptx",
      what: "slides",
      outline: rowsFrom((p) => ({ answerParts: [{ answer: p === "The ask" ? 2 : 1, part: p }] })),
    });
    const second = offerIdOf(r);
    expect(second).not.toBe(first);
    expect(r.text).toContain("Waiting on the answer you are writing now");
    expect(r.text).toContain("the part headed “The ask”");
    // ...then writes the part under that heading, and the answer is stored with the new card.
    t.turn(
      askWriteText(3, "The ask: the slide's point as a sentence"),
      part("The ask", "Private label holds 21% of pod sales, up from 17% in 2023"),
      second
    );
    expect(await keepTurnCardFlags(t.svc, [second])).toEqual([]);
    expect(await flagsOf(t, second)).toEqual([false, false, false]);
    // The card it replaced starts nothing.
    expect(t.mem.offers.get(first)!.status).toBe("replaced");
  });

  it("step 3: the material written with no card; the card offered again names that answer's part, its row clear", async () => {
    const t = chatTurns();
    const first = await stepOne(t);
    // Step 2 as it went on staging: the material in the answer, no card.
    t.turn(
      askWriteText(3, "The ask: the slide's point as a sentence"),
      part("The ask", "Private label holds 21% of pod sales, up from 17% in 2023")
    );
    // "Use that for slide 3 and show me the card again."
    const r = await makeFile(t.svc)({
      format: "pptx",
      what: "slides",
      outline: rowsFrom((p) => ({ answerParts: [{ answer: p === "The ask" ? 2 : 1, part: p }] })),
    });
    const back = offerIdOf(r);
    expect(back).not.toBe(first);
    expect(await flagsOf(t, back)).toEqual([false, false, false]);
  });

  it("the same card asked again with nothing new behind it comes back still waiting, and says so", async () => {
    const t = chatTurns();
    await stepOne(t);
    const r = await makeFile(t.svc)({
      format: "pptx",
      what: "slides",
      outline: rowsFrom((p) => ({ answerParts: [{ answer: 1, part: p }] })),
    });
    // Moe hears that the slide still has nothing behind it; the run logs the button's turn that ends so (orchestrator).
    expect(r.text).toContain("1 of the 4 slides have nothing behind them yet (3)");
    expect(await flagsOf(t, offerIdOf(r))).toEqual([false, true, false]);
  });

  it("step 3 retried: the card a call that threw had stored comes back as this turn's card, not as the card above", async () => {
    const t = chatTurns();
    const args = {
      format: "pptx",
      what: "slides",
      outline: rowsFrom((p) => ({ answerParts: [{ answer: 1, part: p }] })),
    };
    // The first call stored its card, then threw before the turn saw it (the run records it as made this turn).
    const stored = offerIdOf(await makeFile(t.svc)(args));
    // Asked again with no take-back, the same card is the open card above: a pointer.
    const above = await makeFile(t.svc)(args);
    expect(above.segment).toBeNull();
    expect(above.pointer).toEqual({ type: "offer_pointer", offerId: stored });
    // With it, the same card is this turn's card, shown and worded as a new one.
    const back = await makeFileTool({
      offer: offerOf(t.svc),
      takeBack: (id) => id === stored,
    })(args);
    expect(back.segment).toEqual({ type: "file_offer", offerId: stored });
    expect(back.pointer).toBeUndefined();
    expect(back.text).not.toBe(above.text);
  });
});
