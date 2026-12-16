/**
 * Looks engine PR-B: a deck made in (or switched to) a look keeps the look's record in its kit, so a later Bench edit
 * to the look never restyles it; a classic deck, and every deck made before, keeps the live path. The look's picture
 * style reaches the picture prompt; the stylesheet caches keep many looks without emptying for each other.
 */
import { describe, expect, it } from "vitest";
import { lookPalette, paletteOf, slideTheme } from "../../slide-maker/theme.js";
import { lookRecord, withDeckLook, withLook } from "../bench/looks.js";
import {
  applyLook,
  freezeLook,
  kitBytes,
  kitPalette,
  readKit,
  rebuildDeck,
  type SlideKit,
} from "../deck.js";
import { cssKey, houseCss, Lru } from "../frame.js";
import { withPictureStyle } from "../picture-draw.js";
import { kitForCopy } from "../share-kit.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const editorial = () => lookRecord("editorial")!;
/** Editorial as the deck froze it, before a Bench edit changed the live record's ground. */
const frozenEditorial = () => ({
  ...editorial(),
  palette: {
    ...editorial().palette,
    slides: { ...editorial().palette.slides, ground: "#FAF7F0" },
    series: ["#123456", "#654321"],
  },
});

describe("a look frozen into the deck's kit", () => {
  const written = batteryWritten({ pages: 2 });

  it("draws in the frozen record, not the look's live one", () => {
    const kit: SlideKit = { ...KIT, look: "editorial", lookRecord: frozenEditorial() };
    const css = rebuildDeck(written, kit).deck.css;
    expect(css).toContain("--ground:#FAF7F0");
    expect(css).not.toContain("--ground:#F3EFE6");
    expect(kitPalette(kit).series.slice(0, 2)).toEqual(["#123456", "#654321"]);
    // The same colours give the same palette object (the frozen palettes are kept).
    expect(kitPalette(kit)).toBe(lookPalette(frozenEditorial()));
  });

  it("a deck with no frozen record (classic, or made before) draws in the live look", () => {
    expect(kitPalette(KIT)).toBe(slideTheme());
    expect(kitPalette({ look: "editorial" })).toBe(paletteOf("editorial"));
    const live = rebuildDeck(written, { ...KIT, look: "editorial" }).deck.css;
    expect(live).toContain("--ground:#F3EFE6");
  });

  it("is kept through the kit's bytes; a frozen value that is no look record is dropped", () => {
    const kit: SlideKit = { ...KIT, look: "editorial", lookRecord: frozenEditorial() };
    const { sha, bytes } = kitBytes(kit);
    expect(readKit(bytes, sha)?.lookRecord).toEqual(frozenEditorial());
    const bad = kitBytes({ ...KIT, look: "editorial", lookRecord: { name: 1 } as never });
    expect(readKit(bad.bytes, bad.sha)?.lookRecord).toBeUndefined();
    // A classic kit's bytes are as before: no new field.
    expect(JSON.parse(kitBytes(KIT).bytes.toString())).not.toHaveProperty("lookRecord");
  });

  it("freezes only a look other than classic, and a share copy keeps it", () => {
    expect(freezeLook("classic")).toEqual({});
    expect(freezeLook(null)).toEqual({});
    expect(freezeLook("no-such-look")).toEqual({});
    expect(freezeLook("editorial").lookRecord).toBe(editorial());
    const kit: SlideKit = { ...KIT, look: "editorial", lookRecord: frozenEditorial() };
    const deck = rebuildDeck(written, kit).deck;
    const copy = kitForCopy(deck, kit, () => undefined);
    expect(copy && "kit" in copy ? copy.kit.lookRecord : undefined).toEqual(frozenEditorial());
  });

  it("switching a deck's look freezes the new look; back to classic drops it", () => {
    const deck = rebuildDeck(written, KIT).deck;
    const toEd = applyLook(deck, KIT, "editorial", ["classic", "editorial"]);
    if ("refused" in toEd) throw new Error(toEd.refused);
    expect(toEd.kit.lookRecord).toBe(editorial());
    const back = applyLook(toEd.deck, toEd.kit, "classic", ["classic", "editorial"]);
    if ("refused" in back) throw new Error(back.refused);
    expect(back.kit).not.toHaveProperty("lookRecord");
    expect(back.kit).toEqual(KIT);
  });
});

describe("the look's picture style", () => {
  it("follows prompt:slides.PICTURE in a look that has one; elsewhere the prompt is as it was", () => {
    expect(withPictureStyle("A wind farm.")).toBe("A wind farm.");
    expect(withDeckLook("classic", () => withPictureStyle("A wind farm."))).toBe("A wind farm.");
    const styled = withLook(editorial(), () => withPictureStyle("A wind farm."), "editorial");
    expect(styled).toBe(`A wind farm.\n\n${editorial().picture_style}`);
  });
});

describe("the stylesheet caches", () => {
  it("key a house stylesheet by its rules and its faces' keys, not their embedded data", () => {
    const css = houseCss(paletteOf("classic"));
    const key = cssKey(css);
    expect(key.length).toBeLessThan(css.length / 2);
    expect(key.startsWith("faces|Geist|normal|300,")).toBe(true);
    expect(key).toContain("|\n:root{");
    const ed = withLook(editorial(), () => houseCss(paletteOf("editorial")), "editorial");
    expect(cssKey(ed)).not.toBe(key);
    expect(cssKey(".ss-x{color:red}")).toBe(".ss-x{color:red}");
  });

  it("keep the most recently used, so many looks in turn do not empty them", () => {
    const c = new Lru<number>(3);
    c.set("a", 1);
    c.set("b", 2);
    c.set("c", 3);
    expect(c.get("a")).toBe(1);
    c.set("d", 4);
    expect(c.get("b")).toBeUndefined();
    expect([c.get("a"), c.get("c"), c.get("d")]).toEqual([1, 3, 4]);
  });
});
