/**
 * The deck PowerPoint's Sources slide (pptx-sources.ts): 21 long source titles, as the page draws them (one unwrapped
 * line each, the browser's layout holding each title's whole width), come out inside the slide on the one Sources
 * slide the deck shows (never continued on another: pptx-slide-count.test.ts), every source in full in its notes. No
 * browser: the layout is a stub that reproduces the bug.
 */
import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import type { DrawnPage, LayoutRun, LayoutText, SimpleDeck } from "@simplesurface/shared";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { placeSources, sourceRowsOf, sourcesNotes } from "../pptx-sources.js";
import { sourceRowTitle, sourcesPages, type SourceRef } from "../assemble.js";
import { paletteOf } from "../../slide-maker/theme.js";

const EMU = 914400;
const SLIDE_W = 13.333 * EMU;
const SLIDE_H = 7.5 * EMU;

const titles = Array.from(
  { length: 21 },
  (_, i) =>
    `Source ${i + 1}: A deliberately long report title about grid-scale battery storage deployment, ` +
    `interconnection queues and the permitting reforms that shape them across regions (${2000 + i})`
);

const font = {
  family: "Arial",
  size: 15,
  weight: 400,
  italic: false,
  color: "rgb(20, 20, 20)",
  letterSpacing: 0,
  transform: "none" as const,
  underline: false,
  shift: "none" as const,
};
const run = (text: string): LayoutRun => ({ text, font });
const text = (
  x: number,
  y: number,
  w: number,
  t: string,
  over: Partial<LayoutText> = {}
): LayoutText => ({
  k: "text",
  box: { x, y, w, h: 20 },
  lines: [{ x, y, w, h: 20 }],
  align: "left",
  lineHeight: 20,
  nowrap: false,
  balanced: false,
  clipped: false,
  runs: [run(t)],
  role: null,
  cls: "",
  ...over,
});

const html =
  `<section class="ss-slide"><h1 class="ss-title">Sources</h1><ol class="ss-refs">` +
  titles
    .map(
      (t, i) =>
        `<li class="ss-ref"><span class="ss-ref-n">${String(i + 1).padStart(2, "0")}</span><div class="ss-ref-main">` +
        `<div class="ss-ref-title">${t}</div><div class="ss-ref-meta">ehpa.org</div></div></li>`
    )
    .join("") +
  `<li class="ss-ref"><span class="ss-ref-n"></span><div class="ss-ref-main"><div class="ss-ref-title">+3 more</div></div></li>` +
  `</ol></section>`;

const deck: SimpleDeck = {
  kind: "simpleslides",
  v: 1,
  theme: "t",
  title: "Deck",
  css: "",
  slides: [{ id: "s1", html, refs: [], charts: [] }],
} as unknown as SimpleDeck;

/** The page as the browser lays it out: each title one nowrap line, its whole width, the second column at 708 px. */
const page: DrawnPage = {
  ground: "rgb(255, 255, 255)",
  groundGradient: null,
  cover: false,
  dark: false,
  items: [
    text(64, 60, 400, "Sources", { role: "title" }),
    ...titles.map((t, i) =>
      text(i < 11 ? 92 : 736, 160 + (i % 11) * 29, 480, t, {
        nowrap: true,
        clipped: true,
        cls: "ss-ref-title",
        lines: [{ x: i < 11 ? 92 : 736, y: 160 + (i % 11) * 29, w: 1500, h: 20 }],
      })
    ),
    text(64, 672, 900, "Source: various", { role: "source" }),
  ],
};

describe("the Sources slide in the PowerPoint", () => {
  it("21 long titles: one slide as the deck shows it, every shape inside the slide, every source in its notes", async () => {
    const layout = (async () => [page]) as unknown as DeckPptxOptions["layout"];
    const render = (async () => []) as unknown as DeckPptxOptions["render"];
    const bytes = await deckPptx(deck, { layout, render });
    const files = unzipSync(new Uint8Array(bytes));
    const slides = Object.keys(files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(/(\d+)\.xml/.exec(a)![1]) - Number(/(\d+)\.xml/.exec(b)![1]))
      .map((k) => strFromU8(files[k]!));
    // The deck shows one Sources page: the file has one Sources slide (26 Nov: it was continued on more slides).
    expect(slides).toHaveLength(1);
    const xml0 = slides[0]!;
    // Every row is on the slide, numbered, its title whole or cut with "…" as the page draws it; then "+3 more".
    for (const [i, t] of titles.entries()) {
      expect(xml0).toContain(`<a:t>${String(i + 1).padStart(2, "0")}</a:t>`);
      expect(xml0).toContain(`<a:t>${t.slice(0, 30)}`);
    }
    expect(xml0).toContain("+3 more");
    // No source is dropped from the file: the notes list each in full.
    const notes = Object.keys(files)
      .filter((k) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k))
      .map((k) => strFromU8(files[k]!))
      .join(" ");
    for (const t of titles) expect(notes).toContain(t.replace(/&/g, "&amp;"));
    for (const xml of slides) {
      for (const m of xml.matchAll(
        /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g
      )) {
        const [x, y, w, h] = m.slice(1).map(Number) as [number, number, number, number];
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(SLIDE_W + 1);
        expect(y + h).toBeLessThanOrEqual(SLIDE_H + 1);
      }
      // Titles keep the page's 11.25 pt; nothing is set below the page's smallest (the 8.25 pt meta line).
      for (const m of xml.matchAll(/sz="(\d+)"/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(800);
      expect(xml).not.toContain('wrap="none"');
    }
  });
});

describe("placeSources: a Sources page's rows on its one slide", () => {
  const g = { x: 64, y: 150, w: 1152, h: 510 };
  const row = (i: number, long = false) => ({
    title: long ? titles[i % titles.length]! : `Source ${i + 1}`,
    meta: "ehpa.org · 2025",
  });
  const inside = (ps: ReturnType<typeof placeSources>) =>
    ps.every(
      (p) => p.x >= g.x && p.x + p.w <= g.x + g.w + 0.5 && p.y >= g.y && p.y + p.h <= g.y + g.h
    );

  it.each([1, 6, 18, 40, 80, 200])(
    "%i rows: all inside the body, never more than the one slide",
    (n) => {
      for (const long of [false, true]) {
        const page = { rows: Array.from({ length: n }, (_, i) => row(i, long)), more: 0 };
        const ps = placeSources(page, [], g);
        expect(inside(ps)).toBe(true);
        // Every row it holds, numbered in order; a list it can't hold ends on how many more there are.
        const numbered = ps.filter((p) => p.n);
        expect(numbered.map((p) => p.n)).toEqual(numbered.map((_, i) => i + 1));
        const more = ps.find((p) => p.row.more);
        expect(numbered.length + Number(/\d+/.exec(more?.row.title ?? "0")![0])).toBe(n);
      }
    }
  );

  it("short titles stay whole and wrapped (the roomiest form); a full page goes on one line as the page draws it", () => {
    const few = placeSources({ rows: [row(0), row(1)], more: 0 }, [], g);
    expect(few.every((p) => !p.oneLine && p.meta)).toBe(true);
    const many = placeSources(
      { rows: Array.from({ length: 18 }, (_, i) => row(i, true)), more: 0 },
      [],
      g
    );
    expect(many).toHaveLength(18);
    expect(many.every((p) => p.oneLine)).toBe(true);
  });

  it('a page closed on "+N more" lists the rest from the deck\'s sources when the slide holds them', () => {
    const all = Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, name: `Source ${i + 1}` }));
    const page = {
      rows: all.slice(0, 5).map((s) => ({ title: s.name, meta: "" })),
      more: 3,
      moreLine: "+3 more",
    };
    const ps = placeSources(page, all, g);
    expect(ps.map((p) => p.row.title)).toEqual(all.map((s) => s.name));
    // Without the deck's sources (no kit): the page's own rows and its "+3 more".
    expect(placeSources(page, [], g).at(-1)?.row).toMatchObject({ title: "+3 more", more: true });
  });

  it("a title-only row takes its source's link, found by the title the page drew (its year included)", () => {
    const url = "https://www.ehpa.org/news?id=7&lang=en";
    const all: SourceRef[] = [
      { key: "u:1", name: "Heat pump sales drop", url, host: "ehpa.org", date: "2025-03-12" },
      { key: "t:2", name: "An undated, unlinked note" },
    ];
    const page = {
      rows: all.map((s) => ({ title: sourceRowTitle(s, true), meta: "" })),
      more: 0,
      compact: true,
      cols: 2 as const,
    };
    const ps = placeSources(page, all, g);
    expect(ps.map((p) => p.row.title)).toEqual(["Heat pump sales drop (2025)", all[1]!.name]);
    expect(ps[0]!.row).toMatchObject({ url, link: "ehpa.org" });
    expect(ps[1]!.row.url).toBeUndefined();
    expect(sourcesNotes(page, all)).toContain(`1. Heat pump sales drop (2025) ${url}`);
  });
});

describe("a title-only row links only when its title is one source's", () => {
  const g = { x: 64, y: 150, w: 1152, h: 510 };
  it("two sources of one title on two sites: neither row links to the other's page; a unique title still links", () => {
    const all: SourceRef[] = [
      {
        key: "u:a",
        name: "Annual report 2024",
        url: "https://a.example.com/ar",
        host: "a.example.com",
      },
      {
        key: "u:b",
        name: "Annual report 2024",
        url: "https://b.example.org/ar",
        host: "b.example.org",
      },
      { key: "u:c", name: "Heat pump sales drop", url: "https://www.ehpa.org/x", host: "ehpa.org" },
    ];
    const page = {
      rows: all.map((s) => ({ title: sourceRowTitle(s, true), meta: "" })),
      more: 0,
      compact: true,
      cols: 2 as const,
    };
    const ps = placeSources(page, all, g);
    expect(ps.map((p) => p.row.url)).toEqual([undefined, undefined, "https://www.ehpa.org/x"]);
    const notes = sourcesNotes(page, all);
    expect(notes).not.toContain("a.example.com/ar");
    expect(notes).not.toContain("b.example.org/ar");
  });
});

describe("an old deck's Sources page in the PPTX (made before dates): links added, its words unchanged", () => {
  const url = "https://www.ehpa.org/news/sales-2024";
  // The page an old kit draws: no date anywhere.
  const old: SourceRef[] = [
    { key: "u:1", name: "Heat pump sales drop", url, host: "ehpa.org", publisher: "EHPA" },
    { key: "t:2", name: "Pump it down (EHPA 2025)", year: "2025" },
  ];
  const oldHtml = sourcesPages([old], paletteOf("classic"))[0]!.body;

  it("its rows read as before, the domain's link kept beside them", () => {
    expect(oldHtml).not.toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}/);
    const rows = sourceRowsOf(oldHtml).rows;
    expect(rows.map(({ title, meta }) => ({ title, meta }))).toEqual([
      { title: "Heat pump sales drop", meta: "EHPA · ehpa.org" },
      { title: "Pump it down (EHPA 2025)", meta: "2025" },
    ]);
    expect(rows[0]).toMatchObject({ url, link: "ehpa.org" });
    expect(rows[1]!.url).toBeUndefined();
  });

  it("the slide's text runs are the page's words; the domain run links", async () => {
    const one = { ...deck, slides: [{ id: "e", html: oldHtml, refs: [], charts: [] }] };
    const layout = (async () => [page]) as unknown as DeckPptxOptions["layout"];
    const render = (async () => []) as unknown as DeckPptxOptions["render"];
    const files = unzipSync(
      new Uint8Array(await deckPptx(one as unknown as SimpleDeck, { layout, render }))
    );
    const slide = strFromU8(files["ppt/slides/slide1.xml"]!);
    const texts = [...slide.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]);
    expect(texts.join("|")).toContain("Heat pump sales drop|EHPA · |ehpa.org");
    expect(texts).toContain("Pump it down (EHPA 2025)");
    expect(slide).toMatch(/<a:hlinkClick r:id="rId\d+"(?:(?!<\/a:r>).)*<a:t>ehpa\.org<\/a:t>/);
  });
});

describe("the Sources slide's links (27 Nov: no source link could be followed in the PPTX)", () => {
  const url = "https://www.ehpa.org/news/sales?id=7&lang=en";
  const refs: SourceRef[] = [
    { key: "u:1", name: "Heat pump sales drop", url, host: "ehpa.org", date: "2025-03-12" },
    { key: "t:2", name: "A note with no address" },
  ];
  const sourcesHtml = sourcesPages([refs], paletteOf("classic"))[0]!.body;

  it("the page's rows keep their link: the href, and the domain it is drawn as", () => {
    const read = sourceRowsOf(sourcesHtml);
    expect(read.rows[0]).toEqual({
      title: "Heat pump sales drop",
      meta: "12 Mar 2025 · ehpa.org",
      url,
      link: "ehpa.org",
      n: 1,
    });
    expect(read.rows[1]).toEqual({ title: "A note with no address", meta: "", n: 2 });
  });

  it("the domain run carries the hyperlink and the notes carry the URL, in a well-formed file", async () => {
    const one = { ...deck, slides: [{ id: "e", html: sourcesHtml, refs: [], charts: [] }] };
    const layout = (async () => [page]) as unknown as DeckPptxOptions["layout"];
    const render = (async () => []) as unknown as DeckPptxOptions["render"];
    const files = unzipSync(
      new Uint8Array(await deckPptx(one as unknown as SimpleDeck, { layout, render }))
    );
    const slide = strFromU8(files["ppt/slides/slide1.xml"]!);
    const rels = strFromU8(files["ppt/slides/_rels/slide1.xml.rels"]!);
    // The run that reads "ehpa.org" links; the date before it does not.
    const linked = [
      ...slide.matchAll(
        /<a:r><a:rPr[^>]*>(?:(?!<\/a:rPr>).)*<a:hlinkClick r:id="(rId\d+)"(?:(?!<\/a:r>).)*<a:t>([^<]*)<\/a:t><\/a:r>/g
      ),
    ];
    expect(linked.map((m) => m[2])).toEqual(["ehpa.org"]);
    const rid = linked[0]![1]!;
    expect(rels).toContain(
      `Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${url.replace(/&/g, "&amp;")}" TargetMode="External"`
    );
    expect(slide).toContain("<a:t>12 Mar 2025 · </a:t>");
    const notes = Object.keys(files)
      .filter((k) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k))
      .map((k) => strFromU8(files[k]!))
      .join(" ");
    expect(notes).toContain(url.replace(/&/g, "&amp;"));
  });
});
