/**
 * A deck figure keeps the unit and scale Moe's answer wrote (27 Nov, General deck f3927601 "Tourism in Spain 2024"). The
 * answer wrote "€126,282 million" and "363.6 million" in its sentences, and a table row "Hotel overnight stays (m) |
 * 363.6"; the slides showed bare 363.6, 121.5 and 1,346. A sentence's figure already keeps its scale; a bare cell under
 * a row label's bracket ("(m)", "(€)") lost it, because only a column header's brackets were read. A kit made now
 * (FactsInput.figureReader 2) reads the row's bracket; a kit made before reads as it did. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { simpleDeckEditable, type SimpleDeck } from "@simplesurface/shared";
import {
  readFacts,
  sourceSpans,
  untracedInAnswer,
  type Facts,
  type FactsInput,
} from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, unitsTwice, type Envelope } from "../assemble.js";
import { kitBytes, rebuildDeck, type SlideKit } from "../deck.js";
import { kitForCopy } from "../share-kit.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

/** Moe's research answer, as the General deck's thread wrote it (the sentences and the table row, reconstructed). */
const ANSWER = `## Spending

In 2024, total spending by international tourists reached **€126,282 million** [1], up 16% on 2023.

## Overnight stays

Hotel overnight stays reached **363.6 million** [2].

| Indicator | 2024 |
|---|---|
| Hotel overnight stays (m) | 363.6 |
| Spend per tourist (€) | 1,346 |
| Hotels open | 14,820 |
`;

const input = (text: string, reader?: 2): FactsInput => ({
  title: "Tourism in Spain 2024",
  sources: [{ id: "A5", title: "Moe's answer", text, publisher: "" }],
  citations: [
    { n: 1, title: "INE: Frontur and Egatur 2024" },
    { n: 2, title: "INE: Hotel occupancy survey" },
  ],
  ...(reader ? { figureReader: reader } : {}),
});

/** The figure written so in the facts (a sentence's or a cell's, by its context). */
const keyOf = (f: Facts, written: string, context = ""): string => {
  const hit = [...f.figures.values()].find(
    (x) => x.written === written && x.context.includes(context)
  );
  if (!hit) throw new Error(`no figure ${written} (${context})`);
  return hit.key;
};

const page = (f: Facts, env: Partial<Envelope>) =>
  assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "A title", sources: ["A5"] }
  );

/**
 * As a reader sees it: tags as spaces, a unit set in its own span right after the numeral. A figure's source number (its
 * superscript, W1-D) is not its words.
 */
const read = (html: string) =>
  html
    .replace(/<sup class="ss-cite">[^<]*<\/sup>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ (\/|%)/g, "$1")
    .trim();

const tile = (ref: string, label: string) =>
  `<div class="ss-col"><div class="ss-tile-value">{${ref}}</div><p class="ss-tile-label">${label}</p></div>`;

describe("a figure written with its scale in its own sentence keeps it", () => {
  for (const reader of [undefined, 2 as const]) {
    it(`"€126,282 million" and "363.6 million" print with their scale, once (reader ${reader ?? "1"})`, () => {
      const f = readFacts(input(ANSWER, reader));
      const spend = keyOf(f, "€126,282 million");
      const stays = keyOf(f, "363.6 million");
      const p = page(f, {
        html: `<p>Tourists spent {${spend}} in 2024.</p><p>Hotels sold {${stays}} overnight stays.</p>${tile(spend, "spending, 2024")}${tile(stays, "overnight stays, 2024")}`,
      });
      const seen = read(p.body);
      expect(seen).toContain("Tourists spent €126,282 million in 2024.");
      expect(seen).toContain("Hotels sold 363.6 million overnight stays.");
      expect(seen).toMatch(/€126,282 ?million spending, 2024/);
      expect(seen).toMatch(/363\.6 ?million overnight stays, 2024/);
      expect(unitsTwice(p.body)).toEqual([]);
    });
  }
});

describe("a kit made now: a bare cell takes its row's bracket", () => {
  const f = readFacts(input(ANSWER, 2));
  const stays = keyOf(f, "363.6", "Hotel overnight stays (m)");
  const spend = keyOf(f, "1,346", "Spend per tourist (€)");

  it("'Hotel overnight stays (m) | 363.6' is 363.6 million, '(€) | 1,346' is EUR 1,346", () => {
    expect(f.figures.get(stays)!.value).toBe(363.6e6);
    expect(f.book.get(stays)!.measure).toMatchObject({ scale: "million", currency: null });
    expect(f.figures.get(spend)!.value).toBe(1346);
    expect(f.book.get(spend)!.measure).toMatchObject({ scale: null, currency: "EUR" });
  });

  it("prints in a sentence and on a tile with its scale (and €), once", () => {
    const p = page(f, {
      html: `<p>Hotels sold {${stays}} overnight stays.</p><p>Each tourist spent {${spend}} on average.</p>${tile(stays, "overnight stays, 2024")}${tile(spend, "spend per tourist")}`,
    });
    const seen = read(p.body);
    expect(seen).toContain("Hotels sold 363.6 million overnight stays.");
    expect(seen).toContain("Each tourist spent EUR 1,346 on average.");
    expect(seen).toMatch(/363\.6 ?million overnight stays, 2024/);
    expect(seen).toMatch(/EUR 1,346 spend per tourist/);
    expect(unitsTwice(p.body)).toEqual([]);
  });

  it("'million' or '€' typed beside the cell is printed once", () => {
    const p = page(f, {
      html: `<p>Hotels sold {${stays}} million overnight stays.</p><p>Each tourist spent €{${spend}} on average.</p>`,
    });
    const seen = read(p.body);
    expect(seen).toContain("Hotels sold 363.6 million overnight stays.");
    expect(seen).not.toMatch(/million\s+million/);
    expect(seen).toContain("Each tourist spent EUR 1,346 on average.");
    expect(seen).not.toMatch(/€\s*EUR|EUR\s*€/);
  });

  it("a figure written bare with no scale anywhere stays bare", () => {
    const hotels = keyOf(f, "14,820", "Hotels open");
    expect(f.figures.get(hotels)!.value).toBe(14820);
    const p = page(f, { html: `<p>Spain had {${hotels}} hotels open.</p>` });
    expect(read(p.body)).toContain("Spain had 14,820 hotels open.");
  });

  it("a bracket that says more than a scale or a symbol is not read here", () => {
    const g = readFacts(
      input(
        `| Indicator | 2024 |\n|---|---|\n| Daily rate (€/night) | 121.5 |\n| Spending (EUR m) | 126,282 |\n| Sales (MSEK) | 4,210 |\n| Capacity (GW) | 12 |\n| Survey (2024) | 88 |\n`,
        2
      )
    );
    for (const [w, ctx] of [
      ["121.5", "Daily rate"],
      ["126,282", "Spending (EUR m)"],
      ["4,210", "Sales (MSEK)"],
      ["12", "Capacity"],
      ["88", "Survey"],
    ] as const) {
      const k = keyOf(g, w, ctx);
      expect(g.book.get(k)!.measure, ctx).toMatchObject({ scale: null, currency: null });
    }
  });

  it("the answer's own figures are read with the kit's reader (none untraced)", () => {
    const h = readFacts({ ...input(ANSWER, 2), answer: ANSWER });
    expect(h.figureReader).toBe(2);
    expect(sourceSpans(h.sources[0]!, 2).spans.map((s) => s.record.value)).toContain(363.6e6);
    expect(untracedInAnswer(h)).toEqual([]);
  });
});

describe("a kit made before reads as it did", () => {
  it("no figureReader: the '(m)' and '(€)' cells stay bare, as the deck was drawn", () => {
    const f = readFacts(input(ANSWER));
    const stays = keyOf(f, "363.6", "Hotel overnight stays (m)");
    const spend = keyOf(f, "1,346", "Spend per tourist (€)");
    expect(f.figures.get(stays)!.value).toBe(363.6);
    expect(f.book.get(spend)!.measure).toMatchObject({ scale: null, currency: null });
    expect(f.figureReader).toBeUndefined();
    const p = page(f, { html: `<p>Hotels sold {${stays}} overnight stays.</p>` });
    expect(read(p.body)).toContain("Hotels sold 363.6 overnight stays.");
  });

  it("with no bracketed row, both readers give the same facts", () => {
    const text = ANSWER.split("| Indicator")[0]!;
    const a = readFacts(input(text));
    const b = readFacts(input(text, 2));
    expect([...b.figures.values()]).toEqual([...a.figures.values()]);
    expect([...b.book.values()]).toEqual([...a.book.values()]);
  });
});

describe("a share copy keeps the kit's reader", () => {
  const full: SlideKit = {
    ...KIT,
    input: {
      ...KIT.input,
      sources: [
        ...KIT.input.sources,
        { id: "A5", title: "Moe's answer", text: ANSWER, publisher: "" },
      ],
      figureReader: 2,
    },
  };
  const f = readFacts(full.input, full.look);
  const deckCiting = (ref: string): SimpleDeck => {
    const written = batteryWritten({
      pages: 2,
      extra: [
        {
          id: "s_00000099",
          env: { title: "Overnight stays", html: `<p>Hotels sold {${ref}} overnight stays.</p>` },
          sources: ["A5"],
        },
      ],
    });
    return rebuildDeck({ ...written, kit: { sha: kitBytes(full).sha } }, full).deck;
  };

  it("the copy's kit says figureReader 2 and draws every page exactly as the deck", () => {
    const deck = deckCiting(keyOf(f, "363.6 million"));
    const why: string[] = [];
    const out = kitForCopy(deck, full, (r) => why.push(r));
    expect(why).toEqual([]);
    expect(out!.kit.input.figureReader).toBe(2);
    // The copy redraws as it is stored, and reads as the shared deck does (its refs are the cut kit's own).
    const again = rebuildDeck(out!.deck, out!.kit).deck.slides.map((s) => s.html);
    expect(again).toEqual(out!.deck.slides.map((s) => s.html));
    expect(again.map(read)).toEqual(deck.slides.map((s) => read(s.html)));
    expect(simpleDeckEditable(out!.deck)).toBe(true);
  });

  it("a page citing the '(m)' cell prints it with its scale; its copy carries no kit, as a '(m)' column's cell does today", () => {
    const deck = deckCiting(keyOf(f, "363.6", "Hotel overnight stays (m)"));
    expect(read(deck.slides.at(-1)!.html)).toContain("363.6 million overnight stays");
    // The cut kit keeps the figure, never the row's words, so the cell reads bare there (share-kit.ts passageless):
    // the copy reads but can't be redrawn. The same for a cell under a "Value (m)" column before this change.
    const why: string[] = [];
    expect(kitForCopy(deck, full, (r) => why.push(r))).toBeNull();
    expect(why.join(" ")).toContain("is not in the cut kit");
  });
});
