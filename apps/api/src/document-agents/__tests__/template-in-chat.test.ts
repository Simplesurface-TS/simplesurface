/**
 * Looks S7 wired (walk 26 Nov, brief 3): the analyst's template in the chat. The look they asked for is the new deck
 * card's look over the workspace's default and over the look an open card showed, never over one they picked on a
 * card; and Moe hears what of the template the card applies, from what code read (templateLines), never a stock claim.
 *
 * No database, no paid call. (The template read itself: simpleslides/__tests__/template-in-chat-db.test.ts.)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema, type FileOffer } from "@simplesurface/shared";

const MINE = vi.hoisted(() => ({
  id: "ledger",
  name: "Acme Brand",
  when: "Your template, Acme Brand.",
  tags: ["your-template"],
  swatches: ["#000000"],
}));
vi.mock("../../simpleslides/bench/looks.js", async (orig) => {
  const real = (await orig()) as {
    offeredLooks: () => { id: string; name: string; when: string; tags: string[] }[];
  };
  return {
    ...real,
    offeredLooks: () => [...real.offeredLooks().filter((l) => l.id !== MINE.id), MINE],
  };
});

import { createOffer, saveCard, type FileServices } from "../../lib/file-jobs.js";
import { makeFileTool, templateLines } from "../make-file.js";
import type { TemplateUse } from "../../simpleslides/template-in-chat.js";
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
];

const switchOn = () => {
  const on: [string, unknown][] = [["setting:slides.simpleslides", 1]];
  setSnapshot({
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, JSON.stringify(v)])),
  } satisfies Snapshot);
};
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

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
      request: { what: "slides" },
      hints,
    })
  );

const USE: Extract<TemplateUse, { kind: "look" }> = {
  kind: "look",
  lookId: MINE.id,
  name: MINE.name,
  file: "Acme Brand.potx",
  imported: true,
  fontsShown: ["Inter"],
  coloursAdjusted: 2,
  logo: true,
};

describe("the look the analyst asked for in the chat is the card's", () => {
  it("over the workspace's default (Moe's own pick is only a suggestion there, as before)", async () => {
    switchOn();
    const asked = await offer(services("editorial"), {
      outline: FIRST,
      firstOutline: true,
      look: MINE.id,
      lookAsked: true,
    });
    expect(asked.look).toBe(MINE.id);
    expect(asked.lookSuggested).toBeUndefined();
    // Unchanged: a look Moe names on his own is a suggestion beside the workspace's default.
    const moes = await offer(services("editorial"), { outline: FIRST, look: MINE.id });
    expect(moes.look).not.toBe(MINE.id);
    expect(moes.lookSuggested).toBe(MINE.id);
  });

  it("over the look the open card showed; then the researched card keeps it", async () => {
    switchOn();
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, look: "editorial" });
    const asked = await offer(svc, {
      outline: FIRST,
      firstOutline: true,
      look: MINE.id,
      lookAsked: true,
    });
    expect(asked.look).toBe(MINE.id);
    const researched = await offer(svc, { outline: RESEARCHED });
    expect(researched.look).toBe(MINE.id);
  });

  it("never over a look the analyst picked on the card: theirs stays, the template's is a suggestion", async () => {
    switchOn();
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true });
    await saveCard(svc, first.offerId, {
      cardVersion: 0,
      outline: first.outline!.map((r) => ({ id: r.id, title: r.title })),
      look: "editorial",
    });
    const asked = await offer(svc, {
      outline: FIRST,
      firstOutline: true,
      look: MINE.id,
      lookAsked: true,
    });
    expect(asked.look).toBe("editorial");
    expect(asked.lookSuggested).toBe(MINE.id);
  });
});

describe("Moe says what of the template was applied, and only that", () => {
  const card = (look: string): FileOffer =>
    ({
      offerId: "00000000-0000-4000-8000-0000000000f1",
      format: "pptx",
      outline: [{ id: "r1", title: "Growth held", from: {} }],
      look,
      looks: [MINE, { id: "editorial", name: "Editorial", when: "w", tags: [], swatches: [] }],
    }) as unknown as FileOffer;
  const words = (look: string, use: TemplateUse | undefined) =>
    templateLines(card(look), use, {
      template_applied: "APPLIED {{look}}",
      template_not_applied: "SUGGESTED {{look}} KEPT {{kept}}",
      template_imported: "IMPORTED {{file}}",
      template_fonts: "FONTS {{fonts}}",
      template_fonts_kept: "FONTS KEPT",
      template_colours: "COLOURS {{count}}",
      template_logo: "LOGO",
      template_no_logo: "NO LOGO",
      template_say: "SAY",
      template_unread: "UNREAD {{file}}: {{why}}",
      template_none: "NONE",
    } as never);

  it("applied: the look, read just now, the faces shown, the colours made readable, the logo", () => {
    expect(words(MINE.id, USE)).toEqual([
      'APPLIED "Acme Brand"',
      'IMPORTED "Acme Brand.potx"',
      "FONTS Inter",
      "COLOURS 2",
      "LOGO",
      "SAY",
    ]);
  });

  it("no logo is never claimed; faces kept say so; nothing unknown is said", () => {
    const lines = words(MINE.id, {
      ...USE,
      imported: false,
      fontsShown: [],
      coloursAdjusted: 0,
      logo: false,
    });
    expect(lines).toEqual(['APPLIED "Acme Brand"', "FONTS KEPT", "NO LOGO", "SAY"]);
    expect(words(MINE.id, { ...USE, fontsShown: null, coloursAdjusted: null })).not.toContain(
      "FONTS KEPT"
    );
  });

  it("only suggested: says the card keeps the analyst's look", () => {
    expect(words("editorial", USE)).toEqual(['SUGGESTED "Acme Brand" KEPT "Editorial"']);
  });

  it("a file that can't be read, or no template at all, says so; no template in play says nothing", () => {
    expect(words("editorial", { kind: "unread", file: "x.pptx", why: "too large" })).toEqual([
      'UNREAD "x.pptx": too large',
    ]);
    expect(words("editorial", { kind: "none" })).toEqual(["NONE"]);
    expect(words(MINE.id, undefined)).toEqual([]);
  });

  it("reaches Moe in make_file's result, with the card's real look, and replaces the stock template line", async () => {
    switchOn();
    const svc = services();
    const tool = makeFileTool({
      offer: async (format, request, hints) => {
        const out = await createOffer(svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: DOC_ID,
          format: format ?? "pptx",
          ...(request ? { request } : {}),
          hints: { ...hints, look: MINE.id, lookAsked: true },
        });
        return typeof out.status === "number" ? out : { ...out, template: USE };
      },
    });
    const said = await tool({
      format: "pptx",
      what: "slides in my template",
      outline: FIRST,
      firstOutline: true,
    });
    expect(said.text).toContain(
      `The card's style is "Acme Brand", read from the analyst's own template`
    );
    expect(said.text).toContain("On screen its fonts are shown as Inter");
    expect(said.text).toContain("Its logo was read");
    expect(said.text).not.toContain(
      "the style read from the analyst's own template (Your templates)"
    );
  });
});
