/**
 * The looks engine (S1): a deck's look is a `slides:look/<id>` record on the Bench. Classic and editorial are seeded;
 * a deck in editorial is drawn in its colours and kit; an id nothing knows is drawn in classic; a draft look is not
 * offered; the Bench's checks hold a look's CSS and colours and keep classic and any look a deck type names.
 */
import { describe, expect, it } from "vitest";
import { SlideLookSchema, slidesKey, slidesKeyMeta, slidesKeyParts } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { runContract } from "../../moe-content/contract.js";
import { dynamicDefaultsMap } from "../../moe-content/store.js";
import { lookOf, paletteOf, slideLooks, slideTheme } from "../../slide-maker/theme.js";
import { slidesKit } from "../bench/catalogue.js";
import {
  allLooks,
  DEFAULT_LOOK,
  lookRecord,
  offeredLooks,
  withDeckLook,
  withLook,
} from "../bench/looks.js";
import { SEED_LOOKS } from "../bench/seed.js";
import { rebuildDeck, type SlideKit } from "../deck.js";
import { houseCss, typeOf } from "../frame.js";
import { FONT_FACES } from "../house-fonts.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

/** Newsreader's embedded upright rule at a weight (S2's registry embeds a title face at the title's weight and 600). */
const newsreaderAt = (w: number) =>
  FONT_FACES["Newsreader"]!.split("\n").find((r) => r.includes(`font-weight:${w};`))!;

function test(key: string, value: unknown, drafts: Record<string, unknown> = {}) {
  const all = { ...drafts, [key]: value };
  const resolve = (k: string) => (k in all ? all[k] : (dynamicDefaultsMap().get(k) ?? null));
  const keys = (prefix: string) =>
    [...new Set([...dynamicDefaultsMap().keys(), ...Object.keys(all)])].filter(
      (k) => k.startsWith(prefix) && resolve(k) != null
    );
  return runContract(key, value, { def: dynamicDefaultsMap().get(key), resolve, keys });
}
const failed = (r: ReturnType<typeof test>) => r.filter((t) => !t.ok);

const editorial = () => lookRecord("editorial")!;

describe("the look records", () => {
  it("are a slides key of their own, checked against the look schema", () => {
    expect(slidesKeyParts("slides:look/editorial")).toEqual({ kind: "look", id: "editorial" });
    expect(slidesKeyParts("slides:look/Bad_Id")).toBeNull();
    expect(slidesKeyParts(`slides:look/${"a".repeat(41)}`)).toBeNull();
    expect(slidesKeyMeta("slides:look/editorial")?.label).toBe("Deck look: editorial");
    for (const [, rec] of SEED_LOOKS) expect(SlideLookSchema.safeParse(rec).success).toBe(true);
  });

  it("offers classic first, then the others; a draft is listed for the admin only", () => {
    // Classic first, then the shared looks by name (seed.ts SEED_LOOKS).
    const byName = SEED_LOOKS.filter(([id]) => id !== "classic")
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id]) => id);
    expect(offeredLooks().map((l) => l.id)).toEqual(["classic", ...byName]);
    const c = offeredLooks()[0]!;
    expect(c.name).toBe("Classic");
    expect(c.swatches.length).toBeGreaterThanOrEqual(4);
    expect(c.swatches.length).toBeLessThanOrEqual(6);
    for (const s of c.swatches) expect(s).toMatch(/^#[0-9A-F]{6}$/);
    expect(slideLooks()).toEqual(["classic", ...byName]);
    expect(allLooks().every((l) => !l.draft)).toBe(true);
  });

  it("classic's seed palette names the theme skill's colours", () => {
    const classic = lookRecord(DEFAULT_LOOK)!;
    expect(classic.kit).toEqual({});
    expect({ ...slideTheme().slides }).toEqual(classic.palette.slides);
    expect(slideTheme().series).toEqual(classic.palette.series);
  });
});

describe("a look's palette", () => {
  it("classic is the theme itself, the same object, as before the engine", () => {
    expect(paletteOf("classic")).toBe(slideTheme());
    expect(paletteOf(undefined)).toBe(slideTheme());
    expect(slideTheme("classic")).toBe(slideTheme());
  });

  it("editorial lays its tokens and series onto the theme (slideTheme no longer reads classic for every look)", () => {
    const p = paletteOf("editorial");
    expect(p).not.toBe(slideTheme());
    expect(p.slides?.ground).toBe("#F3EFE6");
    expect(p.slides?.title).toBe("#1F221E");
    expect(p.slides?.highlight).toBe("#E9CF5C");
    expect(p.series[0]).toBe("#1F221E");
    // What it leaves out is the theme's.
    expect(p.rating).toEqual(slideTheme().rating);
    expect(paletteOf("editorial")).toBe(p);
  });

  it("an unknown look, or none, is classic", () => {
    expect(lookOf("no-such-look")).toBe("classic");
    expect(lookOf(undefined)).toBe("classic");
    expect(lookOf(42)).toBe("classic");
    expect(lookOf("editorial")).toBe("editorial");
    expect(paletteOf("no-such-look")).toBe(slideTheme());
    expect(lookRecord("no-such-look")).toBeNull();
  });
});

describe("the kit in a look's run", () => {
  it("outside a run, and in classic, is the Bench's slides:kit as before", () => {
    const before = JSON.stringify(slidesKit());
    expect(withDeckLook("classic", () => JSON.stringify(slidesKit()))).toBe(before);
    expect(withDeckLook("no-such-look", () => JSON.stringify(slidesKit()))).toBe(before);
    expect(withDeckLook(undefined, () => JSON.stringify(slidesKit()))).toBe(before);
  });

  it("in editorial is its kit over slides:kit: serif titles, tracked capitals, its CSS after the kit's", () => {
    const k = withLook(editorial(), () => slidesKit(), "editorial");
    expect(k.font).toBe("Geist");
    expect(k.title_font).toBe("Newsreader");
    expect(k.caps).toBe("upper");
    expect(k.label_row).toEqual({ size: 11, tracking: 0.22 });
    expect(k.title).toEqual({ size: 40, weight: 400 });
    expect(k.css).toContain(".ss-title em{font-style:italic");
    const css = withLook(editorial(), () => houseCss(paletteOf("editorial")), "editorial");
    expect(css).toContain(newsreaderAt(400));
    expect(css).toContain(newsreaderAt(600));
    // S2's title slot: the face is declared once as --ss-font-title, which the titles are set in.
    expect(css).toContain('--ss-font-title:"Newsreader", Georgia');
    expect(css).toContain("font-family:var(--ss-font-title)");
    expect(typeOf(css).families).toContain("Newsreader");
  });
});

describe("a deck redrawn in a look", () => {
  const written = batteryWritten({ pages: 3 });

  it("editorial: the deck's stylesheet carries editorial's colours, faces and kit", () => {
    const kit: SlideKit = { ...KIT, look: "editorial" };
    const { deck } = rebuildDeck(written, kit);
    expect(deck.css).toContain("--ground:#F3EFE6");
    expect(deck.css).toContain("--title:#1F221E");
    expect(deck.css).toContain("--highlight:#E9CF5C");
    expect(deck.css).toContain("--d-accent:#E9CF5C");
    expect(deck.css).toContain(".ss-ground-dark:not(:has(.ss-table))");
    expect(deck.css).toContain(newsreaderAt(400));
    expect(deck.slides.length).toBe(written.slides.length);
    for (const s of deck.slides) expect(s.html.length).toBeGreaterThan(0);
  });

  it("an unknown look draws exactly as classic", () => {
    const classic = rebuildDeck(written, KIT).deck;
    const unknown = rebuildDeck(written, { ...KIT, look: "no-such-look" }).deck;
    expect(unknown.css).toBe(classic.css);
    expect(unknown.slides.map((s) => s.html)).toEqual(classic.slides.map((s) => s.html));
  });
});

describe("the Bench's checks on a look", () => {
  // A look's save check draws it on the sample decks (#1352), once per seeded look: nine looks came close to vitest's
  // 10 s default on a CI runner, so the loop keeps its own limit for the looks seeded later.
  it("the seeds pass", () => {
    for (const [id, rec] of SEED_LOOKS)
      expect(failed(test(slidesKey("look", id), rec))).toEqual([]);
  }, 60_000);

  it("refuses CSS that loads anything, a face outside the kit, a size off the scale, a colour not #RRGGBB", () => {
    const base = editorial();
    const url = {
      ...base,
      kit: { ...base.kit, css: ".ss-x{background:url(https://x.test/a.png)}" },
    };
    expect(failed(test("slides:look/x", url)).map((t) => t.id)).toContain("slides_kit");
    const face = { ...base, kit: { ...base.kit, css: '.ss-x{font-family:"Comic Sans MS"}' } };
    expect(failed(test("slides:look/x", face)).map((t) => t.id)).toContain("slides_kit");
    const size = { ...base, kit: { ...base.kit, css: ".ss-x{font-size:31px}" } };
    expect(failed(test("slides:look/x", size)).map((t) => t.id)).toContain("slides_kit");
    const hex = { ...base, palette: { ...base.palette, slides: { ground: "cream" } } };
    expect(failed(test("slides:look/x", hex)).map((t) => t.id)).toContain("slides_schema");
  });

  it("classic can't be removed; a look a deck type names can't be removed; another can", () => {
    expect(failed(test("slides:look/classic", null)).map((t) => t.id)).toEqual(["slides_refs"]);
    const deck = dynamicDefaultsMap().get("slides:deck/general") as Record<string, unknown>;
    const named = test("slides:look/editorial", null, {
      "slides:deck/general": { ...deck, look: "editorial" },
    });
    expect(failed(named).map((t) => t.id)).toEqual(["slides_refs"]);
    expect(failed(test("slides:look/editorial", null))).toEqual([]);
  });

  it("a deck type naming a look that does not exist is refused", () => {
    const deck = dynamicDefaultsMap().get("slides:deck/general") as Record<string, unknown>;
    const r = test("slides:deck/general", { ...deck, look: "no-such-look" });
    expect(
      failed(r)
        .map((t) => t.why)
        .join(" ")
    ).toContain("look no-such-look");
  });
});
