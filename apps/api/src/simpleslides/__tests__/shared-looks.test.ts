/**
 * The shared looks (Classic and Editorial): each loads from the Bench and is offered, draws a sample deck in its own
 * colours, passes the Looks studio's checks on every sample page (contrast, fit, type), keeps to the font registry,
 * carries a line and real tags, and no two are near duplicates. The seven looks seeded 28 Nov and removed 4 Dec are no
 * longer offered: a kit that names one with no record frozen in it draws in Classic, and a deck made in one keeps the
 * record frozen in its kit (deck.ts withKitLook). No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { SLIDE_TEXT_FONTS, SlideLookSchema } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { lookCheckProblems } from "../../template-reader/template-to-look.js";
import { DEFAULT_LOOK, lookRecord, offeredLooks, withDeckLook } from "../bench/looks.js";
import { slidesKit } from "../bench/catalogue.js";
import { previewLook } from "../bench/look-studio.js";
import { SEED_LOOKS } from "../bench/seed.js";
import { YOUR_TEMPLATE_TAG } from "../bench/workspace-looks.js";
import { kitPalette, rebuildDeck } from "../deck.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const IDS = SEED_LOOKS.map(([id]) => id);

describe("the shared looks", () => {
  it("are classic, editorial, charter, atlas, noir, cobalt and ledger, each loaded from the Bench and offered, classic first", () => {
    expect(IDS).toEqual(["classic", "editorial", "charter", "atlas", "noir", "cobalt", "ledger"]);
    const offered = offeredLooks().map((l) => l.id);
    expect(offered[0]).toBe("classic");
    expect([...offered].sort()).toEqual([...IDS].sort());
    for (const id of IDS) expect(lookRecord(id)).not.toBeNull();
  });

  it.each(SEED_LOOKS)(
    "%s is a valid record with a line, real tags and registry faces",
    (_id, rec) => {
      expect(SlideLookSchema.safeParse(rec).success).toBe(true);
      expect(rec.when.length).toBeGreaterThan(40);
      expect(rec.tags.length).toBeGreaterThanOrEqual(3);
      expect(rec.tags).not.toContain(YOUR_TEMPLATE_TAG);
      expect(rec.kit.css ?? "").not.toMatch(/ss-look-logo/);
      for (const f of [rec.kit.font, rec.kit.title_font])
        if (f) expect(SLIDE_TEXT_FONTS as readonly string[]).toContain(f);
      expect(lookCheckProblems(rec)).toEqual([]);
    }
  );

  it.each(SEED_LOOKS)("%s draws a sample deck in its own colours", (id, rec) => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: id });
    expect(deck.slides.length).toBeGreaterThan(3);
    const ground = rec.palette.slides.ground;
    if (ground) expect(deck.css.toUpperCase()).toContain(ground.toUpperCase());
  });

  it.each(SEED_LOOKS)("%s passes the studio's checks on every sample page", (id) => {
    const p = previewLook(id);
    expect(p.found).toBe(true);
    expect(p.errors ?? []).toEqual([]);
    const failing = p.slides.flatMap((s) =>
      s.checks.filter((c) => !c.ok).map((c) => `${s.key} ${c.id}: ${c.why}`)
    );
    expect(failing).toEqual([]);
    expect(p.contrast.filter((c) => !c.ok)).toEqual([]);
  });

  it("no two looks are near duplicates (ground, title, accent and dark ground, and faces)", () => {
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const dist = (a?: string, b?: string) =>
      a && b ? Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]!)) : 999;
    const all = SEED_LOOKS.map(([id, r]) => ({ id, r }));
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i]!.r;
        const b = all[j]!.r;
        const keys = ["ground", "title", "accent", "darkGround"] as const;
        const close = keys.filter(
          (k) => dist(a.palette.slides[k], b.palette.slides[k]) < 40
        ).length;
        const sameFaces =
          (a.kit.font ?? "") === (b.kit.font ?? "") &&
          (a.kit.title_font ?? "") === (b.kit.title_font ?? "");
        expect(
          close === keys.length || (close >= 3 && sameFaces),
          `${all[i]!.id} ~ ${all[j]!.id}`
        ).toBe(false);
      }
  });

  // The seven seeded 28 Nov and removed 4 Dec.
  const REMOVED = [
    "broadsheet",
    "midnight",
    "scholar",
    "amber-slate",
    "treasury",
    "civic",
    "steel",
  ];

  it.each(REMOVED)(
    "%s is no longer seeded or offered, and a kit naming it with no frozen record draws exactly as classic",
    (id) => {
      expect(lookRecord(id)).toBeNull();
      expect(offeredLooks().map((l) => l.id)).not.toContain(id);
      expect(withDeckLook(id, () => JSON.stringify(slidesKit()))).toBe(
        withDeckLook(DEFAULT_LOOK, () => JSON.stringify(slidesKit()))
      );
      const classic = rebuildDeck(batteryWritten(), { ...KIT, look: DEFAULT_LOOK }).deck;
      const removed = rebuildDeck(batteryWritten(), { ...KIT, look: id }).deck;
      expect(removed.css).toBe(classic.css);
      expect(removed.slides.map((s) => s.html)).toEqual(classic.slides.map((s) => s.html));
    }
  );

  it("a deck made in a removed look keeps drawing in the record frozen in its kit", () => {
    // Made-up colours: what matters is that the frozen record, not the Bench, draws the deck.
    const frozen = SlideLookSchema.parse({
      name: "Frozen",
      when: "A record a deck froze into its kit before its look was removed.",
      tags: ["light"],
      palette: { slides: { ground: "#E7EAE1", title: "#26302B", accent: "#7A5C2E" } },
      kit: {},
    });
    const kit = { ...KIT, look: REMOVED[0]!, lookRecord: frozen };
    const { deck } = rebuildDeck(batteryWritten(), kit);
    expect(deck.css).toContain("--ground:#E7EAE1");
    expect(kitPalette(kit)).not.toBe(paletteOf(DEFAULT_LOOK));
    expect(deck.css).not.toBe(
      rebuildDeck(batteryWritten(), { ...KIT, look: DEFAULT_LOOK }).deck.css
    );
  });
});
