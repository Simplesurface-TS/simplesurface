/**
 * Looks S7, a new deck in the workspace's template look: the card lists the workspace's own looks (its templates,
 * `ws-…`), a `ws-` look picked on the card or set as the workspace's default is the deck's at Start, and the deck built
 * in it is drawn in that look (its record and its logo frozen into the deck's kit), not classic. Each request that
 * offers, saves or starts a card runs in the workspace's looks (routes/moe/files.ts → inSvcLooks), as these do. No
 * database, no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";
import {
  createOffer,
  inSvcLooks,
  saveCard,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { DEFAULT_LOOK } from "../../simpleslides/bench/looks.js";
import {
  inWorkspaceLooks,
  wsLookId,
  type WorkspaceLook,
} from "../../simpleslides/bench/workspace-looks.js";
import { freezeLook, rebuildDeck, type SlideKit } from "../../simpleslides/deck.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import { themedTemplate } from "../../template-reader/__tests__/fixtures/synthetic-template.js";
import { batteryWritten, KIT } from "../../simpleslides/__tests__/fixtures/deck-v2.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { OutlineIn } from "../deck-material.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const LOGO = "data:image/png;base64,iVBORw0KGgo=";
const ACME: WorkspaceLook = {
  id: wsLookId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
  rec: { ...templateToLook(themedTemplate(), "Acme.potx").record, name: "Acme" },
  logo: LOGO,
  sourceDocumentId: null,
  createdAt: new Date(0).toISOString(),
};
const OTHER_WS = "99999999-9999-4999-8999-999999999999";

const RESEARCHED: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];

const switchOn = () => {
  const on: [string, unknown][] = [["setting:slides.simpleslides", 1]];
  const snap: Snapshot = {
    version: 991,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, JSON.stringify(v)])),
  };
  setSnapshot(snap);
};
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

/** The chat's services, reading this workspace's own looks as the route does (another workspace reads none). */
const services = (defaultLook: string | null = null) =>
  fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    defaultLook: async () => defaultLook,
    workspaceLooks: async (ws) => (ws === WS ? [ACME] : []),
  }).svc;

/** The card, offered as POST /moe/files/offer offers it: in the workspace's looks. */
const offer = (svc: FileServices) =>
  inSvcLooks(svc, WS, async () =>
    fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        request: { what: "slides on the German pod market" },
        hints: { outline: RESEARCHED },
      })
    )
  );

/** Start, as POST /moe/files/jobs starts it (in `ws`'s looks), and the look the job was given. */
const started = async (svc: FileServices, offerId: string, look?: string, ws = WS) => {
  const job = (await inSvcLooks(svc, ws, () =>
    startJob(svc, offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      ...(look ? { look } : {}),
    })
  )) as { id: string };
  const answers = (await svc.store.getJob(job.id))!.detail.answers;
  await vi.waitFor(
    async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return answers;
};

describe("a new deck's card offers the workspace's template looks", () => {
  it("lists them first; the card's own look is unchanged (classic: no default is set by having one)", async () => {
    switchOn();
    const card = await offer(services());
    expect(card.looks?.[0]).toMatchObject({ id: ACME.id, name: "Acme" });
    expect(card.looks?.[0]?.tags).toContain("your-template");
    expect(card.look).toBe(DEFAULT_LOOK);
  });
});

describe("Start takes a template look", () => {
  it("picked on the card (saved) or sent at Start, it is the job's look", async () => {
    switchOn();
    const svc = services();
    const card = await offer(svc);
    await inSvcLooks(svc, WS, () =>
      saveCard(svc, card.offerId, {
        cardVersion: 0,
        outline: card.outline!.map((r) => ({ id: r.id, title: r.title })),
        look: ACME.id,
      })
    );
    expect((await started(svc, card.offerId)).look).toBe(ACME.id);
    const sent = await offer(svc);
    expect((await started(svc, sent.offerId, ACME.id)).look).toBe(ACME.id);
  }, 60_000);

  it("the workspace's default look, when it is one of its templates", async () => {
    switchOn();
    const svc = services(ACME.id);
    const card = await offer(svc);
    expect(card.look).toBe(ACME.id);
    expect((await started(svc, card.offerId)).look).toBe(ACME.id);
  }, 60_000);

  it("another workspace's template look is not one: classic", async () => {
    switchOn();
    const svc = services();
    const card = await offer(svc);
    // Started in another workspace's looks scope (it has none of this one's): the id resolves to nothing.
    expect((await started(svc, card.offerId, ACME.id, OTHER_WS)).look).toBe(DEFAULT_LOOK);
  }, 60_000);
});

describe("the deck built in a template look is drawn in it, not classic", () => {
  it("its kit freezes the template's record (fonts, colours) and logo; it draws so even once the look is gone", () => {
    const classic = rebuildDeck(batteryWritten(), KIT).deck;
    const kit: SlideKit = inWorkspaceLooks(WS, [ACME], () => ({
      ...KIT,
      look: ACME.id,
      ...freezeLook(ACME.id),
    }));
    expect(kit.lookRecord?.name).toBe("Acme");
    expect(kit.lookLogo).toBe(LOGO);
    const inLook = inWorkspaceLooks(WS, [ACME], () => rebuildDeck(batteryWritten(), kit).deck);
    expect(inLook.css).not.toBe(classic.css);
    // The template's faces are the stylesheet's (its kit's text face), and its own kit CSS follows the house rules.
    expect(inLook.css).toContain(`--ss-font-text:"${ACME.rec.kit.font}"`);
    if (ACME.rec.kit.css?.trim()) expect(inLook.css).toContain(ACME.rec.kit.css.trim());
    expect(inLook.slides[0]!.html).toContain(`src="${LOGO}"`);
    // The template's look deleted (no workspace scope): the deck still draws in it, logo and all.
    const later = rebuildDeck(batteryWritten(), kit).deck;
    expect(later.css).toBe(inLook.css);
    expect(later.slides.map((s) => s.html)).toEqual(inLook.slides.map((s) => s.html));
  });

  it("a classic deck's kit is as before: no look record, no logo", () => {
    expect(freezeLook(DEFAULT_LOOK)).toEqual({});
    expect(inWorkspaceLooks(WS, [ACME], () => freezeLook("editorial"))).not.toHaveProperty(
      "lookLogo"
    );
  });
});
