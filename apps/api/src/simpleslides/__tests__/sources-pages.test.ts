/**
 * The Sources pages: a references list code draws (19 Nov: the founder read the old one as "a line of text"). Every
 * source is a numbered row of fixed height (title on one line, then publisher, year and domain when known), in two
 * columns when one cannot hold them, then compact rows (the title alone) in two or three, and always one page: a list it
 * cannot hold ends on how many more there are (live 23 Nov). The type is never drawn smaller.
 * No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { simpleDeckEditable, type SimpleDeck } from "@simplesurface/shared";
import { paletteOf } from "../../slide-maker/theme.js";
import { parseDocument } from "htmlparser2";
import {
  assemblePage,
  sourceName,
  sourcesPages,
  typeFindings,
  type SourceRef,
} from "../assemble.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { citationDate } from "../../document-agents/deck-material.js";

/** Deck B's 15 sources as its Sources slide listed them, entry 13 whole (its foot cut it). */
const DECK_B = [
  "Regulatory framework for the promotion of heat pumps in the European Union",
  "Decarbonizing heat in the European buildings sector: options, progress and challenges",
  "How to finance the European Union's building decarbonisation plan",
  "Heat pump sales drop 21% in 2024, leading to thousands of European job losses - European Heat Pump Association",
  "Pump it down: why heat pump sales dropped in 2023",
  "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
  "Technology: Heat pumps – Global Energy Review 2026 – Analysis - IEA",
  "Pump it up: Why heat pump sales rose in 2025 (a country-by-country breakdown)",
  "Current market development of heat pumps: opportunities for the real estate industry - PAUL Tech DE",
  "Meeting 2030 Targets: Heat Pump Installation Scenarios in Italy",
  "Planned heat pump investments in Europe up to 2025 (European Heat Pump Association)",
  "A UK foresight study of materials in decarbonisation technologies: the case of heat pumps",
  "Panasonic invests €320m into European Heat Pump Production and R&D with Grand Opening of Factory in the Czech Republic and a new research centre",
  "Aira Poland Factory Inauguration",
  "Qvantum raises EUR 108 million to scale production capacities and drive geographic expansion – Qvantum",
];

const refs = (names: readonly string[]): SourceRef[] =>
  names.map((n, i) => ({
    key: `u:${i}`,
    name: sourceName(n),
    full: sourceName(n, null, false, true),
  }));
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .trim();
/** Each entry's number and title, as the page's rows hold them. */
const rows = (html: string) =>
  [
    ...html.matchAll(
      /<li class="ss-ref"><span class="ss-ref-n">(\d+)<\/span><div class="ss-ref-main"><div class="ss-ref-title">([^<]*)<\/div>/g
    ),
  ].map((m) => ({ n: Number(m[1]), title: text(m[2]!) }));
const palette = paletteOf("classic");

describe("the Sources pages", () => {
  it("deck B's 15 sources: one page of numbered rows in two columns, every title whole in the HTML, drawn at full size", () => {
    // The foot cuts a long name; the references row holds the whole title (the row's one line ends it with "…").
    expect(sourceName(DECK_B[12]!)).toMatch(/…$/);
    const pages = sourcesPages([refs(DECK_B)], palette);
    expect(pages).toHaveLength(1);
    const listed = rows(pages[0]!.body);
    expect(listed.map((r) => r.n)).toEqual(DECK_B.map((_, i) => i + 1));
    expect(listed[12]!.title).toContain("Czech Republic and a new research centre");
    expect(pages[0]!.body).toContain("ss-grid-2");
    // Never shrunk, and the fit measured it: fixed rows that use the page.
    expect(pages[0]!.fit.scale).toBe(1);
    expect(pages[0]!.fit.over).toBeFalsy();
    expect(pages[0]!.fit.fill).toBeGreaterThan(0.6);
  });

  it("a short list is one column at full size", () => {
    const [p] = sourcesPages([refs(DECK_B.slice(0, 4))], palette);
    expect(p!.body).not.toContain("ss-grid-2");
    expect(p!.fit.scale).toBe(1);
  });

  it("a row is a fixed height whatever its title's length: the page's height is its rows'", () => {
    const short = sourcesPages([refs(["A", "B", "C"])], palette)[0]!;
    const long = sourcesPages([refs(DECK_B.slice(10, 13))], palette)[0]!;
    expect(short.fit.height).toBe(long.fit.height);
    expect(short.fit.height % 3).toBe(0);
  });

  it("an entry shows its publisher and year when known, and its short domain as a link (http and https only)", () => {
    const [p] = sourcesPages(
      [
        [
          {
            key: "u:1",
            name: "Pump it down (EHPA 2025)",
            year: "2025",
            publisher: "European Heat Pump Association",
            host: "ehpa.org",
            url: "https://www.ehpa.org/pump-it-down?a=1&b=2",
          },
          { key: "u:2", name: "A report with no address", host: "iea.org" },
          { key: "s:A1", name: "Board pack Q3.xlsx" },
        ],
      ],
      palette
    );
    expect(p!.body).toContain(
      '<div class="ss-ref-meta">European Heat Pump Association · 2025 · <a class="ss-ref-link" href="https://www.ehpa.org/pump-it-down?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">ehpa.org</a></div>'
    );
    expect(p!.body).toContain('<div class="ss-ref-meta">iea.org</div>');
    // Nothing known beyond its name: the title alone, no empty line of separators.
    expect(p!.body).toContain('<div class="ss-ref-title">Board pack Q3.xlsx</div></div></li>');
  });

  it("a list the roomy layouts cannot hold stays on one page, in compact rows, every entry once, never shrunk", () => {
    // Live 23 Nov: an 11-slide deck came back with 13 slides, its sources run on over two "Appendix" pages.
    const many = Array.from(
      { length: 30 },
      (_, i) => `${DECK_B[i % DECK_B.length]!} (part ${i + 1})`
    );
    const pages = sourcesPages([refs(many)], palette);
    expect(pages).toHaveLength(1);
    const [p] = pages;
    expect(p!.body).toContain('class="ss-refs-c"');
    expect(rows(p!.body).map((r) => r.title)).toEqual(many);
    expect(p!.more).toBeUndefined();
    expect(p!.fit.scale).toBe(1);
    expect(p!.fit.over).toBeFalsy();
  });

  // 60 s, not vitest's 10 s: it measures 200 rows in every layout (about 4.5 s alone), and took 19 s on a loaded CI runner.
  it(
    "a list even three columns cannot hold lists what fits and says how many more, on the one page",
    { timeout: 60_000 },
    () => {
      const many = Array.from(
        { length: 200 },
        (_, i) => `${DECK_B[i % DECK_B.length]!} (part ${i + 1})`
      );
      const pages = sourcesPages([refs(many)], palette);
      expect(pages).toHaveLength(1);
      const [p] = pages;
      const listed = rows(p!.body);
      expect(listed.length).toBeGreaterThan(30);
      expect(listed.map((r) => r.title)).toEqual(many.slice(0, listed.length));
      expect(listed.map((r) => r.n)).toEqual(listed.map((_, i) => i + 1));
      expect(p!.more).toBe(many.length - listed.length);
      expect(p!.body).toContain(`+${many.length - listed.length} more sources not listed here`);
      expect(p!.sourceKeys).toHaveLength(listed.length);
      expect(p!.fit.scale).toBe(1);
      expect(p!.fit.over).toBeFalsy();
    }
  );

  it("a foot's name for a source is its entry's title, or the start of it when the foot cut it", () => {
    const list = refs(DECK_B);
    const titles = sourcesPages([list], palette).flatMap((p) => rows(p.body).map((r) => r.title));
    for (const [i, s] of list.entries()) {
      const foot = s.name.replace(/…$/, "");
      expect(titles[i]!.startsWith(foot), s.name).toBe(true);
    }
  });

  it("the references page uses only the kit's faces and sizes", () => {
    for (const p of sourcesPages([refs(DECK_B)], palette))
      expect(typeFindings(parseDocument(p.body), palette)).toEqual([]);
  });

  it("a deck ending on several Sources pages stays editable; one with a page after them does not", () => {
    const s = (id: string, extra: object = {}) => ({
      id,
      html: "",
      refs: [],
      charts: [],
      ...extra,
    });
    const deck = (slides: object[]): SimpleDeck =>
      ({
        kind: "simpleslides",
        v: 2,
        theme: "classic",
        title: "t",
        css: "",
        slides,
        kit: { sha: "x" },
      }) as SimpleDeck;
    const cover = s("c", { cover: { sentence: null, date: "18 Nov 2026" } });
    const page = s("p", {
      env: { title: "t", label: "", html: "" },
      row: { settled: "t", sources: [] },
    });
    const end = (id: string) => s(id, { end: "sources" });
    expect(simpleDeckEditable(deck([cover, page, end("e"), end("e_2")]))).toBe(true);
    expect(simpleDeckEditable(deck([cover, end("e"), page, end("e_2")]))).toBe(false);
  });
});

describe("a source's date on its Sources row (27 Nov: every row was a title and a domain, no date)", () => {
  const dated = (date?: string) =>
    readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
      citations: [
        {
          n: 1,
          title: "Heat pump sales drop 21% in 2024",
          url: "https://www.ehpa.org/news/sales-2024",
          ...(date ? { date } : {}),
        },
      ],
    });
  const pageOf = (f: Facts) => {
    const p = assemblePage(
      { title: "Sales", label: "2024", html: `<p>{${[...f.figures.keys()][0]}}</p>` },
      { facts: f, palette, rowTitle: "Sales", sources: ["P1"] }
    );
    return sourcesPages([p.sourceList], palette)[0]!.body;
  };
  const metaOf = (body: string) => /<div class="ss-ref-meta">(.*?)<\/div>/.exec(body)?.[1] ?? "";

  it("a dated citation shows publisher · 12 Mar 2025 · its domain as the link", () => {
    expect(metaOf(pageOf(dated("2025-03-12")))).toMatch(
      /^EHPA · 12 Mar 2025 · <a class="ss-ref-link" href="https:\/\/www\.ehpa\.org\/news\/sales-2024"/
    );
  });

  it("a date whose year alone is sure shows the year", () => {
    expect(metaOf(pageOf(dated("2025")))).toMatch(/^EHPA · 2025 · <a /);
  });

  it("an undated citation shows no date, and its row is drawn as before", () => {
    expect(metaOf(pageOf(dated()))).toMatch(/^EHPA · <a class="ss-ref-link"[^>]*>ehpa\.org<\/a>$/);
    // A date that is not a year or a day (a kit edited by hand) is never shown.
    expect(pageOf(dated("12/03/2025"))).toBe(pageOf(dated()));
  });

  it("a compact row adds the year to its title, once", () => {
    const many: SourceRef[] = Array.from({ length: 30 }, (_, i) => ({
      key: `u:${i}`,
      name: i === 1 ? "Pump it down 2024" : `${DECK_B[i % DECK_B.length]!} (part ${i + 1})`,
      ...(i === 0 ? { date: "2025-03-12" } : i === 1 ? { date: "2024-06-01" } : {}),
    }));
    const [p] = sourcesPages([many], palette);
    expect(p!.body).toContain('class="ss-refs-c"');
    const titles = rows(p!.body).map((r) => r.title);
    expect(titles[0]).toBe(`${DECK_B[0]!} (part 1) (2025)`);
    // A title already ending on its year is not given it twice; an undated one is given none.
    expect(titles[1]).toBe("Pump it down 2024");
    expect(titles[2]).toBe(`${DECK_B[2]!} (part 3)`);
  });

  it("a date on or after the day the page was fetched is the crawl's: left out; so is one with no fetch day", () => {
    const fetchedAt = new Date("2026-11-27T09:30:00Z");
    const at = (iso: string) => citationDate({ publishedAt: new Date(iso), fetchedAt });
    expect(at("2025-03-12T00:00:00Z")).toBe("2025-03-12");
    expect(at("2026-11-27T01:00:00Z")).toBeNull();
    expect(at("2026-11-28T00:00:00Z")).toBeNull();
    expect(at("2026-11-26T23:59:00Z")).toBe("2026-11-26");
    expect(at("1900-06-01T00:00:00Z")).toBeNull();
    // Midnight on 1 January is how a page giving only its year comes back: the year alone.
    expect(at("2024-01-01T00:00:00Z")).toBe("2024");
    expect(
      citationDate({ publishedAt: new Date("2025-03-12T00:00:00Z"), fetchedAt: null })
    ).toBeNull();
    expect(citationDate({ publishedAt: null, fetchedAt })).toBeNull();
  });
});
