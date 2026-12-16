/**
 * The sample decks the Bench's Looks studio redraws a look on (S6), with no model call: two real decks as the maker
 * keeps them (each page's written form, the cover's sentence, the kit), rebuilt from their screenshots for the tuning
 * passes (samples/battery-2026-11-15.ts, samples/decks-2026-11-16.ts; the tests read the same files). `rebuildDeck`
 * draws one exactly as an analyst's deck is drawn, guard and fit included.
 */
import type { FactsInput } from "../../slide-maker/facts.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import type { Envelope } from "../assemble.js";
import { kitBytes, writtenDeck, type SlideKit } from "../deck.js";
import { PAGES, SOURCES, THESIS, TITLE } from "./samples/battery-2026-11-15.js";
import { B_CITATIONS, B_PAGES, B_SOURCES, B_TITLE } from "./samples/decks-2026-11-16.js";

/**
 * A fixture page's reply with its `{written}` placeholders as the refs the facts give them: a whole JSON string
 * ("{790}", a chart value's or a declared fact's ref) becomes the bare ref, any other `{written}` its token; a worked-out
 * figure ("{sum 60% 20.4%}") keeps its operation with its operands as refs.
 */
export function envOf(f: Facts, p: { sources: readonly string[]; env: unknown }): Envelope {
  const ref = (w: string) => {
    const hit = [...f.figures.values()].find(
      (x) => p.sources.includes(x.sourceId) && x.written === w
    );
    if (!hit)
      throw new Error(
        `no figure "${w}" in ${p.sources.join(", ")}: ${[...f.figures.values()]
          .filter((x) => p.sources.includes(x.sourceId))
          .map((x) => x.written)
          .join(" | ")}`
      );
    return hit.key;
  };
  let json = JSON.stringify(p.env);
  json = json.replace(/"\{([^{}"]+)\}"/g, (_, w: string) => `"${ref(w)}"`);
  json = json.replace(/\{([^{}"]+)\}/g, (m, w: string) => {
    if (/^[A-Za-z]\d+:n\d+$/.test(w)) return m;
    const [op, ...rest] = w.split(" ");
    return /^(growth|cagr|pp|share|sum|ratio)$/.test(op!)
      ? `{${op} ${rest.map(ref).join(" ")}}`
      : `{${ref(w)}}`;
  });
  return JSON.parse(json) as Envelope;
}

export type SampleDeck = {
  /** "battery", "heat-pumps". */
  name: string;
  deck: ReturnType<typeof writtenDeck>;
  kit: SlideKit;
};

type Pages = Record<string, { sources: readonly string[]; env: unknown }>;

function sample(s: {
  name: string;
  input: FactsInput;
  reader: string;
  sentence: string;
  date: string;
  pages: Pages;
}): SampleDeck {
  const kit: SlideKit = { v: 1, input: s.input, look: "classic", reader: s.reader };
  const facts = readFacts(kit.input, kit.look);
  const deck = writtenDeck({
    title: s.input.title,
    theme: "classic",
    kitSha: kitBytes(kit).sha,
    cover: { id: "s_cover000", form: { sentence: s.sentence, date: s.date } },
    pages: Object.values(s.pages).map((p, i) => {
      const env = envOf(facts, p);
      return {
        id: `s_${String(i + 10).padStart(8, "0")}`,
        env,
        row: { title: env.title, settled: env.title, sources: [...p.sources] },
      };
    }),
    sourcesId: "s_sources0",
  });
  return { name: s.name, deck, kit };
}

/** Both sample decks, built fresh (each call returns new objects: a redraw never shares state with another). */
export function sampleDecks(): SampleDeck[] {
  return [
    sample({
      name: "battery",
      input: { title: TITLE, sources: SOURCES },
      reader: "the investment committee",
      sentence: THESIS,
      date: "15 November 2026",
      pages: PAGES,
    }),
    sample({
      name: "heat-pumps",
      input: { title: B_TITLE, sources: B_SOURCES, citations: B_CITATIONS },
      reader: "the board",
      sentence:
        "Europe's residential heat pump market is large and established; its growth to 2030 turns on policy and price.",
      date: "16 November 2026",
      pages: B_PAGES,
    }),
  ];
}
