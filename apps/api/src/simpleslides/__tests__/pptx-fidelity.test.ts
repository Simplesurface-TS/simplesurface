/**
 * The deck .pptx against the browser, with no browser and no PowerPoint: each fixture deck as stored, with the layout
 * the slide renderer's browser gave its pages (POST /layout, recorded by scripts/pptx-fidelity.ts with
 * UPDATE_FIXTURES=1), exported, and the file read back.
 *
 *   placement  every block of words the page draws has a text box of its own within 2 px of the browser's box;
 *              every table sits where the browser drew it, each column within 1 px of its width
 *   charts     every chart code has values for is a native chart (no picture on the slide)
 *   words      the words in the file are the words the page shows, no more and no fewer (a chart's own words aside;
 *              the slide number field shows "3" where the page shows "03")
 *   structure  every part is well-formed XML, every relationship points at a part that is there with a content type,
 *              every slide sits on a layout of the deck's master, and each paragraph has at most one pPr, first;
 *              every page but the cover has its title in the title placeholder and its number as a field
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, LayoutRun, LayoutText, SimpleDeck } from "@simplesurface/shared";
import { readDrawnPage } from "../../lib/slide-layout.js";
import type { SlideKit } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { pageWords } from "../pptx-placed.js";

const DIR = path.join(__dirname, "fixtures", "layouts");
const DECKS = ["battery", "heatpump-b", "grocery"];

type Fixture = { deck: SimpleDeck; kit: SlideKit; layouts: DrawnPage[] };
const load = (name: string): Fixture => {
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), "utf8")) as {
    deck: SimpleDeck;
    kit: SlideKit;
    layouts: unknown[];
  };
  // Read as the API reads the renderer's answer.
  const layouts = raw.layouts.map(readDrawnPage);
  if (layouts.some((l) => !l)) throw new Error(`${name}: a stored layout does not read`);
  return { deck: raw.deck, kit: raw.kit, layouts: layouts as DrawnPage[] };
};

const EMU_PER_PX = 9525;
const unxml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const words = (s: string) =>
  s.replaceAll(String.fromCharCode(160), " ").split(/\s+/).filter(Boolean);
const textOfRuns = (runs: LayoutRun[]) =>
  words(runs.map((r) => (r.br ? " " : "") + r.text).join(""))
    .join(" ")
    .toLowerCase();

type Shape = { x: number; y: number; w: number; h: number; text: string; xml: string };
/** A slide's shapes with words (text boxes), its tables and its charts, in px. */
function shapesOf(xml: string) {
  const at = (s: string) => {
    const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(s);
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(s);
    return {
      x: off ? Number(off[1]) / EMU_PER_PX : 0,
      y: off ? Number(off[2]) / EMU_PER_PX : 0,
      w: ext ? Number(ext[1]) / EMU_PER_PX : 0,
      h: ext ? Number(ext[2]) / EMU_PER_PX : 0,
    };
  };
  const paraText = (s: string) =>
    [...s.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
      .map((p) =>
        // The slide number field shows the slide's number as the page writes it ("07").
        [
          ...p[1]!
            .replace(
              /<a:fld [^>]*type="slidenum">(?:(?!<\/a:fld>)[\s\S])*?<a:t>(\d+)<\/a:t><\/a:fld>/g,
              (_, n: string) => `<a:t>${n.padStart(2, "0")}</a:t>`
            )
            .matchAll(/<a:t>([^<]*)<\/a:t>|<a:br\/>/g),
        ]
          .map((m) => (m[1] === undefined ? " " : unxml(m[1])))
          .join("")
      )
      .join(" ");
  const texts: Shape[] = [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)]
    .map((m) => ({ ...at(m[0]), text: paraText(m[0]), xml: m[0] }))
    .filter((s) => s.text.trim());
  const frames = [...xml.matchAll(/<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g)].map((m) => m[0]);
  const tables = frames
    .filter((f) => f.includes("<a:tbl>"))
    .map((f) => ({
      ...at(f),
      cols: [...f.matchAll(/<a:gridCol w="(\d+)"/g)].map((c) => Number(c[1]) / EMU_PER_PX),
      text: [...f.matchAll(/<a:tc\b[\s\S]*?<\/a:tc>/g)].map((c) => paraText(c[0])).join(" "),
    }));
  const charts = frames.filter((f) => f.includes("/chart")).map(at);
  return { texts, tables, charts, pics: (xml.match(/<p:pic>/g) ?? []).length };
}

/** A well-formed XML part: every tag closed in order. */
function wellFormed(xml: string): string | null {
  const stack: string[] = [];
  for (const m of xml.matchAll(
    /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<(\?|!)[^>]*>|<[^>]*>/g
  )) {
    if (m[5]) continue;
    if (!m[2]) return `malformed tag ${m[0].slice(0, 60)}`;
    if (m[1]) {
      if (stack.pop() !== m[2]) return `</${m[2]}> closes the wrong element`;
    } else if (!m[4]) stack.push(m[2]);
  }
  return stack.length ? `<${stack[stack.length - 1]}> is never closed` : null;
}

async function exported(f: Fixture) {
  const layout = (async () => f.layouts) as unknown as DeckPptxOptions["layout"];
  const render = (async () => null) as unknown as DeckPptxOptions["render"];
  const bytes = await deckPptx(f.deck, { layout, render, kit: f.kit });
  const parts = unzipSync(new Uint8Array(bytes));
  const slides = Object.keys(parts)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(/(\d+)\.xml/.exec(a)![1]) - Number(/(\d+)\.xml/.exec(b)![1]));
  return { parts, slides, bytes };
}

describe.each(DECKS)("the %s deck's .pptx against the browser", (name) => {
  const f = load(name);

  it("places every block of words within 2 px of the browser's box, every table and column within 1 px", async () => {
    const { parts, slides } = await exported(f);
    let blocks = 0;
    slides.forEach((s, i) => {
      const { texts, tables } = shapesOf(strFromU8(parts[s]!));
      for (const it of f.layouts[i]!.items) {
        // The Sources list is drawn again in two wrapped columns inside the margins (pptx-sources.test.ts).
        if ((it.k === "text" || it.k === "box") && it.cls.includes("ss-ref")) continue;
        if (it.k === "text") {
          const key = textOfRuns(it.runs).slice(0, 40);
          if (!key) continue;
          blocks++;
          const own = texts.filter((t) => words(t.text).join(" ").toLowerCase().startsWith(key));
          expect(own.length, `slide ${i + 1}: "${key}" has a box of its own`).toBeGreaterThan(0);
          const off = Math.min(
            ...own.map((t) => {
              // A box that never wraps has room on the side away from its alignment.
              const x = it.nowrap && it.align !== "left" ? t.x + t.w : t.x;
              const want = it.nowrap && it.align !== "left" ? it.box.x + it.box.w : it.box.x;
              return Math.max(
                Math.abs(x - want) - (it.nowrap ? t.w : 0) * 0,
                Math.abs(t.y - it.box.y)
              );
            })
          );
          expect(off, `slide ${i + 1}: "${key}"`).toBeLessThanOrEqual(2);
        } else if (it.k === "table") {
          const t = tables.find(
            (x) => Math.abs(x.x - it.box.x) <= 1 && Math.abs(x.y - it.box.y) <= 1
          );
          expect(t, `slide ${i + 1}: the table is where the browser drew it`).toBeDefined();
          expect(t!.cols.length).toBe(it.cols.length);
          t!.cols.forEach((w, k) => expect(Math.abs(w - it.cols[k]!.w)).toBeLessThanOrEqual(1));
        }
      }
    });
    expect(blocks).toBeGreaterThan(40);
  });

  it("draws every chart code has values for as a native chart, never a picture", async () => {
    const { parts, slides } = await exported(f);
    let charts = 0;
    slides.forEach((s, i) => {
      const slots = f.layouts[i]!.items.filter(
        (x) => x.k === "chart" && x.box.w >= 4 && x.box.h >= 4
      );
      const got = shapesOf(strFromU8(parts[s]!));
      expect(got.pics, `slide ${i + 1}`).toBe(0);
      expect(got.charts.length, `slide ${i + 1}`).toBe(slots.length);
      charts += slots.length;
    });
    expect(charts).toBeGreaterThan(0);
    // Each chart's data is in the file, editable (its workbook).
    expect(Object.keys(parts).some((k) => /^ppt\/embeddings\/.*\.xlsx$/.test(k))).toBe(true);
  });

  it("holds the words each page shows, no more and no fewer (a chart's own words aside)", async () => {
    const { parts, slides } = await exported(f);
    slides.forEach((s, i) => {
      const page = f.layouts[i]!;
      const { texts, tables, charts } = shapesOf(strFromU8(parts[s]!));
      const inChart = (t: Shape) =>
        charts.some(
          (c) =>
            t.x + t.w / 2 >= c.x - 2 &&
            t.x + t.w / 2 <= c.x + c.w + 2 &&
            t.y + t.h / 2 >= c.y - 2 &&
            t.y + t.h / 2 <= c.y + c.h + 2
        ) ||
        page.items.some(
          (c) =>
            c.k === "chart" &&
            t.x + t.w / 2 >= c.box.x - 2 &&
            t.x + t.w / 2 <= c.box.x + c.box.w + 2 &&
            t.y + t.h / 2 >= c.box.y - 2 &&
            t.y + t.h / 2 <= c.box.y + c.box.h + 2
        );
      const file = [
        ...texts.filter((t) => !inChart(t)).flatMap((t) => words(t.text)),
        ...tables.flatMap((t) => words(t.text)),
      ].sort();
      const shown = pageWords(page).flatMap(words).sort();
      expect(file, `slide ${i + 1}`).toEqual(shown);
    });
  });

  it("is a well-formed file on the deck's own master: titles in the title placeholder, page numbers as fields, notes with sources", async () => {
    const { parts, slides } = await exported(f);
    const types = strFromU8(parts["[Content_Types].xml"]!);
    for (const [name, data] of Object.entries(parts)) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const xml = strFromU8(data);
      expect(wellFormed(xml), name).toBeNull();
      if (name.endsWith(".xml") && name !== "[Content_Types].xml")
        expect(types.includes(`PartName="/${name}"`), `${name} has a content type`).toBe(true);
      if (name.endsWith(".rels")) {
        const base = path.posix.dirname(path.posix.dirname(name));
        for (const m of xml.matchAll(/Target="([^"]+)"(?![^>]*TargetMode="External")/g)) {
          const target = m[1]!.startsWith("/")
            ? m[1]!.slice(1)
            : path.posix.normalize(path.posix.join(base, m[1]!));
          expect(parts[target], `${name} -> ${target}`).toBeDefined();
        }
      }
    }
    slides.forEach((s, i) => {
      const xml = strFromU8(parts[s]!);
      for (const [, inner] of xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)) {
        const pprs = inner!.match(/<a:pPr\b/g)?.length ?? 0;
        expect(pprs).toBeLessThanOrEqual(1);
        if (pprs) expect(inner!.trimStart().startsWith("<a:pPr")).toBe(true);
      }
      const rels = strFromU8(parts[s.replace("slides/", "slides/_rels/") + ".rels"]!);
      expect(rels, `slide ${i + 1} sits on a layout`).toMatch(/slideLayouts\/slideLayout\d+\.xml/);
      if (f.layouts[i]!.cover) return;
      expect(xml, `slide ${i + 1}: title placeholder`).toMatch(/<p:ph\b[^>]*type="title"/);
      expect(xml, `slide ${i + 1}: page number field`).toMatch(/<a:fld [^>]*type="slidenum">/);
      // Only the page mark and the label row carry it: a figure or a reference numbered as the slide stays words.
      expect((xml.match(/type="slidenum"/g) ?? []).length, `slide ${i + 1}`).toBeLessThanOrEqual(2);
    });
    // Each page that cites sources lists them in its notes.
    const notes = Object.keys(parts).filter((k) =>
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k)
    );
    expect(notes.map((k) => strFromU8(parts[k]!)).some((x) => x.includes("Sources"))).toBe(true);
    // The deck's faces carry an Office stand-in for a machine without them.
    const one = strFromU8(parts[slides[1]!]!);
    expect(one).toMatch(/<a:latin typeface="[^"]+" panose="[0-9A-F]{20}" pitchFamily="\d+"/);
  });
});

/** A slide's title placeholder: its height (px), its body properties and the breaks in its words. */
function titleShape(xml: string) {
  const sp = /<p:sp>(?:(?!<\/p:sp>)[\s\S])*?type="title"[\s\S]*?<\/p:sp>/.exec(xml)?.[0] ?? "";
  return {
    h: Number(/<a:ext cx="\d+" cy="(\d+)"\/>/.exec(sp)?.[1]) / EMU_PER_PX,
    bodyPr: /<a:bodyPr\b[^>]*\/?>(?:[\s\S]*?<\/a:bodyPr>)?/.exec(sp)?.[0] ?? "",
    breaks: (sp.match(/<a:br\b/g) ?? []).length,
  };
}

describe("a title in the file keeps the browser's lines (S6: never a line more into the body)", () => {
  const f = load("battery");
  const at = f.layouts.findIndex(
    (l) =>
      !l.cover && l.items.some((i) => i.k === "text" && i.role === "title" && i.lines.length > 1)
  );
  const titleOf = (l: DrawnPage) =>
    l.items.find((i) => i.k === "text" && i.role === "title") as LayoutText;

  it("writes the browser's breaks in a box as tall as its lines, never wraps again, and shrinks on overflow", async () => {
    const { parts, slides } = await exported(f);
    expect(at).toBeGreaterThan(0);
    f.layouts.forEach((l, i) => {
      if (l.cover) return;
      const t = titleShape(strFromU8(parts[slides[i]!]!));
      const b = titleOf(l);
      expect(t.bodyPr, `slide ${i + 1}`).toContain('wrap="none"');
      // LibreOffice wraps a title placeholder whatever it says: it shrinks the words instead of running on.
      expect(t.bodyPr, `slide ${i + 1}`).toContain("<a:normAutofit");
      expect(t.breaks, `slide ${i + 1}`).toBe(b.lines.length - 1);
      // Its own box (not the master's, as tall as its tallest title): its lines' height and 2px.
      const bottom = Math.max(b.box.y + b.box.h, ...b.lines.map((x) => x.y + x.h));
      expect(Math.abs(t.h - (bottom - b.box.y + 2)), `slide ${i + 1}`).toBeLessThan(0.5);
    });
  });

  it("breaks that disagree with the browser's lines (an older renderer's mark read as a line): wraps, and shrinks on overflow", async () => {
    const layouts = f.layouts.map((l, i) =>
      i !== at
        ? l
        : {
            ...l,
            items: l.items.map((it) =>
              it.k === "text" && it.role === "title"
                ? { ...it, runs: [...it.runs, { ...it.runs.at(-1)!, text: "3", br: true }] }
                : it
            ),
          }
    );
    const { parts, slides } = await exported({ ...f, layouts });
    const t = titleShape(strFromU8(parts[slides[at]!]!));
    expect(t.bodyPr).toContain('wrap="square"');
    expect(t.bodyPr).toContain("<a:normAutofit");
  });
});

describe("a figure's source number in the browser's layout", () => {
  it("never wraps a display figure: every tile value is one line, heat pump p2's 'EUR 41 billion' included", () => {
    const tiles = DECKS.flatMap((name) =>
      load(name).layouts.flatMap((l) =>
        l.items.flatMap((it) =>
          it.k === "text" && /\bss-tile-value\b/.test(it.cls ?? "") ? [it] : []
        )
      )
    );
    expect(tiles.length).toBeGreaterThan(0);
    // A tile value is 52px at line-height 1: one line, as before the marks.
    for (const t of tiles)
      expect({ runs: textOfRuns(t.runs), h: t.box.h }).toMatchObject({ h: 52 });
    const turnover = tiles.find((t) => textOfRuns(t.runs).startsWith("eur 41"));
    expect(
      turnover && { runs: turnover.runs.map((r) => r.text), lines: turnover.lines.length }
    ).toEqual({
      runs: ["EUR 41", " billion", "2,3"],
      lines: 1,
    });
  });
});

describe("without the renderer's layout", () => {
  it("lays the deck out from its HTML, as before, and still makes the file", async () => {
    const f = load("battery");
    const bytes = await deckPptx(f.deck, {
      layout: (async () => null) as unknown as DeckPptxOptions["layout"],
      render: (async () => null) as unknown as DeckPptxOptions["render"],
      measure: (async () => null) as unknown as DeckPptxOptions["measure"],
    });
    const parts = unzipSync(new Uint8Array(bytes));
    expect(Object.keys(parts).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))).toHaveLength(
      f.deck.slides.length
    );
  });
});

describe("a slide laid out from its HTML still has native charts (PRD 3.5.15)", () => {
  const none = {
    layout: (async () => null) as unknown as DeckPptxOptions["layout"],
    render: (async () => null) as unknown as DeckPptxOptions["render"],
    measure: (async () => null) as unknown as DeckPptxOptions["measure"],
  };
  const chartFrames = (parts: Record<string, Uint8Array>, slide: string) =>
    shapesOf(strFromU8(parts[slide]!)).charts.length;
  const slideParts = (parts: Record<string, Uint8Array>) =>
    Object.keys(parts)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(/(\d+)\.xml/.exec(a)![1]) - Number(/(\d+)\.xml/.exec(b)![1]));
  const chartsOn = (html: string) => (html.match(/data-chart=/g) ?? []).length;

  it.each(DECKS)(
    "%s: with no layout and no renderer, each chart the kit has values for is native",
    async (name) => {
      const f = load(name);
      const bytes = await deckPptx(f.deck, { ...none, kit: f.kit });
      const parts = unzipSync(new Uint8Array(bytes));
      const slides = slideParts(parts);
      let charts = 0;
      f.deck.slides.forEach((s, i) => {
        const n = chartsOn(s.html);
        expect(chartFrames(parts, slides[i]!), `slide ${i + 1}`).toBe(n);
        charts += n;
      });
      expect(charts).toBeGreaterThan(0);
      expect(Object.keys(parts).some((k) => /^ppt\/embeddings\/.*\.xlsx$/.test(k))).toBe(true);
    }
  );

  it("a slide with a picture keeps its chart native, not a picture of it", async () => {
    const f = load("battery");
    const at = f.deck.slides.findIndex((s) => chartsOn(s.html) > 0);
    expect(at).toBeGreaterThanOrEqual(0);
    const png =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    const slides = f.deck.slides.map((s, i) =>
      i === at
        ? {
            ...s,
            html: s.html.replace(
              /(<div[^>]*data-chart=)/,
              '<figure class="ss-picture" data-picture="p_0000aaaa" style="height:40px"></figure>$1'
            ),
          }
        : s
    );
    const deck = {
      ...f.deck,
      slides,
      pictures: {
        p_0000aaaa: {
          sha: "0",
          mime: "image/png",
          w: 1,
          h: 1,
          by: "hand",
          alt: "A photo",
          src: png,
        },
      },
    } as unknown as SimpleDeck;
    // The renderer would cut a picture of the chart; it is not asked to (or, asked, not used).
    const layout = (async () => f.layouts) as unknown as DeckPptxOptions["layout"];
    const bytes = await deckPptx(deck, { ...none, layout, kit: f.kit });
    const parts = unzipSync(new Uint8Array(bytes));
    const xml = strFromU8(parts[slideParts(parts)[at]!]!);
    expect(shapesOf(xml).charts.length).toBe(chartsOn(f.deck.slides[at]!.html));
  });
});
