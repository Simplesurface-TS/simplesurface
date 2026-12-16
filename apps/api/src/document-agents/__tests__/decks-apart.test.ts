/**
 * Staging walk 26 Nov, defect 8: two decks in one chat. The analyst asked for a heat-pump deck, then, while Moe was
 * still answering, for a battery-storage deck. The second card replaced the first (it drew nothing after) and took its
 * deck type ("keeps its deck type as Board paper"). A deck Moe calls another (make_file `another`) keeps its own card
 * now (lib/deck-line.ts); the same deck asked again (a correction, even onto another subject, or the card after
 * research) still follows the open card, as before.
 *
 * No database, no paid call.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";
import { createOffer, toFileOffer, type FileServices } from "../../lib/file-jobs.js";
import { makeFileSpec, makeFileTool } from "../make-file.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const HEAT: OutlineIn[] = [
  { title: "Heat pump installs doubled in two years", from: {} },
  { title: "Running costs now beat a gas boiler", from: {} },
];
const HEAT_RESEARCHED: OutlineIn[] = [
  { title: "UK heat pump installs reached 60,000 in 2025", from: { answers: [1] } },
  { title: "Running costs fell below a gas boiler's in 2025", from: { answers: [1] } },
];
const BATTERY: OutlineIn[] = [
  { title: "Grid batteries are the fastest-growing storage", from: {} },
  { title: "Prices per kWh fell by half", from: {} },
];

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
      request: { what: "slides" },
      hints,
    })
  );

/** The card as the chat reads it now. */
const shown = async (svc: FileServices, id: string) => {
  const rec = await svc.store.getOffer(id);
  return fileOfferSchema.parse(toFileOffer(rec!));
};

describe("two decks asked for in one chat: each keeps its own card", () => {
  it("the walk: a battery-storage deck Moe calls another leaves the heat-pump card open and untouched", async () => {
    switchOn();
    const svc = services();
    const heat = await offer(svc, {
      outline: HEAT,
      firstOutline: true,
      title: "UK residential heat pumps",
      deckType: "general",
    });
    const battery = await offer(svc, {
      outline: BATTERY,
      firstOutline: true,
      title: "Grid-scale battery storage",
      another: true,
    });
    expect(battery.offerId).not.toBe(heat.offerId);
    const heatNow = await shown(svc, heat.offerId);
    expect(heatNow.status).toBe("open");
    expect(heatNow.outline!.map((r) => r.title)).toEqual(HEAT.map((r) => r.title));
    expect(heatNow.title).toBe("UK residential heat pumps");
    expect(heatNow.deckType).toBe("general");
    // The chat keeps drawing both cards, each under its own answer.
    expect(heatNow.apart).toBe(true);
    expect(battery.apart).toBe(true);
    // The battery card takes nothing from the heat-pump card: not its deck type, not its rows, not its title.
    expect(battery.deckType).not.toBe("general");
    expect(battery.deckTypeSuggested).toBeUndefined();
    expect(battery.outline!.map((r) => r.title)).toEqual(BATTERY.map((r) => r.title));
    expect(battery.title).toBe("Grid-scale battery storage");
  });

  it("Moe saying `another` keeps the open card even when the two titles share words", async () => {
    switchOn();
    const svc = services();
    const a = await offer(svc, {
      outline: HEAT,
      firstOutline: true,
      title: "Heat pumps in the UK",
    });
    const b = await offer(svc, {
      outline: BATTERY,
      title: "Heat pumps in Germany",
      another: true,
    });
    expect((await shown(svc, a.offerId)).status).toBe("open");
    expect((await shown(svc, b.offerId)).status).toBe("open");
  });

  it("then each deck's next card follows its own: researching the heat-pump deck replaces only its card", async () => {
    switchOn();
    const svc = services();
    const heat = await offer(svc, {
      outline: HEAT,
      firstOutline: true,
      title: "UK residential heat pumps",
      deckType: "general",
      reader: "Our board",
    });
    const battery = await offer(svc, {
      outline: BATTERY,
      firstOutline: true,
      title: "Grid-scale battery storage",
      deckType: "board-paper",
      another: true,
    });
    // "Looks right, research it" on the heat-pump card, answered after the battery card.
    const researched = await offer(svc, {
      outline: HEAT_RESEARCHED,
      title: "UK residential heat pumps",
    });
    expect((await shown(svc, heat.offerId)).status).toBe("replaced");
    const batteryNow = await shown(svc, battery.offerId);
    expect(batteryNow.status).toBe("open");
    expect(batteryNow.deckType).toBe("board-paper");
    // The researched card carries the heat-pump card's deck type and reader, never the battery card's.
    expect(researched.deckType).toBe("general");
    expect(researched.questions.find((q) => q.id === "reader")?.picked).toBe("Our board");
  });
});

describe("the same deck asked again: as before", () => {
  it("a correction with the same subject replaces the open card", async () => {
    switchOn();
    const svc = services();
    const a = await offer(svc, { outline: HEAT, firstOutline: true, title: "UK heat pumps" });
    const b = await offer(svc, {
      outline: [...HEAT, { title: "Grants cover a third of the cost", from: {} }],
      firstOutline: true,
      title: "UK heat pumps for homes",
    });
    expect((await shown(svc, a.offerId)).status).toBe("replaced");
    expect(b.apart).toBeUndefined();
  });

  it("the researched card after sign-off follows the first outline whatever its title", async () => {
    switchOn();
    const svc = services();
    const a = await offer(svc, {
      outline: HEAT,
      firstOutline: true,
      title: "UK heat pumps",
      deckType: "general",
    });
    const b = await offer(svc, { outline: BATTERY, title: "Something else entirely" });
    expect((await shown(svc, a.offerId)).status).toBe("replaced");
    // It keeps the signed-off titles and the deck type, as before (23 Nov, 20 Nov).
    expect(b.outline!.map((r) => r.title)).toEqual(HEAT.map((r) => r.title));
    expect(b.deckType).toBe("general");
  });

  it("review of #1310: a correction onto another subject, with no `another`, replaces the open card", async () => {
    switchOn();
    const svc = services();
    // "No, make it about grid batteries instead": the new outline shares nothing with the open card.
    const a = await offer(svc, {
      outline: HEAT,
      firstOutline: true,
      title: "UK residential heat pumps",
    });
    const b = await offer(svc, {
      outline: BATTERY,
      firstOutline: true,
      title: "Grid-scale battery storage",
    });
    expect((await shown(svc, a.offerId)).status).toBe("replaced");
    expect(b.apart).toBeUndefined();
    expect((await svc.store.getOffer(b.offerId))!.detail.deckLine).toBeUndefined();
  });

  it("cards with no title to tell them apart follow the open card, as before", async () => {
    switchOn();
    const svc = services();
    const a = await offer(svc, { outline: HEAT, firstOutline: true });
    await offer(svc, { outline: BATTERY, firstOutline: true });
    expect((await shown(svc, a.offerId)).status).toBe("replaced");
  });

  it("a chat with one deck stores no line on its cards", async () => {
    switchOn();
    const svc = services();
    const a = await offer(svc, { outline: HEAT, firstOutline: true, title: "UK heat pumps" });
    expect((await svc.store.getOffer(a.offerId))!.detail.deckLine).toBeUndefined();
    expect(a.apart).toBeUndefined();
  });
});

/**
 * Staging re-walk 27 Nov, row 7: a new chat, "Make me a 5-slide deck on heat pumps in UK homes", then, queued while
 * Moe answered, "Also make me a 5-slide deck on the UK offshore wind pipeline". Card A stayed, Moe's answer said "Your
 * heat pump card stays open as it is", and deck B's outline was only text, also after a reload. Each turn below is
 * make_file as Moe calls it (raw arguments), on the real offer path: every way the call can go stores a card the chat
 * draws, or replaces A. "A open, no B card" is a second turn with no make_file card at all.
 */
describe("re-walk 27 Nov: the second deck's turn, as make_file runs it", () => {
  const ROWS_A = [
    { title: "Heat pumps are a small share of UK home heating", from: {} },
    { title: "Installs are rising but short of the 600,000 target", from: {} },
  ];
  const ROWS_B = [
    { title: "The UK offshore wind pipeline is deep", from: {} },
    { title: "Grid connections and consenting are the bottlenecks", from: {} },
  ];
  const makeFile = (svc: FileServices) =>
    makeFileTool({
      offer: (format, request, hints) =>
        createOffer(svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: null,
          format,
          request: request ?? { what: "slides" },
          ...(hints ? { hints } : {}),
          answerToCome: true,
        }) as never,
    });
  const turnA = (svc: FileServices) =>
    makeFile(svc)({
      format: "pptx",
      what: "a 5-slide deck on heat pumps in UK homes",
      title: "Heat pumps in UK homes",
      firstOutline: true,
      outline: ROWS_A,
    });

  it("B with `another`: its own card under its answer, and A's card stays drawn under its own", async () => {
    switchOn();
    const svc = services();
    const a = await turnA(svc);
    const b = await makeFile(svc)({
      format: "pptx",
      what: "a 5-slide deck on the UK offshore wind pipeline",
      title: "UK offshore wind pipeline",
      firstOutline: true,
      another: true,
      outline: ROWS_B,
    });
    // Each turn's answer carries its own card segment (the chat draws it live and after a reload).
    expect(a.segment?.offerId).toBeTruthy();
    expect(b.segment?.offerId).toBeTruthy();
    expect(b.segment!.offerId).not.toBe(a.segment!.offerId);
    expect(b.pointer).toBeUndefined();
    const aNow = await shown(svc, a.segment!.offerId);
    const bNow = await shown(svc, b.segment!.offerId);
    expect([aNow.status, bNow.status]).toEqual(["open", "open"]);
    // A sits under an older answer: it stays drawn because it is kept apart (FileOfferView, offerDrawnAt).
    expect(aNow.apart).toBe(true);
    expect(bNow.outline!.map((r) => r.title)).toEqual(ROWS_B.map((r) => r.title));
    expect(b.text).toContain("Card shown");
  });

  it("B without `another` replaces A (not what the walk saw: there A stayed)", async () => {
    switchOn();
    const svc = services();
    const a = await turnA(svc);
    const b = await makeFile(svc)({
      format: "pptx",
      what: "a 5-slide deck on the UK offshore wind pipeline",
      title: "UK offshore wind pipeline",
      firstOutline: true,
      outline: ROWS_B,
    });
    expect(b.segment?.offerId).toBeTruthy();
    expect((await shown(svc, a.segment!.offerId)).status).toBe("replaced");
  });

  it("B with no outline makes no card, and Moe is told to call again with one", async () => {
    switchOn();
    const svc = services();
    const a = await turnA(svc);
    const b = await makeFile(svc)({
      format: "pptx",
      what: "a 5-slide deck on the UK offshore wind pipeline",
      another: true,
    });
    expect(b.segment).toBeNull();
    expect(b.text).toMatch(/Call make_file again with `outline`/);
    expect((await shown(svc, a.segment!.offerId)).status).toBe("open");
  });
});

describe("make_file `another`", () => {
  it("is on the tool and read into the card's hints only with an outline", async () => {
    const spec = makeFileSpec(["pptx"]);
    const props = (spec.function.parameters as { properties: Record<string, { type: string }> })
      .properties;
    expect(props.another?.type).toBe("boolean");
    const seen: (FileHints | undefined)[] = [];
    const tool = makeFileTool({
      offer: async (_format, _request, hints) => {
        seen.push(hints);
        return { status: 422, error: "x", message: "x" };
      },
    });
    await tool({
      format: "pptx",
      what: "a second deck",
      title: "Grid batteries",
      another: true,
      outline: [{ title: "Batteries grow", from: {} }],
    });
    await tool({ format: "pptx", what: "x", another: true });
    expect(seen[0]?.another).toBe(true);
    expect(seen[1]?.another).toBeUndefined();
  });
});
