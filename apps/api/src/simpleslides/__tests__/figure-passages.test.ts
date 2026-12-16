/**
 * Click a figure to see the passage it comes from (3.5.14, figure-passages.ts): every figure a deck's pages show, with
 * the passage code read it from, its period and its sources. Proved on the battery deck with a page citing an upload
 * and a part of the sharer's simpledoc: the workspace sees every passage; a share link sees a web page's only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { SimpleDeck } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { kitBytes, rebuildDeck, type SlideKit } from "../deck.js";
import { slideParts } from "../../lib/library/reader.js";
import { figurePassages, figurePassagesAt, resetFigurePassages } from "../figure-passages.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const UPLOAD_PASSAGE =
  "Internal memo, not for circulation: the Ardent portfolio cleared 412 MW of interconnection in 2025 after the side letter.";
const DOC_PASSAGE =
  "Our private working notes: the committee's hurdle rate is 14% for storage assets in 2025, per the CFO.";

const FULL: SlideKit = {
  ...KIT,
  input: {
    ...KIT.input,
    sources: [
      ...KIT.input.sources,
      { id: "F1", title: "ardent-memo.docx", text: UPLOAD_PASSAGE, primary: true },
      {
        id: "A1",
        title: "Working notes",
        url: "document://11111111-2222-3333-4444-555555555555",
        text: DOC_PASSAGE,
        publisher: "",
      },
    ],
  },
};

const facts = readFacts(FULL.input, FULL.look);
const refOf = (sourceId: string, value: number) => {
  const f = [...facts.figures.values()].find((x) => x.sourceId === sourceId && x.value === value);
  if (!f) throw new Error(`no ${value} in ${sourceId}`);
  return f.key;
};
const MW = refOf("F1", 412);
const RATE = refOf("A1", 14);

function deck(): SimpleDeck {
  const written = batteryWritten({
    pages: 3,
    extra: [
      {
        id: "s_00000099",
        env: {
          title: "The portfolio's own numbers",
          html: `<p class="ss-lede">The portfolio cleared {${MW}} of interconnection.</p><p>The hurdle rate is {${RATE}}.</p>`,
          facts: [
            { ref: MW, label: "Interconnection cleared", quote: UPLOAD_PASSAGE },
            { ref: RATE, label: "Hurdle rate", quote: DOC_PASSAGE },
          ],
        },
        sources: ["F1", "A1"],
      },
    ],
  });
  return rebuildDeck({ ...written, kit: { sha: kitBytes(FULL).sha } }, FULL).deck;
}

const allRefs = (d: SimpleDeck) => [
  ...new Set(d.slides.flatMap((s) => slideParts(s.html).figs.map(([r]) => r))),
];

beforeEach(() => resetFigurePassages());

describe("figurePassages — the workspace's figure cards", () => {
  const d = deck();
  const out = figurePassages(d, FULL, "workspace");

  it("has a card for every figure the pages show, valued as the slide prints it", () => {
    const refs = allRefs(d);
    expect(refs.length).toBeGreaterThan(3);
    expect(Object.keys(out).sort()).toEqual([...refs].sort());
    for (const s of d.slides)
      for (const [ref, value] of slideParts(s.html).figs) expect(out[ref]!.value).toBe(value);
  });

  it("each figure's passage is the source's own sentence holding it, never empty when the kit has it", () => {
    for (const [ref, card] of Object.entries(out)) {
      const fig = facts.figures.get(ref);
      if (!fig) continue;
      expect(card.passage, ref).toBe(fig.context.replace(/\s+/g, " ").trim());
      expect(card.passage, ref).not.toBe("");
      expect(card.period).toBe(fig.period);
    }
    // The sentence as the source writes it (its closing stop is not the figure's).
    expect(UPLOAD_PASSAGE).toContain(out[MW]!.passage);
    expect(out[MW]!.passage).toContain("cleared 412 MW of interconnection");
    expect(DOC_PASSAGE).toContain(out[RATE]!.passage);
    expect(out[RATE]!.passage).toContain("hurdle rate is 14%");
  });

  it("a web page's figure names its source with its address; a workspace file never carries its id", () => {
    const web = Object.entries(out).find(([ref]) => facts.figures.get(ref)?.sourceId === "S2");
    expect(web).toBeDefined();
    expect(web![1].sources.length).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain("document://");
    for (const card of Object.values(out))
      for (const s of card.sources) if (s.url) expect(s.url).toMatch(/^https?:\/\//);
  });

  it("a hidden page's figures still have cards in the workspace, but not on a link", () => {
    const hid = {
      ...d,
      slides: d.slides.map((s) => (s.id === "s_00000099" ? { ...s, hidden: true as const } : s)),
    };
    expect(figurePassages(hid, FULL, "workspace")[MW]).toBeDefined();
    expect(figurePassages(hid, FULL, "link")[MW]).toBeUndefined();
  });

  it("a deck with no kit lists its figures, each with no passage", () => {
    const bare = figurePassages(d, null, "workspace");
    expect(Object.keys(bare).sort()).toEqual(Object.keys(out).sort());
    for (const c of Object.values(bare)) expect(c).toMatchObject({ passage: "", sources: [] });
  });
});

describe("figurePassages — a share link's figure cards", () => {
  const d = deck();
  const out = figurePassages(d, FULL, "link");

  it("shows a web page's passage", () => {
    const webRefs = Object.keys(out).filter((ref) =>
      /^https?:/.test(
        FULL.input.sources.find((s) => s.id === facts.figures.get(ref)?.sourceId)?.url ?? ""
      )
    );
    expect(webRefs.length).toBeGreaterThan(0);
    for (const ref of webRefs) {
      expect(out[ref]!.passage).not.toBe("");
      expect(out[ref]!.withheld).toBeUndefined();
    }
  });

  it("withholds the sharer's own words (an upload, a simpledoc part) but still names the source", () => {
    expect(out[MW]).toMatchObject({ passage: "", withheld: true, value: expect.any(String) });
    expect(out[RATE]).toMatchObject({ passage: "", withheld: true });
    expect(out[MW]!.sources.map((s) => s.name).join(" ")).toContain("ardent-memo");
    const json = JSON.stringify(out);
    for (const secret of ["Internal memo", "side letter", "private working notes", "per the CFO"])
      expect(json, secret).not.toContain(secret);
  });
});

describe("figurePassagesAt — kept per stored copy and reader", () => {
  it("reads a stored copy once per reader, and a missing deck is null", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      return { deck: deck(), kit: FULL };
    };
    const a = await figurePassagesAt("ws/doc/v1.json", "link", read);
    const b = await figurePassagesAt("ws/doc/v1.json", "link", read);
    expect(b).toBe(a);
    expect(reads).toBe(1);
    await figurePassagesAt("ws/doc/v1.json", "workspace", read);
    expect(reads).toBe(2);
    expect(await figurePassagesAt("ws/doc/gone.json", "link", async () => null)).toBeNull();
  });
});
