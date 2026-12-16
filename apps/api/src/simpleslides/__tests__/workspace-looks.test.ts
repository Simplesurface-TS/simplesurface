/**
 * Looks S7: a workspace's own looks resolve in that workspace only, are offered first, and a deck made in one exports a
 * PowerPoint set in the template's real faces.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { SimpleDeck } from "@simplesurface/shared";
import { DEFAULT_LOOK, lookRecord, offeredLooks, withLook } from "../bench/looks.js";
import { lookLogoHtml } from "../bench/look-logo.js";
import {
  distinctLookName,
  inWorkspaceLooks,
  isWorkspaceLookId,
  workspaceLook,
  wsLookId,
  type WorkspaceLook,
} from "../bench/workspace-looks.js";
import { deckPptx } from "../export-pptx.js";
import { applyLook, kitPalette, rebuildDeck } from "../deck.js";
import { lookPalette, paletteOf, slideTheme } from "../../slide-maker/theme.js";
import { canReadAgainInPlace, lookOfSameFile } from "../template-import.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import {
  paintedTemplate,
  themedTemplate,
} from "../../template-reader/__tests__/fixtures/synthetic-template.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";

const lookOf = (row: string, bytes: Uint8Array, file: string): WorkspaceLook => ({
  id: wsLookId(row),
  rec: templateToLook(bytes, file).record,
  logo: null,
  sourceDocumentId: null,
  createdAt: new Date(0).toISOString(),
});
const A = lookOf("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", themedTemplate(), "Alpha.potx");
const B = lookOf("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", paintedTemplate(), "Beta.pptx");

describe("workspace looks", () => {
  it("ids are ws-<uuid>", () => {
    expect(isWorkspaceLookId(A.id)).toBe(true);
    expect(isWorkspaceLookId("ws-nope")).toBe(false);
    expect(isWorkspaceLookId(DEFAULT_LOOK)).toBe(false);
  });

  it("resolve in their own workspace, first in the offer, under the template tag", () => {
    inWorkspaceLooks(WS_A, [A], () => {
      expect(lookRecord(A.id)?.name).toBe("Alpha");
      const offered = offeredLooks();
      expect(offered[0]).toMatchObject({ id: A.id, name: "Alpha" });
      expect(offered[0]!.tags).toContain("your-template");
      expect(offered[0]!.swatches.length).toBeGreaterThanOrEqual(3);
      expect(offered.some((l) => l.id === DEFAULT_LOOK)).toBe(true);
    });
  });

  it("another workspace's look never resolves (cross-workspace access refused)", () => {
    inWorkspaceLooks(WS_B, [B], () => {
      expect(lookRecord(A.id)).toBeNull();
      expect(workspaceLook(A.id)).toBeNull();
      expect(offeredLooks().map((l) => l.id)).not.toContain(A.id);
      expect(lookRecord(B.id)?.name).toBe("Beta");
    });
  });

  it("outside a workspace nothing is added: today's catalogue exactly", () => {
    expect(lookRecord(A.id)).toBeNull();
    // The Bench's catalogue alone (classic first, then its published looks), no workspace look in it.
    const ids = offeredLooks().map((l) => l.id);
    expect(ids[0]).toBe(DEFAULT_LOOK);
    expect(ids.filter((id) => id.startsWith("ws-"))).toEqual([]);
  });
});

describe("a template read again (27 Nov rewalk: one look per template, updated in place)", () => {
  it("a deck switched into a workspace look keeps drawing in it after the look is read again under the same id", () => {
    // The look as first read (Alpha's colours), and as read again in place: same id, another template's colours.
    const before: WorkspaceLook = A;
    const after: WorkspaceLook = { ...B, id: A.id, rec: { ...B.rec, name: "Alpha" } };
    const deck = rebuildDeck(batteryWritten(), KIT).deck;
    const { drawnBefore, kit } = inWorkspaceLooks(WS_A, [before], () => {
      const out = applyLook(deck, KIT, A.id, [DEFAULT_LOOK, A.id]);
      if ("refused" in out) throw new Error(out.refused);
      return { drawnBefore: rebuildDeck(out.deck, out.kit).deck, kit: out.kit };
    });
    // The kit froze the record it was drawn with.
    expect(kit.lookRecord).toEqual(before.rec);
    const drawnAfter = inWorkspaceLooks(WS_A, [after], () => rebuildDeck(drawnBefore, kit).deck);
    expect(drawnAfter.css).toBe(drawnBefore.css);
    // A deck made in it now takes the look as read again.
    const fresh = inWorkspaceLooks(WS_A, [after], () => {
      const out = applyLook(deck, KIT, A.id, [DEFAULT_LOOK, A.id]);
      if ("refused" in out) throw new Error(out.refused);
      return rebuildDeck(out.deck, out.kit).deck;
    });
    expect(fresh.css).not.toBe(drawnBefore.css);
  });

  it("the palette by a workspace look's id is its record as it is now, not one kept from before it was read again", () => {
    // Review of #1319: slideTheme kept a look's palette under its id, so a warm instance drew a deck made after the
    // re-read (make.ts paletteOf, the card's pages and thumbnails, the PPTX's theme colours) in the old colours.
    const after: WorkspaceLook = { ...B, id: A.id, rec: { ...B.rec, name: "Alpha" } };
    const old = inWorkspaceLooks(WS_A, [A], () => paletteOf(A.id));
    expect(old).toEqual(lookPalette(A.rec));
    inWorkspaceLooks(WS_A, [after], () => {
      expect(slideTheme(A.id)).toEqual(lookPalette(after.rec));
      expect(paletteOf(A.id)).not.toEqual(old);
      expect(paletteOf(A.id).accent).toBe(lookPalette(after.rec).accent);
      expect(kitPalette({ look: A.id })).toEqual(lookPalette(after.rec));
    });
    // A Bench look (not a workspace look) is kept under its id exactly as before: the same object each time.
    expect(lookRecord("editorial")).not.toBeNull();
    expect(slideTheme("editorial")).toBe(slideTheme("editorial"));
  });

  it("a look whose logo changes is never replaced in place: a kit with no logo frozen draws the look's logo as it is now", () => {
    const LOGO = "data:image/png;base64,iVBORw0KGgo=";
    const deck = rebuildDeck(batteryWritten(), KIT).deck;
    // A deck in the look while it had no logo: its kit froze the record, and no logo.
    const { drawn, kit } = inWorkspaceLooks(WS_A, [A], () => {
      const out = applyLook(deck, KIT, A.id, [DEFAULT_LOOK, A.id]);
      if ("refused" in out) throw new Error(out.refused);
      return { drawn: rebuildDeck(out.deck, out.kit).deck, kit: out.kit };
    });
    expect(kit.lookLogo).toBeUndefined();
    const html = (d: SimpleDeck) => d.slides.map((s) => s.html).join("");
    expect(html(drawn)).not.toContain("ss-look-logo");
    // Were the same look to gain a logo in place, that deck would draw it on its next change: so it is not replaced.
    const withLogo = inWorkspaceLooks(
      WS_A,
      [{ ...A, logo: LOGO }],
      () => rebuildDeck(drawn, kit).deck
    );
    expect(html(withLogo)).toContain("ss-look-logo");
    expect(canReadAgainInPlace({ logo: null }, LOGO)).toBe(false);
    expect(canReadAgainInPlace({ logo: LOGO }, null)).toBe(false);
    expect(canReadAgainInPlace({ logo: LOGO }, LOGO)).toBe(true);
    expect(canReadAgainInPlace({ logo: null }, null)).toBe(true);
  });

  it("the same file uploaded again finds the look read from its earlier upload (rewalk 2, 27 Nov: (2) copies)", () => {
    // "Upload a template" stores every upload as a new document: the same file comes back under a new id.
    const looks = [
      { id: "ws-new", sourceDocumentId: "doc-other" },
      { id: "ws-old", sourceDocumentId: "doc-first-upload" },
      { id: "ws-none", sourceDocumentId: null },
    ];
    // Its bytes match the first upload's: that look is the one read again.
    expect(lookOfSameFile(looks, "doc-second-upload", new Set(["doc-first-upload"]))?.id).toBe(
      "ws-old"
    );
    // The same document read again (picked from the workspace's files) finds its own look first.
    expect(lookOfSameFile(looks, "doc-other", new Set(["doc-first-upload"]))?.id).toBe("ws-new");
    // Another file (no document with its bytes): no look, so it becomes a new one.
    expect(lookOfSameFile(looks, "doc-second-upload", new Set())).toBeNull();
    // Several earlier uploads of it: the newest look (looks come newest first).
    const twice = [
      { id: "ws-copy", sourceDocumentId: "doc-b" },
      { id: "ws-orig", sourceDocumentId: "doc-a" },
    ];
    expect(lookOfSameFile(twice, "doc-c", new Set(["doc-a", "doc-b"]))?.id).toBe("ws-copy");
  });

  it("a look from another file never takes a name the workspace shows: (2), (3), within 60 characters", () => {
    expect(distinctLookName("Acme", ["Beta"])).toBe("Acme");
    expect(distinctLookName("Acme", ["acme"])).toBe("Acme (2)");
    expect(distinctLookName("Acme", ["Acme", "Acme (2)"])).toBe("Acme (3)");
    const long = "x".repeat(60);
    const named = distinctLookName(long, [long]);
    expect(named).toHaveLength(60);
    expect(named.endsWith(" (2)")).toBe(true);
  });
});

describe("the template's logo", () => {
  const LOGO = "data:image/png;base64,iVBORw0KGgo=";
  const withLogo = { ...A, logo: LOGO };
  it("is drawn in its own workspace's look only", () => {
    inWorkspaceLooks(WS_A, [withLogo], () => {
      expect(withLook(withLogo.rec, () => lookLogoHtml(), withLogo.id)).toContain(LOGO);
      expect(lookLogoHtml()).toBe("");
    });
    inWorkspaceLooks(WS_B, [B], () =>
      expect(withLook(withLogo.rec, () => lookLogoHtml(), withLogo.id)).toBe("")
    );
  });
  it("a logo that is not a PNG data URI is never drawn", () => {
    const bad = { ...A, logo: 'data:image/png;base64,x" onerror="alert(1)' };
    inWorkspaceLooks(WS_A, [bad], () =>
      expect(withLook(bad.rec, () => lookLogoHtml(), bad.id)).toBe("")
    );
  });
});

describe("a deck made in a workspace look exports PPTX in the template's real faces", () => {
  const files = (b: Buffer) => unzipSync(new Uint8Array(b));
  const themeXml = (f: Record<string, Uint8Array>) =>
    Object.keys(f)
      .filter((k) => /^ppt\/theme\/theme\d+\.xml$/.test(k))
      .map((k) => strFromU8(f[k]!))
      .join("\n");
  const base: SimpleDeck = rebuildDeck(batteryWritten(), KIT).deck;
  const noRenderer = {
    layout: async () => null,
    render: async () => null,
    measure: async () => null,
  } as unknown as Parameters<typeof deckPptx>[1];

  it("Verdana, the painted template's face, not the screen's", async () => {
    // The deck's stylesheet is the house CSS with the look's kit CSS after it (frame.ts houseCss).
    const deck = { ...base, css: `${base.css}\n${B.rec.kit.css}` };
    const theme = themeXml(files(await deckPptx(deck, noRenderer)));
    expect(theme).toContain('typeface="Verdana"');
    const slides = Object.entries(files(await deckPptx(deck, noRenderer)))
      .filter(([k]) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .map(([, v]) => strFromU8(v))
      .join("");
    expect(slides).toContain('typeface="Verdana"');
    expect(slides).not.toContain(`typeface="${B.rec.kit.font}"`);
  });

  it("a deck in no workspace look exports exactly as before", async () => {
    const before = themeXml(files(await deckPptx(base, noRenderer)));
    expect(before).not.toContain("Verdana");
  });
});
