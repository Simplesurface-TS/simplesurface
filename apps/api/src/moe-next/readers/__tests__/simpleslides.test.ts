import { describe, expect, it } from "vitest";
import { SIMPLESLIDES_MIME } from "@simplesurface/shared";
import { coverPage, framePage } from "../../../simpleslides/frame.js";
import { fileKind, readerFor } from "../index.js";
import { slideText } from "../simpleslides.js";

const cover = coverPage({
  title: "Battery storage outlook 2025–2030",
  subtitleHtml: 'Installed capacity reaches <span class="fig">790 GW</span> by 2030.',
  kicker: "Market outlook",
  date: "20 Nov 2026",
  source: "Source: BNEF (2025)",
  hero: { html: '<span class="fig">790<span class="fig-u">GW</span></span>', label: "by 2030" },
  meta: [{ label: "For", value: "Investment committee" }],
});

const chartPage = framePage({
  label: "Regional concentration",
  titleHtml: "China holds <em>over half</em> of new capacity",
  body:
    '<div class="ss-row"><div class="ss-card"><p class="ss-kicker">Share of additions</p>' +
    '<svg viewBox="0 0 400 200"><style>.x{fill:red}</style><text x="0" y="10">China</text>' +
    '<text x="0" y="30">54%</text><text x="0" y="50">US</text><text x="0" y="70">21%</text></svg></div>' +
    '<div class="ss-panel"><p class="ss-lede">The rest of the world &amp; Europe trail <b>well behind</b>.</p>' +
    "<ul><li>Europe: 12%</li><li>Rest of world: 13%</li></ul></div></div>",
  source: "Source: BNEF 2025 storage tracker; IEA (2024)",
  page: 2,
  total: 3,
});

const wordsPage = framePage({
  label: "Next steps",
  titleHtml: "What we would do next",
  body: '<div class="ss-panel"><p>Commission a site study.</p><p>Talk to two integrators.</p></div>',
  source: "",
  page: 3,
  total: 3,
});

const deckBytes = (slides: { id: string; html: string }[]) =>
  new TextEncoder().encode(
    JSON.stringify({
      kind: "simpleslides",
      v: 1,
      theme: "classic",
      title: "Battery deck",
      css: ".ss-slide{}",
      slides: slides.map((s) => ({ ...s, refs: [], charts: [] })),
    })
  );

const read = (bytes: Uint8Array) =>
  readerFor("simpleslides")({ name: "Battery deck", mimeType: SIMPLESLIDES_MIME, bytes });

describe("simpleslides reader", () => {
  it("is the reader for a deck Moe made", () => {
    expect(fileKind("simpleslides", SIMPLESLIDES_MIME, "Battery deck")).toBe("simpleslides");
  });

  it("gives each slide's number, title and visible words, with figures and the source line", () => {
    const s = slideText(chartPage, 2);
    expect(s.title).toBe("China holds over half of new capacity");
    expect(s.source).toBe("Source: BNEF 2025 storage tracker; IEA (2024)");
    const body = s.lines.join("\n");
    // Chart labels and values are kept; the chart's stylesheet and the page mark are not.
    expect(body).toContain("China 54% US 21%");
    expect(body).toContain("The rest of the world & Europe trail well behind.");
    expect(body).toContain("Europe: 12%");
    expect(body).not.toMatch(/fill:red|<|02 \/ 03/);
  });

  it("reads the whole deck into passages, one per slide, the cover first", async () => {
    const reading = await read(
      deckBytes([
        { id: "p1", html: cover },
        { id: "p2", html: chartPage },
        { id: "p3", html: wordsPage },
      ])
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.passages).toHaveLength(3);
    expect(reading.passages[0]).toMatch(/^Slide 1: Battery storage outlook 2025–2030: /);
    expect(reading.passages[0]).toContain("Installed capacity reaches 790 GW by 2030.");
    expect(reading.passages[1]).toMatch(/^Slide 2: China holds over half of new capacity: /);
    expect(reading.passages[1]).toContain("Source: BNEF 2025 storage tracker; IEA (2024)");
    expect(reading.passages[2]).toBe(
      "Slide 3: What we would do next: Next steps\nCommission a site study.\nTalk to two integrators."
    );
    expect(reading.note).toBeUndefined();
  });

  it("says plainly when the file is not a deck, or has no slides", async () => {
    expect(await read(new TextEncoder().encode("not json"))).toEqual({
      ok: false,
      reason: "Moe couldn't open this deck. Its file may be damaged.",
    });
    expect(await read(deckBytes([]))).toEqual({
      ok: false,
      reason: "This deck has no slides yet.",
    });
  });

  it("cuts a long slide into passages that each say which slide they are", async () => {
    const long = framePage({
      label: "Detail",
      titleHtml: "Long page",
      body: Array.from(
        { length: 60 },
        (_, i) => `<p>Point ${i + 1}: a sentence of words.</p>`
      ).join(""),
      source: "Source: notes",
      page: 2,
    });
    const reading = await read(deckBytes([{ id: "p2", html: long }]));
    expect(reading.ok && reading.passages.length).toBeGreaterThan(1);
    if (reading.ok)
      for (const p of reading.passages) {
        expect(p.startsWith("Slide 1: Long page: ")).toBe(true);
        expect(p.length).toBeLessThanOrEqual(1200);
      }
  });
});
