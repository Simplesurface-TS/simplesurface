/**
 * 3.5.5: "Moe suggests one with its reason (\"Editorial, for a LinkedIn audience\") and never overrides a look the
 * analyst or the workspace chose". make_file's `lookWhy` reaches the card beside the look it is for: the card's own look
 * when that is Moe's, else his suggestion when the workspace's default or the analyst's pick holds the card. It is never
 * shown against a look that is not his. Setup as card-look.test.ts. No database, no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";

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
  createOffer,
  lookWhyOf,
  saveCard,
  type FileOfferRecord,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileSpec, makeFileTool } from "../make-file.js";
import { DEFAULT_LOOK } from "../../simpleslides/bench/looks.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const FIRST: OutlineIn[] = [
  { title: "The UK market is large enough to enter", from: {} },
  { title: "Two rivals hold most of it", from: {} },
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

describe("Moe's look with its reason", () => {
  it("make_file keeps the reason with an offered look, and the card shows it beside that look", async () => {
    switchOn();
    const svc = services();
    await tool(svc)({
      what: "slides for LinkedIn",
      format: "pptx",
      outline: FIRST,
      firstOutline: true,
      look: "editorial",
      lookWhy: " for a LinkedIn audience. ",
    });
    const [open] = await svc.store.openOffers(THREAD, "pptx");
    expect(open!.detail.hints?.lookWhy).toBe("for a LinkedIn audience");
    const card = await offer(svc, {
      outline: FIRST,
      firstOutline: true,
      look: "editorial",
      lookWhy: "for a LinkedIn audience",
    });
    expect(card.look).toBe("editorial");
    expect(card.lookWhy).toEqual({ look: "editorial", why: "for a LinkedIn audience" });
  });

  it("no look, no reason: a reason given alone is dropped", async () => {
    switchOn();
    const svc = services();
    await tool(svc)({
      what: "slides",
      format: "pptx",
      outline: FIRST,
      lookWhy: "for a LinkedIn audience",
    });
    const [open] = await svc.store.openOffers(THREAD, "pptx");
    expect(open!.detail.hints?.lookWhy).toBeUndefined();
  });

  it("against the workspace's default, the reason goes with Moe's suggestion; the card keeps the default", async () => {
    switchOn();
    const svc = services("ledger");
    const card = await offer(svc, {
      outline: FIRST,
      firstOutline: true,
      look: "editorial",
      lookWhy: "for a LinkedIn audience",
    });
    expect(card.look).toBe("ledger");
    expect(card.lookSuggested).toBe("editorial");
    expect(card.lookWhy).toEqual({ look: "editorial", why: "for a LinkedIn audience" });
  });

  it("once the analyst picks a look, Moe's reason is not shown against it", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, {
      outline: FIRST,
      firstOutline: true,
      look: "editorial",
      lookWhy: "for a LinkedIn audience",
    });
    const saved = fileOfferSchema.parse(
      await saveCard(svc, first.offerId, { cardVersion: 0, outline: keep(first), look: "ledger" })
    );
    expect(saved.look).toBe("ledger");
    expect(saved.lookWhy).toBeUndefined();
  });

  it("lookWhyOf ties the reason to Moe's look only", () => {
    const why = "for a board pack";
    expect(lookWhyOf(rec({ hints: { look: "ledger", lookWhy: why } }), "ledger", null)).toEqual({
      look: "ledger",
      why,
    });
    // The card shows another look (the deck type's, the default's): no reason against it.
    expect(
      lookWhyOf(rec({ hints: { look: "ledger", lookWhy: why } }), DEFAULT_LOOK, null)
    ).toBeNull();
    // A suggestion shown: the reason is the suggestion's.
    expect(
      lookWhyOf(rec({ hints: { lookSuggested: "ledger", lookWhy: why } }), "editorial", "ledger")
    ).toEqual({ look: "ledger", why });
    // The analyst's look (picked before): never Moe's reason.
    expect(
      lookWhyOf(rec({ hints: { look: "ledger", lookPicked: true, lookWhy: why } }), "ledger", null)
    ).toBeNull();
    expect(lookWhyOf(rec({ hints: { look: "ledger" } }), "ledger", null)).toBeNull();
  });

  it("make_file's look parameters say the reason is shown and that Moe never replaces a chosen style", () => {
    switchOn();
    const props = (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description: string }>;
      }
    ).properties;
    expect(props.lookWhy!.description).toMatch(/the card shows after the style's name/);
    expect(props.look!.description).toMatch(/one you name here never replaces it/);
  });
});
