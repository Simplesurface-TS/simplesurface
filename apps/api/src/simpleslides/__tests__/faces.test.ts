/**
 * Lighter frames: each page names the embedded faces it draws in (faces.ts), and its frame embeds those and no others
 * (shared slideCss, via simpleSlideDoc). The same faces for every glyph the page shows: each face the page asks for
 * is matched as the browser matches, and only faces are ever left out. The Chromium part (SIMPLESLIDES_CHROMIUM=1, as
 * fit.chromium.test.ts) loads every page of three decks with the whole stylesheet, reads the faces the browser
 * loaded, checks each is one the page names, and compares the page drawn with every face and with its own alone,
 * pixel for pixel.
 */
import { describe, expect, it } from "vitest";
import {
  fontFaceRules,
  simpleSlideDoc,
  slideCss,
  type SimpleDeck,
  type SlideLookRecord,
} from "@simplesurface/shared";
import { lookRecord } from "../bench/looks.js";
import { rebuildDeck, type SlideKit } from "../deck.js";
import { matchFace, pageFaces } from "../faces.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const ON = process.env.SIMPLESLIDES_CHROMIUM === "1";
const LAUNCH = process.env.SIMPLESLIDES_CHROME
  ? { executablePath: process.env.SIMPLESLIDES_CHROME }
  : {};

/** A deck drawn in a look record (frozen into its kit, as a deck made in it is). */
const drawn = (rec: SlideLookRecord | null, look: string): SimpleDeck =>
  rebuildDeck(batteryWritten(), {
    ...KIT,
    look,
    ...(rec ? { lookRecord: rec } : {}),
  } satisfies SlideKit).deck;

const EDITORIAL = lookRecord("editorial")!;
/** The heaviest kind of look: a large serif text face, a serif title face of its own, the other mono, italics. */
const HEAVY: SlideLookRecord = {
  ...EDITORIAL,
  name: "Heavy",
  kit: {
    ...EDITORIAL.kit,
    font: "Merriweather",
    title_font: "Playfair Display",
    mono: "JetBrains Mono",
    title: { size: 40, weight: 400 },
    css: `${EDITORIAL.kit.css ?? ""}\n.ss-lede{font-style:italic}`,
  },
};

const DECKS: [string, SimpleDeck][] = [
  ["classic", drawn(null, "classic")],
  ["editorial", drawn(EDITORIAL, "editorial")],
  ["heavy", drawn(HEAVY, "heavy")],
];

const READY = "document.fonts.ready.then(() => true)";
const LOADED =
  '[...document.fonts].filter((f) => f.status === "loaded").map((f) => `${f.family.replace(/^"|"$/g, "")}|${f.style}|${f.weight}`)';

const kb = (s: string) => Math.round(Buffer.byteLength(s) / 102.4) / 10;

describe("the faces a page draws in", () => {
  it("are matched as the browser matches: the style first, then the weight in the browser's order", () => {
    const rules = fontFaceRules(DECKS[0]![1].css).filter((r) => r.family === "Geist");
    const at = (w: number, s = "normal") => matchFace(rules, w, s)?.weight;
    expect(rules.map((r) => r.weight)).toEqual([300, 400, 600]);
    // 400–500 look lighter-but-up-to-500 first, then lighter, then heavier: 500 is 400, not 600.
    expect(at(500)).toBe(400);
    expect(at(450)).toBe(400);
    expect(at(700)).toBe(600);
    expect(at(200)).toBe(300);
    expect(at(350)).toBe(300);
    // No italic Geist in classic: an italic asks the upright face (the browser slants it).
    expect(matchFace(rules, 400, "italic")?.style).toBe("normal");
  });

  it("every drawn page names its faces, only ever ones the deck embeds", () => {
    for (const [, deck] of DECKS) {
      const all = new Set(fontFaceRules(deck.css).map((r) => r.key));
      for (const s of deck.slides) {
        expect(s.faces, s.id).toBeDefined();
        expect(s.faces!.length).toBeGreaterThan(0);
        for (const k of s.faces!) expect(all.has(k)).toBe(true);
      }
    }
  });

  it("a page with no italic carries no italic face; one with an <em> in its body does", () => {
    const [, deck] = DECKS[2]!;
    const css = deck.css;
    const italics = fontFaceRules(css).filter((r) => r.style === "italic");
    expect(italics.length).toBeGreaterThan(0);
    const plain =
      '<div class="ss-slide"><main class="ss-body"><p>Plain words, no slant.</p></main></div>';
    const slanted =
      '<div class="ss-slide"><main class="ss-body"><p>Words with <em>one slant</em>.</p></main></div>';
    const none = pageFaces(css, plain)!;
    expect(none.some((k) => k.includes("|italic|"))).toBe(false);
    expect(pageFaces(css, slanted)!).toContain("Merriweather|italic|400");
    // The frame's stylesheet follows: no italic @font-face for the plain page.
    const italicFaces = (faces: string[]) =>
      fontFaceRules(slideCss(css, faces)).filter((r) => r.style === "italic").length;
    expect(italicFaces(none)).toBe(0);
    expect(italicFaces(pageFaces(css, slanted)!)).toBeGreaterThan(0);
  });

  it("a page with no faces named embeds every face, as before", () => {
    const [, deck] = DECKS[1]!;
    const s = deck.slides[1]!;
    expect(simpleSlideDoc(deck, { html: s.html })).toBe(
      simpleSlideDoc({ css: deck.css }, { html: s.html })
    );
    expect(simpleSlideDoc(deck, { html: s.html }).length).toBeGreaterThan(
      simpleSlideDoc(deck, s).length
    );
  });

  it("what it can't read keeps every face (no saving, never a missing face)", () => {
    const [, deck] = DECKS[1]!;
    expect(pageFaces(deck.css, '<div style="font: caption">x</div>')).toBeNull();
    expect(pageFaces(`${deck.css}\n@media print{.x{font-weight:300}}`, "<p>x</p>")).toBeNull();
    expect(pageFaces(deck.css, "<style>p{font-style:italic}</style><p>x</p>")).toBeNull();
  });

  it("the frames are lighter (the numbers: per frame and a deck's six frames)", () => {
    const rows = DECKS.map(([name, deck]) => {
      const full = deck.slides.map((s) => simpleSlideDoc(deck, { html: s.html }));
      const lean = deck.slides.map((s) => simpleSlideDoc(deck, s));
      const six = (docs: string[]) => docs.slice(0, 6).reduce((n, d) => n + kb(d), 0);
      return {
        name,
        stylesheetKB: kb(deck.css),
        frameKB: `${Math.max(...full.map(kb))} -> ${Math.min(...lean.map(kb))}..${Math.max(...lean.map(kb))}`,
        sixFramesKB: `${Math.round(six(full))} -> ${Math.round(six(lean))}`,
      };
    });
    console.table(rows);
    for (const [, deck] of DECKS)
      for (const s of deck.slides)
        expect(simpleSlideDoc(deck, s).length).toBeLessThanOrEqual(
          simpleSlideDoc(deck, { html: s.html }).length
        );
  });
});

describe.runIf(ON)("the faces against headless Chromium (local, SIMPLESLIDES_CHROMIUM=1)", () => {
  it("every face the browser loads is one the page names, and each page draws the same pixels", async () => {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const [name, deck] of DECKS) {
        for (const s of deck.slides) {
          await page.setContent(simpleSlideDoc(deck, { html: s.html }), { waitUntil: "load" });
          // Evaluated in the page (the API's types have no DOM): the faces the browser loaded for it.
          await page.evaluate(READY);
          const loaded = (await page.evaluate(LOADED)) as string[];
          for (const k of loaded) expect(s.faces, `${name} ${s.id}: ${k}`).toContain(k);
          const whole = await page.screenshot();
          await page.setContent(simpleSlideDoc(deck, s), { waitUntil: "load" });
          await page.evaluate(READY);
          const lean = await page.screenshot();
          expect(lean.equals(whole), `${name} ${s.id} draws the same`).toBe(true);
        }
      }
    } finally {
      await browser.close();
    }
  }, 300_000);
});
