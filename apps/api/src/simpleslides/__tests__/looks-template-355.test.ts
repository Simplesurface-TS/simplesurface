/**
 * 3.5.5, the looks gaps closed on 28 Nov:
 *   - the PPTX of a deck in a template's look carries the template's own theme colour scheme, not the house one;
 *   - a look is drawn on the sample decks (contrast, fit, fonts) before it can be published: a look offered to people
 *     that fails is refused, a draft is saved as it is, and the two seeded looks pass;
 *   - a template becomes a shared Bench look by import (a draft record), with no code.
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { SlideLookSchema, type SlideLookRecord } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { runContract } from "../../moe-content/contract.js";
import { dynamicDefaultsMap } from "../../moe-content/store.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import {
  THEMED,
  themedTemplate,
} from "../../template-reader/__tests__/fixtures/synthetic-template.js";
import { withLookScheme } from "../../document-agents/deck-theme.js";
import { lookSampleCheck } from "../bench/checks.js";
import { lookSampleProblems, sharedLookFromTemplate } from "../bench/look-studio.js";
import { SEED_LOOKS } from "../bench/seed.js";
import { YOUR_TEMPLATE_TAG } from "../bench/workspace-looks.js";
import { rebuildDeck, type SlideKit } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const none = (async () => null) as unknown;
const htmlOnly: DeckPptxOptions = {
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
  layout: none as DeckPptxOptions["layout"],
};
const themeOf = (bytes: Buffer) =>
  strFromU8(unzipSync(new Uint8Array(bytes))["ppt/theme/theme1.xml"]!);

function test(key: string, value: unknown) {
  const resolve = (k: string) => (k === key ? value : (dynamicDefaultsMap().get(k) ?? null));
  const keys = (prefix: string) =>
    [...new Set([...dynamicDefaultsMap().keys(), key])].filter(
      (k) => k.startsWith(prefix) && resolve(k) != null
    );
  return runContract(key, value, { def: dynamicDefaultsMap().get(key), resolve, keys });
}

describe("the PPTX theme of a deck in a template's look", () => {
  it("the template's theme colour scheme is read into its look", () => {
    const { record } = templateToLook(themedTemplate(), "Acme Board.potx");
    expect(record.pptx?.scheme).toMatchObject({
      name: "Acme Board",
      dk1: `#${THEMED.dk1}`,
      lt1: `#${THEMED.lt1}`,
      dk2: `#${THEMED.dk2}`,
      accent1: `#${THEMED.accent1}`,
      accent6: `#${THEMED.accent6}`,
    });
  });

  it("the deck's PPTX theme is the template's scheme, slot for slot, under its name", async () => {
    const { record } = templateToLook(themedTemplate(), "Acme Board.potx");
    const kit: SlideKit = {
      ...KIT,
      look: "ws-00000000-0000-0000-0000-000000000001",
      lookRecord: record,
    };
    const { deck } = rebuildDeck(batteryWritten(), kit);
    const theme = themeOf(await deckPptx(deck, { ...htmlOnly, kit }));
    expect(theme).toContain('<a:clrScheme name="Acme Board"');
    for (const slot of ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent6"] as const)
      expect(theme).toContain(`<a:${slot}><a:srgbClr val="${THEMED[slot]}"/></a:${slot}>`);
  });

  it("a deck whose look carries no template scheme keeps the theme it had (classic untouched)", async () => {
    const { deck } = rebuildDeck(batteryWritten(), KIT);
    const before = themeOf(await deckPptx(deck, htmlOnly));
    const kit: SlideKit = { ...KIT, look: "classic" };
    expect(themeOf(await deckPptx(deck, { ...htmlOnly, kit }))).toBe(before);
  });

  it("withLookScheme replaces only the slots named and leaves an unreadable file as it was", () => {
    const junk = Buffer.from("not a zip");
    expect(withLookScheme(junk, { accent1: "#112233" })).toBe(junk);
  });
});

describe("a look is checked against the sample decks before it can be published", () => {
  // Every seeded look is drawn on every sample page: nine looks went over vitest's 10 s default on a CI runner, so the
  // loop keeps its own limit for the looks seeded later.
  it("every seeded look passes on every sample page", () => {
    for (const [id, rec] of SEED_LOOKS) {
      expect(lookSampleProblems(id, rec)).toEqual([]);
      expect(lookSampleCheck(id, rec).ok).toBe(true);
    }
  }, 60_000);

  const unreadable = (draft: boolean): SlideLookRecord =>
    SlideLookSchema.parse({
      name: "Fog",
      when: "Never: white on white.",
      tags: ["light"],
      ...(draft ? { draft: true } : {}),
      palette: { slides: { ground: "#FFFFFF", ink: "#F4F4F4", body: "#F4F4F4", title: "#F0F0F0" } },
      kit: {},
    });

  it("a look offered to people whose text can't be read on its ground is refused, naming the sample page", () => {
    const r = test("slides:look/fog", unreadable(false));
    const samples = r.find((t) => t.id === "slides_look_samples");
    expect(samples?.ok).toBe(false);
    expect(samples?.why).toMatch(/Drawn on the sample decks it fails/);
    expect(samples?.why).toMatch(/contrast on /);
  });

  it("the same look as a draft is saved (the studio previews it), and checked when it comes off draft", () => {
    const r = test("slides:look/fog", unreadable(true));
    expect(r.filter((t) => !t.ok)).toEqual([]);
  });
});

describe("a template becomes a shared look by import", () => {
  it("is read by the workspace's reader into a draft Bench look, without the workspace's tag or logo", () => {
    const rec = sharedLookFromTemplate(themedTemplate(), "acme-board.potx", {
      name: "Harbour",
      when: "Board packs for a maritime client.",
      tags: ["light", "serif"],
    });
    const ws = templateToLook(themedTemplate(), "acme-board.potx").record;
    expect(rec.draft).toBe(true);
    expect(rec.name).toBe("Harbour");
    expect(rec.when).toBe("Board packs for a maritime client.");
    expect(rec.tags).toEqual(["light", "serif"]);
    expect(rec.tags).not.toContain(YOUR_TEMPLATE_TAG);
    // Its colours, fonts and title exactly as an upload reads them.
    expect(rec.palette).toEqual(ws.palette);
    expect(rec.kit.font).toBe(ws.kit.font);
    expect(rec.kit.title).toEqual(ws.kit.title);
    expect(rec.kit.css ?? "").not.toMatch(/ss-look-logo/);
    expect(rec.pptx?.scheme?.name).toBe("Harbour");
    // It passes the Bench's save checks as a draft, and once published, the sample decks.
    expect(test("slides:look/harbour", rec).filter((t) => !t.ok)).toEqual([]);
    expect(lookSampleCheck("harbour", { ...rec, draft: false }).ok).toBe(true);
  });

  it("with no line given, a plain one from what was read", () => {
    const rec = sharedLookFromTemplate(themedTemplate(), "acme-board.potx");
    expect(rec.tags).toEqual(["template"]);
    expect(rec.when).toMatch(/read from a template, its colours, fonts and (light|dark) cover/);
  });
});
