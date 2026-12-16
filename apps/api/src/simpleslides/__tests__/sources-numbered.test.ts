/**
 * W1-D: one number per source, deck-wide. A deck numbers each source once, in order of first citation (the cover, then
 * the pages in order), and every mark reads that number: the foot ("1. Name, 2025."), the superscript inside a figure's
 * span, the Sources page's rows and the .pptx notes. The numbers are stored with the deck (`deck.sources`), so a change to
 * one slide never renumbers another; a deck made before is numbered at its next redraw. Every redraw checks the marks
 * (sourceMarkFaults): each superscript is a foot entry on its slide, and each foot entry is cited there.
 */
import { describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { SimpleDeck } from "@simplesurface/shared";
import { readSimpleDeck } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { footFor, sourceMarkFaults, sourcesOf, type SourceRef } from "../assemble.js";
import { FOOT_LINES } from "../frame.js";
import { applyHide, applySlideOp, numberSources, rebuildDeck, warnSourceFaults } from "../deck.js";
import { typedTitleText } from "../figure-source-check.js";
import { slideText } from "../../moe-next/readers/simpleslides.js";
import { deckPptx } from "../export-pptx.js";
import { applyWords } from "../hand.js";
import { batteryWritten, envOf, KIT } from "./fixtures/deck-v2.js";
import { runsOf } from "./fixtures/runs.js";
import { PAGES } from "./fixtures/battery-2026-11-15.js";

/** The battery deck with its Sources slide, drawn and stored as the maker stores it. */
const made = (): SimpleDeck => {
  const w = batteryWritten();
  const d: SimpleDeck = {
    ...w,
    slides: [...w.slides, { id: "s_sources0", html: "", refs: [], charts: [], end: "sources" }],
  };
  return rebuildDeck(d, KIT).deck;
};

/** A slide's marks as drawn: the numbers its superscripts print and the numbers its foot prints, each once, in order. */
function marksOf(html: string): { sups: number[]; foot: number[] } {
  const sups = [...html.matchAll(/<sup class="ss-cite">([^<]*)<\/sup>/g)].flatMap((m) =>
    m[1]!.split(",").map(Number)
  );
  const line = /<div class="ss-source">([^<]*)<\/div>/.exec(html)?.[1] ?? "";
  const foot = [...line.matchAll(/(?:: |\. |… )(\d+)\. /g)].map((m) => Number(m[1]));
  const once = (xs: number[]) => [...new Set(xs)].sort((a, z) => a - z);
  return { sups: once(sups), foot: once(foot) };
}

/** Each page's marks, by slide id. */
const marks = (d: SimpleDeck) => new Map(d.slides.map((s) => [s.id, marksOf(s.html)]));

describe("one number per source, deck-wide", () => {
  const deck = made();
  const re = rebuildDeck(deck, KIT);

  it("numbers the sources once each, in order of first citation, and stores them with the deck", () => {
    const facts = readFacts(KIT.input, KIT.look);
    const order: string[] = [];
    for (const s of deck.slides.filter((x) => !x.end)) {
      const a = re.pages.get(s.id);
      const list: readonly SourceRef[] = a ? a.sourceList : sourcesOf(s.refs, facts);
      for (const r of list) if (!order.includes(r.key)) order.push(r.key);
    }
    expect(deck.sources).toEqual(order);
    expect([...re.numbers.entries()]).toEqual(order.map((k, i) => [k, i + 1]));
    // A stored deck reads its numbers back.
    expect(readSimpleDeck(JSON.parse(JSON.stringify(deck)))!.sources).toEqual(order);
  });

  it("every superscript is a foot entry on its slide, and every foot entry is cited; the check agrees", () => {
    expect(re.sourceFaults).toEqual([]);
    for (const s of deck.slides.slice(1).filter((x) => !x.end)) {
      const m = marksOf(s.html);
      expect(m.foot.length).toBeGreaterThan(0);
      for (const k of m.sups) expect(m.foot).toContain(k);
      expect(re.pages.get(s.id)!.footNumbers).toEqual(m.foot);
    }
  });

  it("a figure's superscript is inside its span, and the same source carries the same number on every slide", () => {
    const facts = readFacts(KIT.input, KIT.look);
    for (const s of deck.slides) {
      for (const f of s.html.matchAll(
        /<span class="fig" data-fig="([^"]+)"[^>]*>(?:(?!<\/span>).)*?<sup class="ss-cite">([^<]*)<\/sup><\/span>/g
      )) {
        const want = sourcesOf([f[1]!], facts)
          .map((x) => re.numbers.get(x.key)!)
          .sort((a, z) => a - z);
        expect(f[2]).toBe(want.join(","));
      }
    }
    // Every figure on a page carries a superscript.
    const page = deck.slides[1]!.html;
    expect(page.match(/class="fig"/g)!.length).toBe(page.match(/class="ss-cite"/g)!.length);
  });

  it("the foot reads '1. Name, date.' by number; the Sources page lists the same numbers", () => {
    const line = /<div class="ss-source">([^<]*)<\/div>/.exec(deck.slides[1]!.html)![1]!;
    expect(line).toMatch(/^Sources?: \d+\. .+[.…]$/);
    const end = deck.slides.at(-1)!;
    const rows = [...end.html.matchAll(/<span class="ss-ref-n">(\d+)<\/span>/g)].map((m) =>
      Number(m[1])
    );
    expect(rows).toEqual(deck.sources!.map((_, i) => i + 1));
  });

  it("a redraw of the stored deck is the deck itself", () => {
    expect(re.deck).toEqual(deck);
  });
});

describe("a change to one slide never renumbers another", () => {
  it("words typed by hand on one slide: every slide keeps its numbers", () => {
    const deck = made();
    const slide = deck.slides.find((s) => s.id === "s_00000011")!;
    // The title's words as the editor reads them off the drawn page (the superscripts are not words), one word added.
    const [title] = runsOf(slide.html);
    const now = [...title!.was];
    now[now.length - 1] = `${now.at(-1)!.replace(/\.?\s*$/, "")} today.`;
    const typed = applyWords(deck, slide.id, [{ ...title!, now }]);
    if (!("deck" in typed)) throw new Error(`refused: ${typed.refused}`);
    const after = rebuildDeck(typed.deck, KIT).deck;
    expect(after.slides.find((s) => s.id === slide.id)!.html).toContain("today.");
    const before = marks(deck);
    for (const [id, m] of marks(after)) expect(m).toEqual(before.get(id));
    expect(after.sources).toEqual(deck.sources);
  });

  it("one slide written to cite a new source first: it takes the next number, and no other slide moves", () => {
    const deck = made();
    // Slide 2 rewritten (as a hand change would leave it) to show the last page's figures: its sources are new to it.
    const last = Object.keys(PAGES).at(-1) as keyof typeof PAGES;
    const changed: SimpleDeck = {
      ...deck,
      slides: deck.slides.map((s) =>
        s.id === "s_00000010"
          ? {
              ...s,
              env: envOf(PAGES[last]),
              row: { ...s.row!, sources: [...PAGES[last].sources] },
            }
          : s
      ),
    };
    const re = rebuildDeck(changed, KIT);
    expect(re.sourceFaults).toEqual([]);
    // The stored numbers stand; the deck's count runs on from them.
    expect(re.deck.sources!.slice(0, deck.sources!.length)).toEqual(deck.sources);
    const before = marks(deck);
    for (const [id, m] of marks(re.deck))
      if (id !== "s_00000010" && id !== "s_sources0" && id !== "s_cover000")
        expect(m).toEqual(before.get(id));
  });

  it("a slide removed: the others keep their numbers; a number nothing cites any more is not listed", () => {
    const deck = made();
    const del = applySlideOp(deck, { op: "delete", slide: "s_00000011" });
    if (!("deck" in del)) throw new Error("refused");
    const re = rebuildDeck(del.deck, KIT);
    expect(re.sourceFaults).toEqual([]);
    const before = marks(deck);
    for (const [id, m] of marks(re.deck))
      if (id !== "s_sources0" && id !== "s_cover000") expect(m).toEqual(before.get(id));
    const listed = [
      ...re.deck.slides.at(-1)!.html.matchAll(/<span class="ss-ref-n">(\d+)<\/span>/g),
    ];
    for (const n of listed.map((m) => Number(m[1])))
      expect(re.numbers.get(re.deck.sources![n - 1]!)).toBe(n);
  });

  it("a deck made before numbering still draws, and is numbered at its next redraw", () => {
    const { sources: _none, ...old } = made();
    const re = rebuildDeck(old as SimpleDeck, KIT);
    expect(re.deck.sources).toEqual(made().sources);
    expect(re.sourceFaults).toEqual([]);
  });
});

describe("numberSources", () => {
  const s = (key: string): SourceRef => ({ key, name: key });

  it("keeps stored numbers, gives a new source the next one, lets the last unused go, keeps a gap in the middle", () => {
    const numbers = new Map([
      ["a", 1],
      ["b", 2],
      ["c", 3],
      ["d", 4],
    ]);
    const fresh = numberSources(numbers, [[s("c"), s("e")], [s("a")]]);
    // "d" (last, unused) goes; "b" (in the middle, unused) keeps its number, unlisted; "e" takes 4.
    expect([...numbers.entries()]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
      ["e", 4],
    ]);
    expect([...fresh]).toEqual(["e"]);
  });
});

describe("the foot never drops a numbered source", () => {
  const long = (i: number): SourceRef => ({
    key: `u:${i}`,
    name: `A long report title number ${i} on grid-scale battery storage deployment and its markets`,
    date: "2025-03-12",
  });
  const many = Array.from({ length: 9 }, (_, i) => long(i + 1));
  const numbers = new Map(many.map((s, i) => [s.key, i + 1]));

  it("prints every number when the names don't fit: it cuts the names, never a number", () => {
    const foot = footFor(many, true, numbers);
    expect(foot.numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (let n = 1; n <= 9; n++) expect(foot.line).toContain(`${n}. `);
    expect(foot.line).toContain("…");
    expect(foot.line).not.toMatch(/more/);
    expect(foot.lines).toBeLessThanOrEqual(FOOT_LINES);
  });

  it("a short foot names each source whole, with its year when dated, in number order", () => {
    const two: SourceRef[] = [
      { key: "u:2", name: "Heat pump sales drop", date: "2025-03-12" },
      { key: "t:x", name: "EHPA market report" },
    ];
    const foot = footFor(
      two,
      false,
      new Map([
        ["u:2", 7],
        ["t:x", 3],
      ])
    );
    expect(foot.line).toBe("Sources: 3. EHPA market report. 7. Heat pump sales drop, 2025.");
    expect(foot.numbers).toEqual([3, 7]);
  });

  it("a page not yet numbered names its sources as before", () => {
    expect(footFor([long(1)], false, undefined).numbers).toBeUndefined();
  });
});

describe("the check (sourceMarkFaults)", () => {
  const deck = made();
  const re = rebuildDeck(deck, KIT);
  const facts = readFacts(KIT.input, KIT.look);
  const s = deck.slides[1]!;
  const a = re.pages.get(s.id)!;

  it("a drawn page passes", () => {
    expect(sourceMarkFaults(s.html, a, facts, re.numbers)).toEqual([]);
  });

  it("a superscript with no foot entry, and a figure carrying the wrong number, are faults", () => {
    const n = a.footNumbers![0]!;
    const wrong = s.html.replace(
      `<sup class="ss-cite">${n}</sup>`,
      `<sup class="ss-cite">99</sup>`
    );
    const faults = sourceMarkFaults(wrong, a, facts, re.numbers);
    expect(faults.some((f) => f.includes("superscript 99 has no foot entry"))).toBe(true);
    expect(faults.some((f) => /figure .* carries \[99\]/.test(f))).toBe(true);
  });

  it("a hero figure on a page is checked; only the cover's own hero is skipped", () => {
    const n = a.footNumbers![0]!;
    const fig = new RegExp(
      `<span class="fig"[^>]*>[^<]*(?:<span class="fig-u">[^<]*</span>)?<sup class="ss-cite">${n}</sup></span>`
    ).exec(s.html)![0];
    const wrong = fig.replace(`<sup class="ss-cite">${n}</sup>`, `<sup class="ss-cite">99</sup>`);
    const hero = (cls: string) =>
      s.html.replace(fig, `<div class="${cls}"><div class="ss-hero-value">${wrong}</div></div>`);
    const faults = sourceMarkFaults(hero("ss-hero"), a, facts, re.numbers);
    expect(faults.some((f) => /figure .* carries \[99\]/.test(f))).toBe(true);
    // Inside the cover's side column the hero repeats the cover's sentence: not checked twice.
    const side = sourceMarkFaults(
      s.html.replace(
        fig,
        `<div class="ss-cover-side"><div class="ss-hero"><div class="ss-hero-value">${wrong}</div></div></div>`
      ),
      a,
      facts,
      re.numbers
    );
    expect(side.some((f) => f.includes("[99]") || f.includes("superscript 99"))).toBe(false);
  });

  it("a foot entry nothing on the slide cites is a fault", () => {
    const faults = sourceMarkFaults(
      s.html,
      { ...a, footNumbers: [...a.footNumbers!, 98] },
      facts,
      re.numbers
    );
    expect(faults).toContain("foot entry 98 is cited nowhere on the slide");
  });

  it("a redraw about to be saved logs its faults as a warning, and says nothing when the marks agree", () => {
    const warn = vi.fn();
    expect(warnSourceFaults(re, warn)).toBe(re);
    expect(warn).not.toHaveBeenCalled();
    const faults = [{ slide: s.id, faults: ["figure X carries [], its sources are [1]"] }];
    warnSourceFaults({ ...re, sourceFaults: faults }, warn);
    expect(warn).toHaveBeenCalledWith({ sourceFaults: faults }, "simpleslides.source_marks");
  });
});

describe("a title carries no source marks (5 Dec walk: 'reached 16.6⁹˒¹⁰')", () => {
  const p = PAGES.p9;
  const title = "US connection queues hold {2,600}, while connection times rose {70%} in a decade.";
  const extra = [
    { id: "s_t0000001", env: envOf({ ...p, env: { ...p.env, title } }), sources: [...p.sources] },
  ];
  const w = batteryWritten({ pages: 1, extra });
  const d: SimpleDeck = { ...w, slides: [...w.slides] };
  const re = rebuildDeck(d, KIT);
  const facts = readFacts(KIT.input, KIT.look);
  const s = re.deck.slides.find((x) => x.id === "s_t0000001")!;
  const a = re.pages.get(s.id)!;
  const head = /<h1[^>]*ss-title[^>]*>[\s\S]*?<\/h1>/.exec(s.html)![0];

  it("its figures are written without a mark; the body's figures carry theirs; the foot names the source", () => {
    expect(head).toContain("2,600");
    expect(head).toContain("70%");
    expect(head).not.toContain("ss-cite");
    const body = s.html.replace(head, "");
    expect(body).toMatch(/70%<sup class="ss-cite">\d+<\/sup>/);
    const { sups, foot } = marksOf(s.html);
    expect(sups.every((n) => foot.includes(n))).toBe(true);
    expect(foot).toEqual(a.footNumbers);
    expect(re.sourceFaults).toEqual([]);
  });

  it("the marks left off the title are logged at info (no fault), one line a redraw", () => {
    expect(a.titleMarks?.length).toBe(2);
    const warn = vi.fn();
    warnSourceFaults(re, warn);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { titleMarks: [{ slide: s.id, figures: a.titleMarks }] },
      "simpleslides.title_marks",
      "info"
    );
    // A deck whose titles show no figure logs nothing.
    const quiet = vi.fn();
    warnSourceFaults(rebuildDeck(made(), KIT), quiet);
    expect(quiet).not.toHaveBeenCalled();
  });

  it("a title figure carrying a mark is a fault", () => {
    const n = a.footNumbers![0]!;
    const marked = s.html.replace(
      head,
      head.replace("2,600</span>", `2,600<sup class="ss-cite">${n}</sup></span>`)
    );
    const faults = sourceMarkFaults(marked, a, facts, re.numbers);
    expect(faults.some((f) => /^title figure .* carries \[\d+\]/.test(f))).toBe(true);
  });
});

describe("the .pptx carries the same numbers", () => {
  it("each slide's notes list its sources by their deck numbers, as its foot does", async () => {
    const deck = made();
    const files = unzipSync(new Uint8Array(await deckPptx(deck, { kit: KIT })));
    const notes = deck.slides.map((_, i) => {
      const f = files[`ppt/notesSlides/notesSlide${i + 1}.xml`];
      return f ? strFromU8(f).replace(/<[^>]+>/g, "\n") : "";
    });
    deck.slides.forEach((s, i) => {
      if (i === 0 || s.end) return;
      const listed = [...notes[i]!.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
      expect(listed).toEqual(marksOf(s.html).foot);
    });
  });

  it("a superscript in a page's words is a PowerPoint superscript", async () => {
    const deck = made();
    const files = unzipSync(new Uint8Array(await deckPptx(deck, { kit: KIT })));
    const slide = strFromU8(files["ppt/slides/slide2.xml"]!);
    expect(slide).toMatch(/<a:rPr[^>]*baseline="30000"[^>]*>(?:(?!<\/a:r>).)*<a:t>\d+<\/a:t>/s);
  });
});

describe("readers of a drawn slide read past the source numbers (self-review of W1-D)", () => {
  const deck = made();

  it("the figure check's typed title holds no figure code printed, its number included", () => {
    const title =
      'Sales rose <span class="fig" data-fig="A1:n1" data-src="A1">21%<sup class="ss-cite">3</sup></span> to ' +
      '<span class="fig" data-fig="A1:n2" data-src="A1">4.5<span class="fig-u"> billion</span><sup class="ss-cite">3</sup></span> in 2024';
    expect(typedTitleText(title)).toBe("Sales rose to in 2024");
  });

  it("Moe's reader of a slide reads its figures without their numbers", () => {
    const s = deck.slides[1]!;
    expect(s.html).toContain('790<sup class="ss-cite">');
    const read = slideText(s.html, 2);
    expect(read.lines.join(" ")).toContain("790 GW");
    expect(read.lines.join(" ")).not.toMatch(/790\d/);
  });
});

describe("a hidden page never changes a shown page", () => {
  it("the shown pages draw the same with a hidden page in the deck as without it", () => {
    const base = made();
    const { sources: _s, ...fresh } = base;
    // A copy of page 3, hidden: it declares what page 3 declares and cites its sources.
    const copy = applySlideOp(fresh as SimpleDeck, { op: "duplicate", slide: "s_00000011" });
    if (!("deck" in copy)) throw new Error("refused");
    const hide = applyHide(copy.deck, copy.slide, true);
    if (!("deck" in hide)) throw new Error("refused");
    const withHidden = rebuildDeck(hide.deck, KIT).deck;
    const shown = (d: SimpleDeck) => d.slides.filter((s) => !s.hidden).map((s) => s.html);
    expect(shown(withHidden)).toEqual(shown(base));
  });
});
