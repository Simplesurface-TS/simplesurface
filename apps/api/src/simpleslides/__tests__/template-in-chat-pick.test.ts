/**
 * Review of #1314: which file in the turn is the analyst's template. A .pptx attached or @-mentioned as material (an
 * old deck: "make a deck from this") is never read into a look nor forced onto the card; a .potx is a template; a .pptx
 * is one only when the analyst's words say so ("use my template", "this template"). A passing "the template" with no
 * file never switches the look.
 *
 * No database: the documents, the workspace's looks and the import are stand-ins (the read itself, against Postgres:
 * template-in-chat-db.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  docs: [] as { id: string; title: string; format: string; mimeType: string }[],
  looks: [] as unknown[],
  imported: [] as string[],
}));

vi.mock("../../db/with-rls.js", () => {
  // A query of the documents table: every stand-in document (the code filters to the ones attached).
  const rows = () => h.docs.map((d) => ({ ...d, sizeBytes: 10, storagePath: null }));
  const query = {
    from: () => query,
    where: () => query,
    limit: () => query,
    then: (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) =>
      Promise.resolve(rows()).then(ok, no),
  };
  return {
    withRLS: (_db: unknown, _who: unknown, fn: (tx: unknown) => unknown) =>
      fn({ select: () => query }),
  };
});
vi.mock("../bench/workspace-looks.js", async (orig) => ({
  ...((await orig()) as object),
  loadWorkspaceLooks: async () => h.looks,
}));
vi.mock("../template-import.js", async (orig) => ({
  ...((await orig()) as object),
  importTemplateLook: async (_db: unknown, _who: unknown, _ws: unknown, documentId: string) => {
    h.imported.push(documentId);
    return {
      ok: true,
      status: 201,
      body: { look: {}, checks: { fonts: [], contrastFixes: [], logo: false, source: "theme" } },
      saved: look(`ws-00000000-0000-4000-8000-0000000000${documentId.slice(-2)}`, "Imported"),
    };
  },
}));

import { templateForDeck, type TemplateDeps } from "../template-in-chat.js";

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const POTX = "application/vnd.openxmlformats-officedocument.presentationml.template";
const OLD_DECK = { id: "doc-d1", title: "Q2 board deck.pptx", format: "pptx", mimeType: PPTX };
const BRAND = { id: "doc-d2", title: "Acme_Brand.potx", format: "pptx", mimeType: POTX };

function look(id: string, name: string) {
  return {
    id,
    rec: { name, when: "w", tags: ["your-template"], palette: { slides: {} }, kit: {} },
    logo: null,
    sourceDocumentId: null,
    createdAt: "2026-11-26T00:00:00.000Z",
  };
}
const MINE = look("ws-00000000-0000-4000-8000-000000000001", "Acme Brand");

const deps = {
  db: {},
  who: { userId: "u", orgId: null },
  log: { warn: () => {} },
} as unknown as TemplateDeps;
const ask = (attached: string[], message: string) =>
  templateForDeck(deps, "ws", { attached, message });

beforeEach(() => {
  h.docs = [OLD_DECK, BRAND];
  h.looks = [MINE];
  h.imported = [];
});

describe("a .pptx in the turn is source material unless the analyst calls it their template", () => {
  it("an @-mentioned old deck with 'make a deck from this': nothing read, nothing in play (the default look stays)", async () => {
    expect(await ask([OLD_DECK.id], "make a deck from this")).toBeNull();
    expect(await ask([OLD_DECK.id], "Turn the Q2 board deck into a shorter one")).toBeNull();
    expect(h.imported).toEqual([]);
  });

  it("'use my template' with the .pptx attached: read into a look and offered", async () => {
    const out = await ask([OLD_DECK.id], "Make 6 slides on this, use my template");
    expect(h.imported).toEqual([OLD_DECK.id]);
    expect(out?.use).toMatchObject({ kind: "look", imported: true, file: OLD_DECK.title });
  });

  it("'this template' or 'as a template' makes an attached .pptx the template", async () => {
    await ask([OLD_DECK.id], "Make the deck in this template");
    await ask([OLD_DECK.id], "use the attached file as a template");
    expect(h.imported).toEqual([OLD_DECK.id, OLD_DECK.id]);
  });

  it("a .potx is a template whatever the words, and wins over a .pptx beside it", async () => {
    const out = await ask([OLD_DECK.id, BRAND.id], "make a deck from these");
    expect(h.imported).toEqual([BRAND.id]);
    expect(out?.use).toMatchObject({ kind: "look", file: BRAND.title });
  });
});

describe("no file: only the analyst's own template switches the look", () => {
  it("'follow the template we discussed' changes nothing", async () => {
    expect(await ask([], "follow the template we discussed")).toBeNull();
    expect(await ask([], "Use the template from last time for the slides")).toBeNull();
  });

  it("'use my template': the workspace's template look", async () => {
    expect((await ask([], "Use our company template please"))?.use).toMatchObject({
      kind: "look",
      lookId: MINE.id,
    });
  });

  it("'use my template' with none in the workspace: Moe says so", async () => {
    h.looks = [];
    expect((await ask([], "use my template"))?.use).toEqual({ kind: "none" });
  });
});
