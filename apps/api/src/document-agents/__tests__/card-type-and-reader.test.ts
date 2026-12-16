/**
 * Live and staging decks, 19 Nov: what a new deck's card settled is kept when Moe offers the card again.
 *
 *   deck type  The outline card said "Deck type: General"; after research it said "Board paper" with no word, and a
 *              type the analyst picked with Change before research was lost. The card after research was a new offer,
 *              and its type was whatever that call named, or the default when it named none.
 *   reader     The reader the analyst wrote was gone or changed on the card after research, and the cover's "For" row
 *              read "General" (a stand-in for no reader that looked like the deck type).
 *
 * No database, no paid call.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";
import { carriedHints, createOffer, saveCard, type FileServices } from "../../lib/file-jobs.js";
import { makeFileSpec, makeFileTool } from "../make-file.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { deckTypeLines } from "../../simpleslides/words.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const FIRST: OutlineIn[] = [
  { title: "The UK market is large enough to enter", from: {} },
  { title: "Two rivals hold most of it", from: {} },
];
const RESEARCHED: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];
const READER = "A client evaluating the UK market";

/** The HTML deck path on: the deck type line is its card's. */
const switchOn = () => {
  const on: [string, unknown][] = [["setting:slides.simpleslides", 1]];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

const services = () =>
  fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
  }).svc;

const offer = async (svc: FileServices, hints: FileHints) =>
  fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      request: { what: "slides on the UK market" },
      hints,
    })
  );
const readerOf = (o: { questions: { id: string; picked: string }[] }) =>
  o.questions.find((q) => q.id === "reader")?.picked;

describe("the deck type chosen on the card stays through research", () => {
  it("Moe's first offer said General; the card after research still says General, whatever the second call names", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, deckType: "general" });
    expect(first.deckType).toBe("general");
    // Research, then the card again with no deck type: it was the default, "board-paper", before.
    const none = await offer(svc, { outline: RESEARCHED });
    expect(none.offerId).not.toBe(first.offerId);
    expect(none.deckType).toBe("general");
    expect(none.deckTypeSuggested).toBeUndefined();
    // And with another type named: the card keeps its own, and shows Moe's as a suggestion.
    const other = await offer(svc, { outline: [...RESEARCHED].reverse(), deckType: "board-paper" });
    expect(other.deckType).toBe("general");
    expect(other.deckTypeSuggested).toBe("board-paper");
    expect(other.deckTypeWords).toMatchObject({
      suggests: deckTypeLines().suggests,
      use: deckTypeLines().use,
    });
  });

  it("a type the analyst picked with Change before research is the card's after it", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, deckType: "general" });
    expect(first.deckType).toBe("general");
    await saveCard(svc, first.offerId, {
      cardVersion: 0,
      outline: first.outline!.map((r) => ({ id: r.id, title: r.title })),
      deckType: "board-paper",
    });
    // Research, then the card again: Moe names his first type once more, or none at all. The analyst's pick stands and
    // his is not put to them again (live 23 Nov: Board paper came back as a suggestion after the analyst changed away).
    const next = await offer(svc, { outline: RESEARCHED, deckType: "general" });
    expect(next.deckType).toBe("board-paper");
    expect(next.deckTypeSuggested).toBeUndefined();
    const quiet = await offer(svc, { outline: [...RESEARCHED].reverse() });
    expect(quiet.deckType).toBe("board-paper");
    expect(quiet.deckTypeSuggested).toBeUndefined();
    // Still the analyst's on the card after that one, with no save on it.
    const later = await offer(svc, { outline: RESEARCHED, deckType: "general" });
    expect(later.deckType).toBe("board-paper");
    expect(later.deckTypeSuggested).toBeUndefined();
  });

  it("a suggestion is the analyst's to take: accepted on the card, it is the card's type and no longer a suggestion", async () => {
    switchOn();
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, deckType: "board-paper" });
    const again = await offer(svc, { outline: RESEARCHED, deckType: "general" });
    expect(again.deckTypeSuggested).toBe("general");
    const taken = fileOfferSchema.parse(
      await saveCard(svc, again.offerId, {
        cardVersion: 0,
        outline: again.outline!.map((r) => ({ id: r.id, title: r.title })),
        deckType: "general",
      })
    );
    expect(taken.deckType).toBe("general");
    expect(taken.deckTypeSuggested).toBeUndefined();
    // The card says what the type changes, and what it leaves as it is.
    expect(taken.deckTypeWords?.keeps).toBe(deckTypeLines().keeps);
  });

  it("a card that showed the default keeps it too: a first type named late is a suggestion", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true });
    const next = await offer(svc, { outline: RESEARCHED, deckType: "general" });
    expect(next.deckType).toBe(first.deckType);
    expect(next.deckTypeSuggested).toBe("general");
  });

  it("the same card asked again with another type: the open card stays and shows the suggestion", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: RESEARCHED, deckType: "general" });
    const again = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      request: { what: "slides on the UK market" },
      hints: { outline: RESEARCHED, deckType: "board-paper" },
    });
    expect(again).toMatchObject({
      same: true,
      offerId: first.offerId,
      deckType: "general",
      deckTypeSuggested: "board-paper",
    });
    expect((await svc.store.getOffer(first.offerId))!.status).toBe("open");
  });

  it("Moe is told the card kept its type and shows his as a suggestion", async () => {
    switchOn();
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, deckType: "general" });
    const tool = makeFileTool({
      offer: async (format, request, hints) =>
        createOffer(svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: DOC_ID,
          format: format ?? "pptx",
          ...(request ? { request } : {}),
          ...(hints ? { hints } : {}),
        }),
    });
    const said = await tool({
      what: "slides on the UK market",
      format: "pptx",
      outline: RESEARCHED,
      deckType: "board-paper",
    });
    expect(said.text).toContain("The card keeps its deck type, General");
    expect(said.text).toContain("Your Board paper is shown on the card as a suggestion");
  });

  it("with no open card, or a change card, the hints are as given", () => {
    switchOn();
    const hints: FileHints = { outline: RESEARCHED, deckType: "board-paper" };
    expect(carriedHints(undefined, hints)).toBe(hints);
  });
});

describe("the reader is the analyst's words, end to end", () => {
  it("is kept as written, and stays on the card after research when the second call leaves it out", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, reader: READER });
    expect(readerOf(first)).toBe(READER);
    const next = await offer(svc, { outline: RESEARCHED });
    expect(readerOf(next)).toBe(READER);
  });

  it("3.5.6 · the same reader named in other words after research keeps the words the card showed ('For Board' never becomes 'For The board')", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, reader: "the board" });
    expect(readerOf(first)).toBe("the board");
    const next = await offer(svc, { outline: RESEARCHED, reader: "The Board." });
    expect(readerOf(next)).toBe("the board");
  });

  it("3.5.6 · another reader Moe names after research is the new card's, as before (code reads only the same words)", async () => {
    switchOn();
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, reader: "the board" });
    const next = await offer(svc, { outline: RESEARCHED, reader: "the board of SSE plc" });
    expect(readerOf(next)).toBe("the board of SSE plc");
  });

  it("is never the deck type: a card with no reader has no reader line", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, deckType: "general" });
    expect(first.questions).toEqual([]);
  });

  it("make_file asks for the analyst's words as written, and a title that is one short name", () => {
    const props = (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description: string }>;
      }
    ).properties;
    expect(props.reader!.description).toContain(
      "in the analyst's own words, exactly as they wrote"
    );
    expect(props.reader!.description).toContain("Never shorten or reword them");
    expect(props.reader!.description).not.toMatch(/short label/);
    expect(props.title!.description).toContain("one short name");
    expect(props.title!.description).toContain("no second part joined on with a dash or a colon");
    expect(props.deckType!.description).toContain("only shown on the card as a suggestion");
  });
});
