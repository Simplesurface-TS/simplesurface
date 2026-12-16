/**
 * Looks (S4): how a new deck's look is chosen, end to end through the offer, the card and Start. It copies the deck
 * type's rules (card-type-and-reader.test.ts): the analyst's pick on the card is theirs, Moe's look stays through
 * research, a different one he names later is a suggestion only the analyst accepts, and Moe never overrides the
 * workspace's default without asking. At Start: the analyst's pick, else Moe's, else the workspace's default, else the
 * deck type's look, else classic; an id no longer offered is classic.
 *
 * The catalogue (simpleslides/bench/looks.ts, stream S1's) is given two more looks here beside its own. No database, no
 * paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema, type SlideDeck } from "@simplesurface/shared";

const EXTRA = vi.hoisted(() => {
  const look = (id: string, name: string, tags: string[] = []) => ({
    id,
    name,
    when: `When ${name} fits.`,
    tags,
    swatches: ["#000000"],
  });
  return [look("ledger", "Ledger"), look("editorial", "Editorial")];
});
const MANY = vi.hoisted(() => ({ on: false }));

vi.mock("../../simpleslides/bench/looks.js", async (orig) => {
  const real = (await orig()) as {
    offeredLooks: () => { id: string; name: string; when: string; tags: string[] }[];
  };
  // 40 looks more when asked (the make_file list past 30 looks), two of them tagged `featured`.
  const many = Array.from({ length: 40 }, (_, i) => ({
    id: `look-${i + 1}`,
    name: `Look ${i + 1}`,
    when: `Look ${i + 1}'s reader.`,
    tags: i === 30 || i === 35 ? ["featured"] : i === 20 ? ["dark", "bold", "serif"] : [],
    swatches: [],
  }));
  return {
    ...real,
    offeredLooks: () => [
      ...real.offeredLooks().filter((l) => !EXTRA.some((x) => x.id === l.id)),
      ...EXTRA,
      ...(MANY.on ? many : []),
    ],
  };
});

import {
  carriedHints,
  createOffer,
  startJob,
  lookAgainstDefault,
  lookShown,
  saveCard,
  startLook,
  type FileOfferRecord,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileSpec, makeFileTool } from "../make-file.js";
import { DEFAULT_LOOK, offeredLooks } from "../../simpleslides/bench/looks.js";
import { firstLook, looksListed, LOOKS_INLINE } from "../../simpleslides/look-pick.js";
import { allDecks } from "../../simpleslides/bench/catalogue.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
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

/** The HTML deck path on, with any other content values given (a deck type's record). */
const switchOn = (more: [string, unknown][] = []) => {
  const on: [string, unknown][] = [["setting:slides.simpleslides", 1], ...more];
  const snap: Snapshot = {
    version: 99 + more.length,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, JSON.stringify(v)])),
  };
  setSnapshot(snap);
};
afterEach(() => {
  setSnapshot(EMPTY_SNAPSHOT);
  MANY.on = false;
});

/** The General deck type with a look of its own (the deck type's `look`, read through the catalogue). */
const generalWithLook = (look: string): [string, unknown] => {
  const general = allDecks().find((d) => d.id === "general")!;
  return ["slides:deck/general", { ...general, look } satisfies SlideDeck];
};

const services = (defaultLook: string | null = null) =>
  fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    defaultLook: async () => defaultLook,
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

const keep = (o: { outline?: { id: string; title: string }[] }) =>
  o.outline!.map((r) => ({ id: r.id, title: r.title }));

/** make_file bound to these services, as the orchestrator binds it. */
const tool = (svc: FileServices) =>
  makeFileTool({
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

/** A stored card's detail, for the order a look is chosen in. */
const rec = (detail: Partial<FileOfferRecord["detail"]>): Pick<FileOfferRecord, "detail"> =>
  ({ detail: { outline: [], ...detail } }) as unknown as Pick<FileOfferRecord, "detail">;

describe("Moe's look on the card", () => {
  it("the card shows Moe's look, and lists the looks its picker offers, classic first", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, look: "ledger" });
    expect(first.look).toBe("ledger");
    // Classic first; the Bench's shared looks (seed.ts) and the two given here after it.
    const ids = first.looks!.map((l) => l.id);
    expect(ids[0]).toBe(DEFAULT_LOOK);
    expect(ids).toEqual(expect.arrayContaining(["ledger", "editorial"]));
    expect(first.lookSuggested).toBeUndefined();
  });

  it("make_file keeps an offered look and drops one the Bench does not offer", async () => {
    switchOn();
    const svc = services();
    await tool(svc)({ what: "slides", format: "pptx", outline: RESEARCHED, look: "no-such-look" });
    const [open] = await svc.store.openOffers(THREAD, "pptx");
    expect(open!.detail.hints?.look).toBeUndefined();
    expect(lookShown(open!)).toBe(DEFAULT_LOOK);
    await tool(svc)({ what: "slides", format: "pptx", outline: FIRST, look: " editorial " });
    const [next] = await svc.store.openOffers(THREAD, "pptx");
    // A card that replaces one that showed no one's look: the card stays as it was, Moe's is a suggestion.
    expect(lookShown(next!)).toBe(DEFAULT_LOOK);
    expect(next!.detail.hints?.lookSuggested).toBe("editorial");
  });

  it("with the HTML deck path off, no look is kept or offered (a deck made the older way is classic)", async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    const svc = services("ledger");
    await tool(svc)({ what: "slides", format: "pptx", outline: RESEARCHED, look: "ledger" });
    const [open] = await svc.store.openOffers(THREAD, "pptx");
    expect(open!.detail.hints?.look).toBeUndefined();
    expect(open!.detail.defaultLook).toBeUndefined();
    const shown = await offer(svc, { outline: FIRST, look: "ledger" });
    expect(shown.looks).toBeUndefined();
    expect(shown.look).toBe(DEFAULT_LOOK);
  });
});

describe("the look stays through research, as the deck type does", () => {
  it("Moe's first look is the card's after research; a different one he names then is a suggestion", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, look: "ledger" });
    const none = await offer(svc, { outline: RESEARCHED });
    expect(none.offerId).not.toBe(first.offerId);
    expect(none.look).toBe("ledger");
    expect(none.lookSuggested).toBeUndefined();
    const other = await offer(svc, { outline: [...RESEARCHED].reverse(), look: "editorial" });
    expect(other.look).toBe("ledger");
    expect(other.lookSuggested).toBe("editorial");
  });

  it("a look the analyst picked on the card is theirs on every card after it, and Moe's is not put to them", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, look: "ledger" });
    const saved = fileOfferSchema.parse(
      await saveCard(svc, first.offerId, {
        cardVersion: 0,
        outline: keep(first),
        look: "editorial",
      })
    );
    expect(saved.look).toBe("editorial");
    const next = await offer(svc, { outline: RESEARCHED, look: "ledger" });
    expect(next.look).toBe("editorial");
    expect(next.lookSuggested).toBeUndefined();
    // Still theirs on the card after that one, with no save on it.
    const later = await offer(svc, { outline: [...RESEARCHED].reverse(), look: DEFAULT_LOOK });
    expect(later.look).toBe("editorial");
    expect(later.lookSuggested).toBeUndefined();
  });

  it("a suggestion is the analyst's to take: accepted on the card, it is the card's look", async () => {
    switchOn();
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, look: "ledger" });
    const again = await offer(svc, { outline: RESEARCHED, look: "editorial" });
    expect(again.lookSuggested).toBe("editorial");
    const taken = fileOfferSchema.parse(
      await saveCard(svc, again.offerId, {
        cardVersion: 0,
        outline: keep(again),
        look: "editorial",
      })
    );
    expect(taken.look).toBe("editorial");
    expect(taken.lookSuggested).toBeUndefined();
  });

  it("a look saved that the Bench does not offer is not kept: the card shows its own", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, look: "ledger" });
    const saved = fileOfferSchema.parse(
      await saveCard(svc, first.offerId, { cardVersion: 0, outline: keep(first), look: "gone" })
    );
    expect(saved.look).toBe("ledger");
    expect((await svc.store.getOffer(first.offerId))!.detail.kept?.look).toBeUndefined();
  });

  it("the same card asked again with another look: the open card stays and shows the suggestion", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: RESEARCHED, look: "ledger" });
    const again = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      request: { what: "slides on the UK market" },
      hints: { outline: RESEARCHED, look: "editorial" },
    });
    expect(again).toMatchObject({
      same: true,
      offerId: first.offerId,
      look: "ledger",
      lookSuggested: "editorial",
    });
  });

  it("Moe is told the card kept its look and shows his as a suggestion", async () => {
    switchOn();
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, look: "ledger" });
    const said = await tool(svc)({
      what: "slides on the UK market",
      format: "pptx",
      outline: RESEARCHED,
      look: "editorial",
    });
    expect(said.text).toContain("The card keeps its style, Ledger");
    expect(said.text).toContain("Your Editorial is shown on the card as a suggestion");
  });

  it("carriedHints: with no open card the hints are as given", () => {
    switchOn();
    const hints: FileHints = { outline: RESEARCHED, look: "ledger" };
    expect(carriedHints(undefined, hints)).toBe(hints);
  });
});

describe("the workspace's default look", () => {
  it("is the card's look when Moe names none", async () => {
    switchOn();
    const svc = services("editorial");
    const first = await offer(svc, { outline: FIRST, firstOutline: true });
    expect(first.look).toBe("editorial");
    expect(first.lookSuggested).toBeUndefined();
  });

  it("is never overridden by Moe without asking: his other look is a suggestion on the card", async () => {
    switchOn();
    const svc = services("editorial");
    const said = await tool(svc)({
      what: "slides on the UK market",
      format: "pptx",
      outline: FIRST,
      firstOutline: true,
      look: "ledger",
    });
    const [open] = await svc.store.openOffers(THREAD, "pptx");
    expect(lookShown(open!)).toBe("editorial");
    expect(open!.detail.hints?.lookSuggested).toBe("ledger");
    expect(said.text).toContain("The card keeps its style, Editorial");
    // The same look as the default is simply the card's.
    expect(lookAgainstDefault({ look: "editorial" }, "editorial")).toEqual({ look: "editorial" });
    // "Try again" keeps the first deck's look (lookPicked), whatever the default says.
    expect(lookAgainstDefault({ look: "ledger", lookPicked: true }, "editorial")).toEqual({
      look: "ledger",
      lookPicked: true,
    });
  });

  it("a default the Bench no longer offers is none", async () => {
    switchOn();
    const svc = services("gone");
    const first = await offer(svc, { outline: FIRST });
    expect(first.look).toBe(DEFAULT_LOOK);
    const [open] = await svc.store.openOffers(THREAD, "pptx");
    expect(open!.detail.defaultLook).toBeUndefined();
  });

  it("a read of it that fails is none: the card is still offered", async () => {
    switchOn();
    const svc = fakeServices({
      model: fakeModel().model,
      defaultLook: async () => {
        throw new Error("db down");
      },
    }).svc;
    expect((await offer(svc, { outline: FIRST })).look).toBe(DEFAULT_LOOK);
  });
});

describe("the look at Start: the analyst's, Moe's, the workspace's, the deck type's, classic", () => {
  it("each step in order", () => {
    switchOn([generalWithLook("ledger")]);
    const all = {
      kept: { v: 1, outline: [], look: "editorial" },
      hints: { look: "ledger" },
      defaultLook: "ledger",
    };
    // The card's pick at Start (what the web sends) first.
    expect(startLook(rec(all), "ledger", null)).toBe("ledger");
    // The analyst's saved pick.
    expect(startLook(rec(all), undefined, null)).toBe("editorial");
    // Moe's.
    expect(
      startLook(rec({ hints: { look: "editorial" }, defaultLook: "ledger" }), undefined, null)
    ).toBe("editorial");
    // The workspace's default.
    expect(startLook(rec({ defaultLook: "editorial" }), undefined, "general")).toBe("editorial");
    // The deck type's look (the type the deck is made as).
    expect(startLook(rec({}), undefined, "general")).toBe("ledger");
    // Classic: the Board paper's own look, and none named at all.
    expect(startLook(rec({}), undefined, "board-paper")).toBe(DEFAULT_LOOK);
    expect(startLook(rec({}), undefined, null)).toBe(DEFAULT_LOOK);
  });

  it("the card shows the look of the deck type it is made as", () => {
    switchOn([generalWithLook("editorial")]);
    expect(lookShown(rec({ hints: { deckType: "general" } }))).toBe("editorial");
    expect(lookShown(rec({ kept: { v: 1, outline: [], deckType: "general" } }))).toBe("editorial");
    expect(lookShown(rec({ hints: { deckType: "board-paper" } }))).toBe(DEFAULT_LOOK);
  });

  it("an unknown or removed id is classic, never the next in line", () => {
    switchOn([generalWithLook("ledger")]);
    expect(startLook(rec({ hints: { look: "ledger" } }), "no-such-look", "general")).toBe(
      DEFAULT_LOOK
    );
    expect(
      startLook(
        rec({ kept: { v: 1, outline: [], look: "removed" }, hints: { look: "ledger" } }),
        undefined,
        null
      )
    ).toBe(DEFAULT_LOOK);
    expect(startLook(rec({ defaultLook: "removed" }), undefined, "general")).toBe(DEFAULT_LOOK);
    // A deck type whose look the Bench removed.
    switchOn([generalWithLook("removed")]);
    expect(startLook(rec({}), undefined, "general")).toBe(DEFAULT_LOOK);
    expect(firstLook([undefined, " ", null])).toBe(DEFAULT_LOOK);
  });
});

describe("Start sends the look to the job", () => {
  /** Starts the card (as the web does, maybe with the look it shows) and reads the job's look; waits for it to end. */
  const started = async (svc: FileServices, offerId: string, look?: string) => {
    const job = (await startJob(svc, offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      ...(look ? { look } : {}),
    })) as { id: string };
    const answers = (await svc.store.getJob(job.id))!.detail.answers;
    await vi.waitFor(
      async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
      { timeout: 30_000, interval: 10 }
    );
    return answers;
  };

  it("the analyst's pick on the card, over Moe's and the workspace's", async () => {
    switchOn();
    const svc = services("ledger");
    const card = await offer(svc, { outline: RESEARCHED });
    await saveCard(svc, card.offerId, { cardVersion: 0, outline: keep(card), look: "editorial" });
    expect((await started(svc, card.offerId)).look).toBe("editorial");
  }, 60_000);

  it("the workspace's default when nobody picked one; the look the web sends wins; an unknown one is classic", async () => {
    switchOn();
    const svc = services("ledger");
    const card = await offer(svc, { outline: RESEARCHED });
    expect((await started(svc, card.offerId)).look).toBe("ledger");
    const sent = await offer(svc, { outline: [...RESEARCHED].reverse() });
    expect((await started(svc, sent.offerId, "editorial")).look).toBe("editorial");
    const odd = await offer(svc, { outline: RESEARCHED, thesis: "The market is big." });
    expect((await started(svc, odd.offerId, "no-such-look")).look).toBe(DEFAULT_LOOK);
  }, 60_000);
});

describe("make_file's `look`", () => {
  const description = () =>
    (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description: string }>;
      }
    ).properties.look!.description;

  it("lists each offered look by its line on when to use it, and says Moe's look never overrides the analyst's", () => {
    switchOn();
    const d = description();
    expect(d).toContain("ledger: When Ledger fits.");
    expect(d).toContain("editorial: When Editorial fits.");
    expect(d).toContain("only shown on the card as a suggestion");
    expect(d).not.toContain("More styles");
  });

  it("lists none with the HTML deck path off", () => {
    setSnapshot(EMPTY_SNAPSHOT);
    expect(description()).not.toContain("ledger:");
  });

  it("past 30 looks: 12 in full (classic, the featured, the most tagged), every other one by its id alone", () => {
    switchOn();
    MANY.on = true;
    const { inline, rest } = looksListed();
    expect(inline).toHaveLength(LOOKS_INLINE);
    expect(inline[0]!.id).toBe(DEFAULT_LOOK);
    expect(inline.map((l) => l.id)).toEqual(
      expect.arrayContaining(["look-31", "look-36", "look-21"])
    );
    // Every offered look listed once: the Bench's, the two given here and the 40 more.
    expect(inline.length + rest.length).toBe(offeredLooks().length);
    expect(offeredLooks().length).toBeGreaterThan(40);
    const d = description();
    expect(d).toContain("look-31: Look 31's reader.");
    expect(d).toContain("More styles, by id only");
    expect(d).toContain("look-40");
    expect(d).not.toContain("look-40: ");
  });
});
