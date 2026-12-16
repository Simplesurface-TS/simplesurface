/**
 * Template fidelity (26 Nov): zero regression for the house looks. Classic and Editorial draw the fixture decks byte
 * for byte as origin/staging drew them before the template-fidelity changes (the cover read, chart colours and label
 * contrast, the template's logo in the PowerPoint download): every page's HTML, the deck's stylesheet, and the PPTX
 * export's slides, charts and theme (captured into fixtures/look-fidelity-golden.json from this same test, run on
 * staging before any change). Stub renderer calls: no browser, no network.
 *
 * To capture again (only ever on the code before a change that must not move a byte): WRITE_LOOK_FIDELITY_GOLDEN=1
 * vitest run src/simpleslides/__tests__/look-fidelity-golden.test.ts
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, SimpleDeck, SimpleEnvelope } from "@simplesurface/shared";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { readFacts } from "../../slide-maker/facts.js";
import { freezeLook, kitBytes, rebuildDeck, writtenDeck, type SlideKit } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { envOf, REPLAY_DECKS } from "./fixtures/replay.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.join(here, "fixtures", "look-fidelity-golden.json");
const LOOKS = ["classic", "editorial"] as const;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const none = (async () => null) as unknown;
/** No renderer: the PPTX is laid out from the deck's HTML (every colour and face read from its stylesheet). */
const htmlOnly: DeckPptxOptions = {
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
  layout: none as DeckPptxOptions["layout"],
};

/** Each part by its hash (the full HTML of the classic decks is pinned in looks-golden.json). */
type Shot = {
  cssSha: string;
  slides: { id: string; sha: string }[];
  pptx: { slides: string[]; charts: string[]; theme: string };
};

/** A deck laid out in a browser once (fixtures/layouts): its PPTX has native charts. */
const LAID = JSON.parse(
  fs.readFileSync(path.join(here, "fixtures", "layouts", "battery.json"), "utf8")
) as { deck: SimpleDeck; kit: SlideKit; layouts: unknown[] };
const laidOut: DeckPptxOptions = {
  ...htmlOnly,
  layout: (async () =>
    LAID.layouts.map(readDrawnPage) as DrawnPage[]) as unknown as DeckPptxOptions["layout"],
};

async function pptxOf(
  deck: ReturnType<typeof rebuildDeck>["deck"],
  kit: SlideKit,
  opts: DeckPptxOptions = htmlOnly
) {
  const files = unzipSync(new Uint8Array(await deckPptx(deck, { ...opts, kit })));
  const sorted = (re: RegExp) =>
    Object.keys(files)
      .filter((k) => re.test(k))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
      .map((k) => sha(strFromU8(files[k]!)));
  return {
    slides: sorted(/^ppt\/slides\/slide\d+\.xml$/),
    charts: sorted(/^ppt\/charts\/chart\d+\.xml$/),
    theme: sha(strFromU8(files["ppt/theme/theme1.xml"]!)),
  };
}

async function shot(
  written: SimpleDeck,
  kit: SlideKit,
  opts: DeckPptxOptions = htmlOnly
): Promise<Shot> {
  const { deck } = rebuildDeck(written, kit);
  return {
    cssSha: sha(deck.css),
    slides: deck.slides.map((s) => ({ id: s.id, sha: sha(s.html) })),
    pptx: await pptxOf(deck, kit, opts),
  };
}

const kitIn = (base: SlideKit, look: string): SlideKit => ({ ...base, look, ...freezeLook(look) });

/** Every fixture deck in each house look: the battery deck (also as laid out), and each replay deck. */
async function capture(): Promise<Record<string, Shot>> {
  const out: Record<string, Shot> = {};
  for (const look of LOOKS) {
    out[`${look}:battery-v2`] = await shot({ ...batteryWritten(), theme: look }, kitIn(KIT, look));
    // Laid out once in a browser: the PPTX's native charts (their series, labels and axes).
    out[`${look}:battery-laid-out`] = await shot(
      { ...LAID.deck, theme: look },
      kitIn(LAID.kit, look),
      laidOut
    );
    for (const d of REPLAY_DECKS) {
      const kit = kitIn({ v: 1, input: d.input, look } as SlideKit, look);
      const facts = readFacts(kit.input, kit.look);
      const written = writtenDeck({
        title: d.input.title ?? d.name,
        theme: look,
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
      out[`${look}:${d.name}`] = await shot(written, kit);
    }
  }
  return out;
}

describe("template fidelity: Classic and Editorial draw every fixture deck byte for byte as before", async () => {
  const now = await capture();
  if (process.env.WRITE_LOOK_FIDELITY_GOLDEN === "1")
    fs.writeFileSync(GOLDEN, `${JSON.stringify(now, null, 1)}\n`);
  const golden = JSON.parse(fs.readFileSync(GOLDEN, "utf8")) as Record<string, Shot>;

  it("the same decks, in both looks", () => {
    expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
    expect(Object.keys(golden).some((k) => k.startsWith("editorial:"))).toBe(true);
  });

  for (const name of Object.keys(golden))
    it(`${name}: every page's HTML, the stylesheet and the PPTX's slides, charts and theme are unchanged`, () => {
      const d = now[name]!;
      const g = golden[name]!;
      expect(d.cssSha).toBe(g.cssSha);
      expect(d.slides).toEqual(g.slides);
      expect(d.pptx.theme).toBe(g.pptx.theme);
      expect(d.pptx.charts).toEqual(g.pptx.charts);
      expect(d.pptx.slides).toEqual(g.pptx.slides);
    });
});
