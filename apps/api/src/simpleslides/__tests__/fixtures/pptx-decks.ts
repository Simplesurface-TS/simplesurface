/**
 * The decks the .pptx fidelity check and bench run on (no model): the battery deck (fixtures/deck-v2.ts) and two decks
 * of the free replay (the 16 Nov heat pump deck, the grocery deck), each drawn by rebuildDeck as a v2 deck with its kit,
 * its cover and its Sources page.
 */
import type { SimpleDeck } from "@simplesurface/shared";
import { readFacts } from "../../../slide-maker/facts.js";
import { kitBytes, rebuildDeck, writtenDeck, type SlideKit } from "../../deck.js";
import { batteryWritten, KIT } from "./deck-v2.js";
import { REPLAY_DECKS, envOf } from "./replay.js";

export type PptxDeck = { name: string; deck: SimpleDeck; kit: SlideKit };

function replayed(name: string, fixture: string): PptxDeck {
  const d = REPLAY_DECKS.find((x) => x.name === fixture);
  if (!d) throw new Error(`no fixture deck ${fixture}`);
  const kit: SlideKit = { v: 1, input: d.input, look: "classic", reader: "the board" };
  const facts = readFacts(kit.input, kit.look);
  const written = writtenDeck({
    title: d.input.title,
    theme: "classic",
    kitSha: kitBytes(kit).sha,
    cover: { id: "s_cover000", form: { sentence: null, date: "23 November 2026" } },
    pages: d.pages.map((p, i) => {
      const env = envOf(facts, p);
      return {
        id: `s_${String(i + 10).padStart(8, "0")}`,
        env,
        row: { title: env.title, settled: env.title, sources: p.sources },
      };
    }),
    sourcesId: "s_sources0",
  });
  return { name, deck: rebuildDeck(written, kit).deck, kit };
}

function battery(): PptxDeck {
  const w = batteryWritten();
  w.slides.push({ id: "s_sources0", html: "", refs: [], charts: [], end: "sources" });
  return { name: "battery", deck: rebuildDeck(w, KIT).deck, kit: KIT };
}

/** Every deck, by name. */
export const PPTX_DECKS: Record<string, () => PptxDeck> = {
  battery,
  "heatpump-b": () => replayed("heatpump-b", "heatpump-16nov-B"),
  grocery: () => replayed("grocery", "grocery-retail"),
};

/** A stylesheet without its embedded faces (megabytes of base64 the stored fixtures need not carry). */
export const withoutFaces = (css: string): string => css.replace(/@font-face\{[^}]*\}/g, "");
