/**
 * A deck's PowerPoint download (export-pptx.ts), on the first real deck (battery storage, 15 Nov; fixtures/deck-v2.ts)
 * drawn by code as stored: a 16:9 file with a slide per page, whose titles and words are text boxes (figures as text),
 * tables PowerPoint tables, and charts pictures cut from the renderer's drawing, or the chart's words when there is no
 * renderer. The stored HTML is only parsed: nothing reaches the renderer but the deck's own css and pages. Stub
 * renderer calls: no browser, no network.
 */
import { describe, expect, it, vi } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import type { SimpleDeck, SlideBoxes } from "@simplesurface/shared";
import { rebuildDeck } from "../deck.js";
import {
  bodyBlocksOf,
  deckPptx,
  fixParagraphs,
  hexOf,
  lookOf,
  type DeckPptxOptions,
} from "../export-pptx.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const deck: SimpleDeck = rebuildDeck(batteryWritten(), KIT).deck;

/** A 1x1 PNG: what the stub renderer draws every page as. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

/** The file's slides' XML, in order, and its presentation part. */
function partsOf(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const slides = Object.keys(files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(/(\d+)\.xml/.exec(a)![1]) - Number(/(\d+)\.xml/.exec(b)![1]))
    .map((k) => strFromU8(files[k]!));
  return { slides, presentation: strFromU8(files["ppt/presentation.xml"]!), files };
}
/** Every run of words on a slide, joined. */
const wordsOf = (xml: string) =>
  [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)]
    .map((m) => m[1])
    .join(" ")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Renderer stubs: a picture of each page, and each page's charts where the page has them. */
function renderer() {
  const sent: { css: string; slides: { html: string }[] }[] = [];
  const render = vi.fn(async (d: { css: string; slides: { html: string }[] }) => {
    sent.push(d);
    return d.slides.map((_, i) => ({ n: i + 1, png: PNG }));
  }) as unknown as NonNullable<DeckPptxOptions["render"]>;
  const measure = vi.fn(async (d: { slides: { html: string }[] }) =>
    d.slides.map(
      (s): SlideBoxes => ({
        runs: [],
        figs: [],
        charts: (s.html.match(/data-chart=/g) ?? []).map(() => ({
          box: { x: 64, y: 240, w: 740, h: 360 },
        })),
      })
    )
  ) as unknown as NonNullable<DeckPptxOptions["measure"]>;
  return { render, measure, sent };
}

describe("deckPptx", () => {
  it("one 16:9 slide per page, titled after the deck", async () => {
    const { render, measure } = renderer();
    const { slides, presentation, files } = partsOf(await deckPptx(deck, { render, measure }));
    expect(slides).toHaveLength(deck.slides.length);
    // 13.333 x 7.5 in, in EMU.
    expect(presentation).toMatch(/<p:sldSz cx="12192000" cy="6858000"/);
    expect(strFromU8(files["docProps/core.xml"]!)).toContain(`<dc:title>${deck.title}</dc:title>`);
  });

  it("titles, words and figures are text, on every slide", async () => {
    const { render, measure } = renderer();
    const { slides } = partsOf(await deckPptx(deck, { render, measure }));
    expect(wordsOf(slides[0]!)).toContain("Global grid-scale battery storage outlook 2025–2030");
    expect(wordsOf(slides[0]!)).toContain("the investment committee");
    const two = wordsOf(slides[1]!);
    expect(two).toContain("battery storage capacity is set to grow");
    // A figure is words the analyst can edit, bold as the page shows it.
    expect(two).toContain("790");
    expect(slides[1]!).toMatch(/<a:rPr[^>]*b="1"[^>]*>(?:(?!<\/a:r>).)*<a:t>790<\/a:t>/s);
    // The footer: its source and the page's place.
    expect(two).toContain("02 / 06");
    expect(two).toMatch(/Source: 1\. Battery Energy Storage Systems/);
    // Every word of every page's title is on its slide.
    for (const [i, s] of deck.slides.entries()) {
      const title = /<h1 class="ss-title">(.*?)<\/h1>/.exec(s.html)![1]!.replace(/<[^>]+>/g, "");
      for (const w of title.split(/\s+/)) expect(wordsOf(slides[i]!)).toContain(w);
    }
  });

  it("a table is a PowerPoint table: its head, its rows, numbers to the right, the focus row tinted", async () => {
    const { render, measure } = renderer();
    const { slides } = partsOf(await deckPptx(deck, { render, measure }));
    const tbl = /<a:tbl>.*?<\/a:tbl>/s.exec(slides[1]!)?.[0] ?? "";
    expect(tbl).not.toBe("");
    expect(tbl.match(/<a:tr /g)).toHaveLength(4);
    expect(wordsOf(tbl).replace(/\s+/g, " ")).toMatch(
      /^Period Scenario Capacity End of 2024 Installed base ~ ?150 1 GW 2030 IEA Stated Policies 790 1 GW 2030 IEA Net Zero Emissions 1,200–1,500 1 GW$/
    );
    expect(tbl).toContain('algn="r"');
    expect(tbl).toMatch(/<a:solidFill><a:srgbClr val="[0-9A-F]{6}"\/><\/a:solidFill>\s*<\/a:tcPr>/);
    // Each cell's source number is a superscript run, never digits run on into the figure ("~1501 GW").
    const marks = [
      ...tbl.matchAll(/<a:r><a:rPr([^>]*)>(?:(?!<\/a:r>).)*?<a:t>1<\/a:t><\/a:r>/gs),
    ].map((m) => m[1]!);
    expect(marks).toHaveLength(3);
    for (const m of marks) expect(m).toContain('baseline="30000"');
  });

  it("a chart is a picture cut from the renderer's drawing of its page; only the stored pages with charts are sent", async () => {
    const { render, measure, sent } = renderer();
    const { slides, files } = partsOf(await deckPptx(deck, { render, measure }));
    const withCharts = deck.slides.filter((s) => s.html.includes("data-chart="));
    expect(withCharts.length).toBeGreaterThan(0);
    expect(sent).toEqual([{ css: deck.css, slides: withCharts.map((s) => ({ html: s.html })) }]);
    deck.slides.forEach((s, i) => {
      const pics = slides[i]!.match(/<p:pic>/g)?.length ?? 0;
      expect(pics, `slide ${i + 1}`).toBe((s.html.match(/data-chart=/g) ?? []).length);
    });
    // Cut to the chart: a crop of the page's picture.
    expect(slides[2]!).toMatch(/<a:srcRect l="\d+" r="\d+" t="\d+" b="\d+"\/>/);
    expect(Object.keys(files).some((k) => k.startsWith("ppt/media/") && k.endsWith(".png"))).toBe(
      true
    );
  });

  it("without a renderer the file is still made, and each chart is its words (its title and labels)", async () => {
    const log = vi.fn();
    const { slides } = partsOf(
      await deckPptx(deck, {
        render: (async () => null) as unknown as DeckPptxOptions["render"],
        measure: (async () => null) as unknown as DeckPptxOptions["measure"],
        log,
      })
    );
    expect(slides).toHaveLength(deck.slides.length);
    expect(slides.join("")).not.toContain("<p:pic>");
    const three = wordsOf(slides[2]!);
    expect(three).toContain("Share of global cumulative grid-scale BESS capacity");
    expect(three).toMatch(/China 60%/);
    expect(three).toMatch(/US 20.4%/);
    expect(log).toHaveBeenCalledWith(
      "deck pptx: charts as words (no renderer)",
      expect.any(Object)
    );
  });

  it("a page whose charts the renderer can't place has them as words; the others keep their pictures", async () => {
    const { render } = renderer();
    const measure = (async (d: { slides: unknown[] }) =>
      d.slides.map(() => ({
        runs: [],
        figs: [],
        charts: [],
      }))) as unknown as DeckPptxOptions["measure"];
    const { slides } = partsOf(await deckPptx(deck, { render, measure }));
    expect(slides.join("")).not.toContain("<p:pic>");
    expect(wordsOf(slides[2]!)).toMatch(/China 60%/);
  });

  it("is well formed: every paragraph has at most one pPr, and it comes first (no repair prompt)", async () => {
    const { render, measure } = renderer();
    const { slides } = partsOf(await deckPptx(deck, { render, measure }));
    let paragraphs = 0;
    for (const xml of slides)
      for (const [, inner] of xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)) {
        paragraphs++;
        const pprs = inner!.match(/<a:pPr\b/g)?.length ?? 0;
        expect(pprs).toBeLessThanOrEqual(1);
        if (pprs) expect(inner!.trimStart().startsWith("<a:pPr")).toBe(true);
      }
    expect(paragraphs).toBeGreaterThan(50);
  });

  it("never runs anything on the page: a script or handler in the HTML is not text, not a shape, not sent anywhere", async () => {
    const { render, measure, sent } = renderer();
    const hostile: SimpleDeck = {
      ...deck,
      slides: [
        {
          ...deck.slides[1]!,
          html: deck.slides[1]!.html.replace(
            "</main>",
            `<script>alert("x")</script><img src="x" onerror="alert(1)"></main>`
          ),
        },
      ],
    };
    const { slides } = partsOf(await deckPptx(hostile, { render, measure }));
    expect(wordsOf(slides[0]!)).not.toContain("alert");
    // No chart on that page: the renderer is not asked.
    expect(sent).toHaveLength(0);
  });
});

describe("reading a page", () => {
  it("reads the deck's look from its stylesheet: faces, title size, colours", () => {
    const look = lookOf(deck.css);
    expect(look.sans).toBe("Geist");
    expect(look.mono).toBe("IBM Plex Mono");
    expect(look.titleSize).toBeGreaterThan(20);
    expect(hexOf(look.vars.get("accent") ?? "")).toMatch(/^[0-9A-F]{6}$/);
  });

  it("reads a body as rows, columns, tables and words in order", () => {
    const blocks = bodyBlocksOf(deck.slides[1]!.html, deck.css);
    expect(blocks.map((b) => b.k)).toEqual(["text", "box"]);
    const row = blocks[1] as Extract<(typeof blocks)[number], { k: "box" }>;
    expect(row.dir).toBe("h");
    // The table's column takes two shares (style="flex:2"), the words' column one.
    expect(row.weights).toEqual([2, 1]);
  });

  it("fixParagraphs keeps a paragraph's first pPr and its runs, and drops the repeats", () => {
    expect(
      fixParagraphs(
        '<a:p><a:pPr algn="l"><a:buNone/></a:pPr><a:r><a:t>A</a:t></a:r><a:pPr indent="0"><a:buNone/></a:pPr><a:r><a:t>B</a:t></a:r><a:pPr/><a:br/></a:p>'
      )
    ).toBe(
      '<a:p><a:pPr algn="l"><a:buNone/></a:pPr><a:r><a:t>A</a:t></a:r><a:r><a:t>B</a:t></a:r><a:br/></a:p>'
    );
    expect(fixParagraphs("<a:p><a:r><a:t>x</a:t></a:r></a:p>")).toBe(
      "<a:p><a:r><a:t>x</a:t></a:r></a:p>"
    );
  });

  it("colours: hex and rgb() to PowerPoint's form", () => {
    expect(hexOf("#0f0")).toBe("00FF00");
    expect(hexOf("#1a2b3c")).toBe("1A2B3C");
    expect(hexOf("rgb(255, 0, 16)")).toBe("FF0010");
    expect(hexOf("var(--x)")).toBeNull();
  });
});

describe("deckPptx when the renderer's connection is closed under it", () => {
  const LOCAL = { SLIDE_RENDER_URL: "http://localhost:8090" } as NodeJS.ProcessEnv;
  const closed = () =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("other side closed"), {
        name: "SocketError",
        code: "UND_ERR_SOCKET",
      }),
    });

  it("lays out from the HTML after two closed connections, and says why", async () => {
    const posts: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      posts.push(String(input));
      throw closed();
    }) as typeof fetch;
    const lines: [string, Record<string, unknown> | undefined][] = [];
    const bytes = await deckPptx(deck, {
      ...renderer(),
      env: LOCAL,
      fetchImpl,
      retryMs: [0, 0],
      log: (msg, fields) => lines.push([msg, fields]),
    });
    expect(partsOf(bytes).slides.length).toBe(deck.slides.length);
    // The layout was asked twice (sent again once), then the file was made without it.
    expect(posts.filter((u) => u.endsWith("/layout")).length).toBe(2);
    expect(lines.find(([m]) => m.startsWith("deck pptx: laid out from the HTML"))).toEqual([
      "deck pptx: laid out from the HTML (no layout from the renderer)",
      {
        slides: deck.slides.length,
        reason: "slide layout unavailable",
        renderer: { error: "fetch failed", code: "UND_ERR_SOCKET" },
      },
    ]);
  });

  it("uses the layout when the second send answers", async () => {
    const posts: string[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      posts.push(String(input));
      if (posts.length === 1) throw closed();
      const body = JSON.parse(String(init?.body)) as { slides: unknown[] };
      return Response.json({
        slides: body.slides.map((_, i) => ({
          n: i + 1,
          layout: { ground: "rgb(255, 255, 255)", items: [] },
        })),
      });
    }) as typeof fetch;
    const lines: string[] = [];
    await deckPptx(deck, {
      ...renderer(),
      env: LOCAL,
      fetchImpl,
      retryMs: [0, 0],
      log: (msg) => lines.push(msg),
    });
    expect(posts.filter((u) => u.endsWith("/layout")).length).toBe(2);
    expect(lines).toContain("slide layout connection closed; sending again");
    expect(lines.some((m) => m.startsWith("deck pptx: laid out from the HTML"))).toBe(false);
  });
});
