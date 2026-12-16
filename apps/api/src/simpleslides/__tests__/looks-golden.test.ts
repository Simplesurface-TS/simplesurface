/**
 * Looks engine (S1): zero regressions. Every fixture deck redrawn in the classic look (rebuildDeck: each page's HTML, the
 * deck's stylesheet), the classic palette and the slide kit equal, byte for byte, what origin/staging drew before the
 * looks engine (captured into fixtures/looks-golden.json from this same code, run on staging before any change).
 *
 * To capture again (only ever on the code before a change that must not move a byte): WRITE_LOOKS_GOLDEN=1 vitest run
 * src/simpleslides/__tests__/looks-golden.test.ts
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SimpleEnvelope } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf, slideTheme } from "../../slide-maker/theme.js";
import { slidesKit } from "../bench/catalogue.js";
import { kitBytes, rebuildDeck, writtenDeck, type SlideKit } from "../deck.js";
import { houseCss } from "../frame.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { envOf, REPLAY_DECKS } from "./fixtures/replay.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.join(here, "fixtures", "looks-golden.json");

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** A stylesheet without its embedded faces (megabytes of base64: they are pinned by their hash). */
const rulesOf = (css: string) => css.replace(/@font-face\{[^}]*\}/g, "@font-face{…}");

type DeckShot = { css: string; cssSha: string; slides: { id: string; html: string }[] };

function shot(deck: ReturnType<typeof rebuildDeck>["deck"]): DeckShot {
  return {
    css: rulesOf(deck.css),
    cssSha: sha(deck.css),
    slides: deck.slides.map((s) => ({ id: s.id, html: s.html })),
  };
}

/** Every fixture deck as rebuildDeck draws it in the classic look (a kit with no look, and one naming "classic"). */
function capture(): Record<string, unknown> {
  const decks: Record<string, DeckShot> = {};
  decks["battery-v2"] = shot(rebuildDeck(batteryWritten(), KIT).deck);
  for (const d of REPLAY_DECKS) {
    // As captured: no reader (the cover draws none).
    const kit = { v: 1, input: d.input, look: "classic" } as SlideKit;
    const facts = readFacts(kit.input, kit.look);
    const written = writtenDeck({
      title: d.input.title ?? d.name,
      theme: "classic",
      kitSha: kitBytes(kit).sha,
      cover: {
        id: "s_cover000",
        form: { sentence: `${d.name} in one sentence.`, date: "25 November 2026" },
      },
      pages: d.pages.map((p, i) => {
        const env = envOf(facts, p) as unknown as SimpleEnvelope;
        return {
          id: `s_${String(i + 10).padStart(8, "0")}`,
          env,
          row: { title: env.title, settled: env.title, sources: p.sources },
        };
      }),
      sourcesId: "s_sources0",
    });
    decks[d.name] = shot(rebuildDeck(written, kit).deck);
    // A kit saved before decks S5 carries no look: drawn the same.
    const { look: _none, ...bare } = kit;
    decks[`${d.name}:no-look`] = shot(rebuildDeck(written, bare as SlideKit).deck);
  }
  return {
    palette: JSON.stringify(paletteOf("classic")),
    paletteNoLook: JSON.stringify(paletteOf(undefined)),
    theme: JSON.stringify(slideTheme()),
    kit: JSON.stringify(slidesKit()),
    houseCss: sha(houseCss(paletteOf("classic"))),
    decks,
  };
}

describe("looks engine: the classic look draws every fixture deck byte for byte as before", () => {
  const now = capture();
  if (process.env.WRITE_LOOKS_GOLDEN === "1")
    fs.writeFileSync(GOLDEN, `${JSON.stringify(now, null, 1)}\n`);
  const golden = JSON.parse(fs.readFileSync(GOLDEN, "utf8")) as typeof now;

  it("the classic palette, the theme and the kit are unchanged", () => {
    expect(now.palette).toBe(golden.palette);
    expect(now.paletteNoLook).toBe(golden.paletteNoLook);
    expect(now.theme).toBe(golden.theme);
    expect(now.kit).toBe(golden.kit);
    expect(now.houseCss).toBe(golden.houseCss);
  });

  const goldenDecks = golden.decks as Record<string, DeckShot>;
  for (const name of Object.keys(goldenDecks))
    it(`${name}: every page's HTML and the deck's stylesheet are unchanged`, () => {
      const d = (now.decks as Record<string, DeckShot>)[name]!;
      const g = goldenDecks[name]!;
      expect(d.css).toBe(g.css);
      expect(d.cssSha).toBe(g.cssSha);
      expect(d.slides.length).toBe(g.slides.length);
      for (let i = 0; i < g.slides.length; i++) expect(d.slides[i]).toEqual(g.slides[i]);
    });
});
