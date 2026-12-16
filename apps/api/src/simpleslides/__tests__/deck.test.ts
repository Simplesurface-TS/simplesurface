/**
 * Deck v2 (editing, phase 0): a deck kept as written and drawn by code. Proved on the first real deck's pages (15 Nov,
 * battery storage; fixtures/battery-2026-11-15.ts), with no model call:
 *   - a stored deck, read back from its bytes with its kit and a fresh set of facts, draws every page exactly as stored,
 *     and drawing it again changes nothing;
 *   - a page's HTML does not depend on where it sits (a figure two pages declare, a figure one page shows and another
 *     declares): moving a slide changes its page number and nothing else on any page;
 *   - move, delete and duplicate are code only, by stable id; the page numbers, the total and the cover's count follow;
 *   - a v1 deck reads as before and is not editable; a changed kit is no kit.
 */
import { describe, expect, it } from "vitest";
import {
  readSimpleDeck,
  simpleDeckEditable,
  type SimpleDeck,
  type SimpleEnvelope,
} from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import {
  applySlideOp,
  deckSize,
  kitBytes,
  kitPath,
  placeOfOp,
  readKit,
  rebuildDeck,
  titleOnlyEnv,
  withPartKeys,
} from "../deck.js";
import { applyWords } from "../hand.js";
import { wordsOf } from "../edit.js";
import { PAGES } from "./fixtures/battery-2026-11-15.js";
import { batteryWritten, envOf, KIT } from "./fixtures/deck-v2.js";

/** The battery deck as the maker keeps it, with any extra pages. */
const written = (extra: { id: string; env: SimpleEnvelope; sources: string[] }[] = []) =>
  batteryWritten({ extra });

/** What a stored deck is: its bytes, read back as any reader reads them. */
const stored = (d: SimpleDeck) => readSimpleDeck(JSON.parse(JSON.stringify(d)))!;

/** A page without its page number and the deck's total. */
const unnumbered = (html: string) =>
  html
    .replace(/<span class="ss-n">\d+<\/span>/, "")
    .replace(/<div class="ss-page">[^<]*<\/div>/, "");

describe("deck v2: a stored deck draws again exactly as stored", () => {
  it("every page, from the bytes and the kit with fresh facts, is the page stored; drawing again changes nothing", () => {
    const first = rebuildDeck(written(), KIT).deck;
    expect(first.v).toBe(2);
    expect(simpleDeckEditable(first)).toBe(true);
    const kit = kitBytes(KIT);
    const back = readKit(Buffer.from(kit.bytes), first.kit!.sha)!;
    expect(back).toEqual(KIT);
    const again = rebuildDeck(stored(first), back).deck;
    expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    expect(JSON.stringify(rebuildDeck(stored(again), back).deck)).toBe(JSON.stringify(first));
    // Every page has its figures written by code (never a typed one), its number, and the deck's total.
    for (const [k, s] of first.slides.slice(1).entries()) {
      expect(s.html).toContain(`<span class="ss-n">${String(k + 2).padStart(2, "0")}</span>`);
      expect(s.html).toContain(`/ ${String(first.slides.length).padStart(2, "0")}</div>`);
    }
    expect(first.slides[0]!.html).toContain(`${first.slides.length}`);
  });

  it("a page's HTML does not depend on where it sits: a figure two pages declare, one page shows and another declares", () => {
    // p2's own reply again under another id, declaring its figures a second time, and a page showing p2's first figure
    // without declaring it (the deck's set gives it its fact).
    const p2 = envOf(PAGES.p2);
    const fig = /\{([A-Z]\d+:n\d+)\}/.exec(p2.html)![1]!;
    const sentence = readFacts(KIT.input, KIT.look).figures.get(fig)!.sentence;
    const plain: SimpleEnvelope = {
      label: "Capacity",
      title: "Capacity grows several-fold by 2030.",
      html: `<p>Installed capacity reached {${fig}} at the end of 2024.</p>`,
      facts: [{ ref: fig, label: "Installed grid-scale battery storage", quote: sentence }],
    };
    const extra = [
      { id: "s_00000001", env: { ...p2, facts: [...(p2.facts ?? [])] }, sources: ["S2"] },
      { id: "s_99999999", env: plain, sources: ["S2"] },
    ];
    const deck = rebuildDeck(written(extra), KIT).deck;
    // Every order of the pages draws each page the same, but for its number.
    const reversed: SimpleDeck = {
      ...deck,
      slides: [deck.slides[0]!, ...deck.slides.slice(1).reverse()],
    };
    const drawn = rebuildDeck(stored(reversed), KIT).deck;
    for (const s of deck.slides.slice(1)) {
      const other = drawn.slides.find((x) => x.id === s.id)!;
      expect(unnumbered(other.html), s.id).toBe(unnumbered(s.html));
    }
    expect(drawn.slides[0]!.html).toBe(deck.slides[0]!.html);
  });
});

describe("deck v2: move, delete and duplicate are code only, by stable id", () => {
  const base = () => rebuildDeck(written(), KIT).deck;

  it("move: the slide goes to its place; only page numbers change, on every page", () => {
    const deck = base();
    const id = deck.slides[2]!.id;
    const op = applySlideOp(stored(deck), { op: "move", slide: id, to: 5 });
    expect("deck" in op).toBe(true);
    const moved = rebuildDeck((op as { deck: SimpleDeck }).deck, KIT).deck;
    expect(moved.slides[4]!.id).toBe(id);
    expect(moved.slides.map((s) => s.id).sort()).toEqual(deck.slides.map((s) => s.id).sort());
    for (const s of deck.slides.slice(1)) {
      const now = moved.slides.find((x) => x.id === s.id)!;
      expect(unnumbered(now.html)).toBe(unnumbered(s.html));
    }
    expect(moved.slides[4]!.html).toContain('<span class="ss-n">05</span>');
    expect(moved.slides[0]!.html).toBe(deck.slides[0]!.html);
  });

  it("delete: the slide and its plan row go; the total and the cover's count follow", () => {
    const deck = base();
    const id = deck.slides[3]!.id;
    const op = applySlideOp(stored(deck), { op: "delete", slide: id });
    const after = rebuildDeck((op as { deck: SimpleDeck }).deck, KIT).deck;
    expect(after.slides.map((s) => s.id)).not.toContain(id);
    const n = after.slides.length;
    expect(n).toBe(deck.slides.length - 1);
    for (const s of after.slides.slice(1))
      expect(s.html).toContain(`/ ${String(n).padStart(2, "0")}</div>`);
    expect(after.slides[0]!.html).not.toBe(deck.slides[0]!.html);
  });

  it("duplicate: a copy with a new id right after it, drawn the same but for its number", () => {
    const deck = base();
    const id = deck.slides[2]!.id;
    const op = applySlideOp(stored(deck), { op: "duplicate", slide: id });
    if (!("deck" in op)) throw new Error("refused");
    const after = rebuildDeck(op.deck, KIT).deck;
    expect(op.slide).not.toBe(id);
    expect(op.slide).toMatch(/^s_[0-9a-f]{8}$/);
    expect(after.slides[3]!.id).toBe(op.slide);
    expect(unnumbered(after.slides[3]!.html)).toBe(unnumbered(after.slides[2]!.html));
    expect(after.slides[3]!.env).toEqual(after.slides[2]!.env);
  });

  it("refuses the cover, the last page, a slide it does not have and a place outside the deck", () => {
    const deck = base();
    expect(applySlideOp(deck, { op: "delete", slide: deck.slides[0]!.id })).toEqual({
      refused: "cover",
    });
    expect(applySlideOp(deck, { op: "move", slide: "s_nothere", to: 2 })).toEqual({
      refused: "not_found",
    });
    expect(applySlideOp(deck, { op: "move", slide: deck.slides[1]!.id, to: 1 })).toEqual({
      refused: "bad_place",
    });
    const two: SimpleDeck = { ...deck, slides: deck.slides.slice(0, 2) };
    expect(applySlideOp(two, { op: "delete", slide: two.slides[1]!.id })).toEqual({
      refused: "last_slide",
    });
  });
});

describe("deck v2: add and duplicate stop at the slide ceiling", () => {
  const base = () => rebuildDeck(written(), KIT).deck;
  const blank = (id: string) =>
    ({ op: "add", slide: id, title: "New slide", body: "Type here." }) as const;

  it("add and duplicate are refused when cover + pages + 1 would pass max, and allowed one below", () => {
    const deck = base();
    const n = deck.slides.length;
    const id = deck.slides[1]!.id;
    expect(applySlideOp(deck, blank(id), { max: n })).toEqual({ refused: "too_many" });
    expect(applySlideOp(deck, { op: "duplicate", slide: id }, { max: n })).toEqual({
      refused: "too_many",
    });
    expect("deck" in applySlideOp(deck, blank(id), { max: n + 1 })).toBe(true);
    expect("deck" in applySlideOp(deck, { op: "duplicate", slide: id }, { max: n + 1 })).toBe(true);
  });

  it("move and delete are not held by the ceiling, and Sources pages are not counted", () => {
    const deck = base();
    const n = deck.slides.length;
    const id = deck.slides[2]!.id;
    expect("deck" in applySlideOp(deck, { op: "delete", slide: id }, { max: 1 })).toBe(true);
    const withSources: SimpleDeck = {
      ...deck,
      slides: [
        ...deck.slides,
        { id: "s_sources0", html: "", refs: [], charts: [], end: "sources" },
      ],
    };
    expect("deck" in applySlideOp(withSources, blank(id), { max: n + 1 })).toBe(true);
  });
});

describe("deck v2: the Sources slide code draws last (G1)", () => {
  /** The battery deck ending on a Sources slide, as the maker now keeps it. */
  const withSources = (): SimpleDeck => {
    const w = written();
    return {
      ...w,
      slides: [...w.slides, { id: "s_sources0", html: "", refs: [], charts: [], end: "sources" }],
    };
  };

  it("is drawn last, lists every source the pages stand for, counts in the total, and reads back from its bytes", () => {
    const first = rebuildDeck(withSources(), KIT);
    const d = stored(first.deck);
    expect(simpleDeckEditable(d)).toBe(true);
    const last = d.slides.at(-1)!;
    expect(last.end).toBe("sources");
    expect(last.html).toContain('class="ss-title">Sources</h1>');
    // Every page is numbered, the Sources page too, in the same two places (its label row and its foot), and the total
    // counts every page shown: the count runs on ("05 / 05").
    const total = String(d.slides.length).padStart(2, "0");
    for (const [k, s] of d.slides.slice(1).entries()) {
      const n = String(k + 2).padStart(2, "0");
      expect(s.html).toContain(`<span class="ss-n">${n}</span>`);
      expect(s.html).toContain(`<div class="ss-page">${n} / ${total}</div>`);
    }
    const keys = new Set([...first.pages.values()].flatMap((a) => a.sourceKeys));
    expect((last.html.match(/<li class="ss-ref">/g) ?? []).length).toBeGreaterThanOrEqual(
      keys.size
    );
    // Drawn again from the stored deck, it is the same slide.
    expect(rebuildDeck(d, KIT).deck.slides.at(-1)!.html).toBe(last.html);
    // A deck made before G1 has none, and gets none when drawn again.
    expect(rebuildDeck(written(), KIT).deck.slides.some((x) => x.end)).toBe(false);
  });

  it("the cover says its slides and the Sources pages apart; the page marks' total counts every page shown", () => {
    const d = rebuildDeck(withSources(), KIT).deck;
    expect(d.slides.filter((s) => s.end).length).toBe(1);
    // 23 Nov walk: the card agreed 10 slides and the cover said 12; the extra were Sources pages, now said so.
    expect(d.slides[0]!.html).toContain(
      `${d.slides.length - 1} slides + 1 source page, every figure traced to its source`
    );
    expect(d.slides.at(-1)!.html).toContain(`/ ${String(d.slides.length).padStart(2, "0")}</div>`);
    const plain = rebuildDeck(written(), KIT).deck;
    expect(plain.slides[0]!.html).toContain(`${plain.slides.length} slides, every figure`);
  });

  it("is never moved, removed, copied or typed on; a page moves no further than the place before it", () => {
    const d = rebuildDeck(withSources(), KIT).deck;
    const n = d.slides.length;
    for (const op of ["delete", "duplicate"] as const)
      expect(applySlideOp(d, { op, slide: "s_sources0" })).toEqual({ refused: "sources_slide" });
    expect(applySlideOp(d, { op: "move", slide: "s_sources0", to: 2 })).toEqual({
      refused: "sources_slide",
    });
    const page = d.slides[1]!.id;
    expect(applySlideOp(d, { op: "move", slide: page, to: n })).toEqual({ refused: "bad_place" });
    const moved = applySlideOp(d, { op: "move", slide: page, to: n - 1 });
    expect("deck" in moved && moved.deck.slides.at(-1)!.end).toBe("sources");
    const copy = applySlideOp(d, { op: "duplicate", slide: d.slides[n - 2]!.id });
    expect("deck" in copy && copy.deck.slides.at(-1)!.end).toBe("sources");
    expect(applyWords(d, "s_sources0", [])).toEqual({ refused: "sources_slide" });
    // The last page before it is the deck's last page: it cannot go.
    let one: SimpleDeck = d;
    while (one.slides.length > 3) {
      const r = applySlideOp(one, { op: "delete", slide: one.slides[1]!.id });
      if (!("deck" in r)) throw new Error("refused");
      one = r.deck;
    }
    expect(applySlideOp(one, { op: "delete", slide: one.slides[1]!.id })).toEqual({
      refused: "last_slide",
    });
  });
});

describe("deck v2: what a page and a deck carry", () => {
  it("each top-level block of a body gets its part's key; nothing inside it changes", () => {
    const body =
      '<div class="ss-row"><p>a<br>b</p><svg viewBox="0 0 1 1"><path d="M0 0"/><g><rect/></g></svg></div><p class="x">c &amp; d</p><hr><table><tr><td>1</td></tr></table>';
    expect(withPartKeys(body)).toBe(
      '<div data-part="b1" class="ss-row"><p>a<br>b</p><svg viewBox="0 0 1 1"><path d="M0 0"/><g><rect/></g></svg></div><p data-part="b2" class="x">c &amp; d</p><hr data-part="b3"><table data-part="b4"><tr><td>1</td></tr></table>'
    );
  });

  it("a part key the model writes itself is not kept: only code's keys are on a page", () => {
    const deck = rebuildDeck(
      written([
        {
          id: "s_00000002",
          env: {
            label: "x",
            title: "A page in words only.",
            html: '<p data-part="t" data-fig="S2:n1">Words.</p>',
          },
          sources: ["S2"],
        },
      ]),
      KIT
    ).deck;
    const page = deck.slides.find((s) => s.id === "s_00000002")!.html;
    expect(page).toContain('<p data-part="b1">Words.</p>');
    expect(page).not.toContain('data-part="t"');
  });

  it("a page with no usable reply keeps its row's settled title as its written form", () => {
    expect(titleOnlyEnv({ settled: "Prices fall" })).toEqual({
      title: "Prices fall",
      label: "",
      html: "",
    });
  });

  it("a v1 deck reads as before, keeps no field of v2's, and is not editable", () => {
    const v1 = readSimpleDeck({
      kind: "simpleslides",
      v: 1,
      css: "",
      slides: [
        { id: "p1", html: "c", env: { title: "x", html: "" } },
        { id: "p2", html: "x" },
      ],
      plan: { v: 1, rows: [{ job: "j", claim: "c", refs: [], example: "e", exhibit: "x" }] },
      kit: { sha: "a".repeat(64) },
    })!;
    expect(v1.v).toBe(1);
    expect(v1.slides[0]).toEqual({ id: "p1", html: "c", refs: [], charts: [] });
    expect(v1.kit).toBeUndefined();
    expect(v1.plan).toMatchObject({ v: 1, rows: [{ job: "j" }] });
    expect(simpleDeckEditable(v1)).toBe(false);
  });

  it("a kit is read only under its own name; a path is built only from a kit's name and ids", () => {
    const k = kitBytes(KIT);
    expect(k.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(readKit(Buffer.from(k.bytes), "0".repeat(64))).toBeNull();
    expect(readKit(Buffer.from("{}"), kitBytes(KIT).sha)).toBeNull();
    const ws = "00000000-0000-0000-0000-000000000001";
    const doc = "00000000-0000-0000-0000-000000000002";
    expect(kitPath(ws, doc, k.sha)).toBe(`workspaces/${ws}/file-versions/${doc}/kit-${k.sha}.json`);
    expect(kitPath(ws, doc, "../../x")).toBeNull();
    expect(kitPath("../x", doc, k.sha)).toBeNull();
    // A deck naming a kit by anything but a name is read with no kit, so it is not editable.
    const deck = readSimpleDeck({ ...rebuildDeck(written(), KIT).deck, kit: { sha: "../a" } })!;
    expect(deck.kit).toBeUndefined();
    expect(simpleDeckEditable(deck)).toBe(false);
  });
});

describe("deck v2: a slide added by hand (23 Nov)", () => {
  const BLANK = { title: "New slide", body: "Type here." };
  /** The battery deck ending on a Sources slide, drawn. */
  const deck = () => {
    const w = written();
    return rebuildDeck(
      {
        ...w,
        slides: [...w.slides, { id: "s_sources0", html: "", refs: [], charts: [], end: "sources" }],
      },
      KIT
    ).deck;
  };

  it("goes right after the slide, a title and one text box, drawn in the deck's look; numbers and Sources follow", () => {
    const d = deck();
    const after = d.slides[2]!.id;
    const op = applySlideOp(stored(d), { op: "add", slide: after, ...BLANK });
    if (!("deck" in op)) throw new Error("refused");
    const drawn = rebuildDeck(op.deck, KIT);
    const now = drawn.deck;
    expect(now.slides).toHaveLength(d.slides.length + 1);
    expect(now.slides[3]!.id).toBe(op.slide);
    expect(op.slide).toMatch(/^s_[0-9a-f]{8}$/);
    const added = now.slides[3]!;
    expect(added.by).toBe("hand");
    expect(added.row).toEqual({ title: "New slide", settled: "New slide", sources: [] });
    expect(added.html).toContain('class="ss-title"');
    expect(added.html).toContain("New slide");
    expect(added.html).toContain('<main class="ss-body"><p data-part="b1">Type here.</p></main>');
    // Nothing on it fails a check, so the last resort takes nothing out.
    expect(drawn.checked.get(op.slide)!.failures.filter((f) => !f.soft)).toEqual([]);
    // Every page is numbered on, the Sources page still last, and the total counts the new slide.
    const total = String(now.slides.length).padStart(2, "0");
    for (const [k, s] of now.slides.slice(1).entries())
      expect(s.html).toContain(
        `<div class="ss-page">${String(k + 2).padStart(2, "0")} / ${total}</div>`
      );
    expect(now.slides.at(-1)!.end).toBe("sources");
    // The Sources page lists what it listed: the new slide cites nothing.
    const refs = (html: string) => /<ol data-part="b1" class="ss-refs">.*<\/ol>/.exec(html)![0];
    expect(refs(now.slides.at(-1)!.html)).toBe(refs(d.slides.at(-1)!.html));
    expect(now.slides[0]!.html).toContain(`${now.slides.length - 1} slides + 1 source page`);
    expect(simpleDeckEditable(stored(now))).toBe(true);
    // Its place, as the line says it.
    expect(placeOfOp({ op: "add", slide: after, ...BLANK }, d, now, op.slide)).toBe(4);
  });

  it("is typed on with the words editor: its title and its text box take the analyst's words", () => {
    const d = deck();
    const op = applySlideOp(stored(d), { op: "add", slide: d.slides[1]!.id, ...BLANK });
    if (!("deck" in op)) throw new Error("refused");
    const drawn = rebuildDeck(op.deck, KIT).deck;
    const slide = drawn.slides.find((s) => s.id === op.slide)!;
    expect(wordsOf(slide.env!)).toEqual(["New slide", "Type here."]);
    const typed = applyWords(stored(drawn), op.slide, [
      { k: 0, was: ["New slide"], now: ["Where the money goes"] },
      { k: 1, was: ["Type here."], now: ["Three buyers take most of it."] },
    ]);
    if (!("deck" in typed)) throw new Error(`refused: ${typed.refused}`);
    const again = rebuildDeck(typed.deck, KIT).deck.slides.find((s) => s.id === op.slide)!;
    expect(again.html).toContain("Where the money goes");
    expect(again.html).toContain("Three buyers take most of it.");
  });

  it("can go after the cover, never after the Sources slide or a slide not in the deck", () => {
    const d = deck();
    const first = applySlideOp(stored(d), { op: "add", slide: d.slides[0]!.id, ...BLANK });
    if (!("deck" in first)) throw new Error("refused");
    expect(first.deck.slides[1]!.id).toBe(first.slide);
    expect(applySlideOp(d, { op: "add", slide: "s_sources0", ...BLANK })).toEqual({
      refused: "sources_slide",
    });
    expect(applySlideOp(d, { op: "add", slide: "s_nothere", ...BLANK })).toEqual({
      refused: "not_found",
    });
  });

  it("words that look like tags stay words", () => {
    const d = deck();
    const op = applySlideOp(stored(d), {
      op: "add",
      slide: d.slides[1]!.id,
      title: "<b>New</b>",
      body: "a < b",
    });
    if (!("deck" in op)) throw new Error("refused");
    const added = op.deck.slides.find((s) => s.id === op.slide)!;
    expect(added.env!.html).toBe("<p>a &lt; b</p>");
    expect(added.env!.title).toBe("&lt;b&gt;New&lt;/b&gt;");
  });
});

describe("deck v2: the lines a change and a deck's size say (23 Nov walk)", () => {
  it("a duplicate's line names the slide copied, not the copy's place", () => {
    const d = rebuildDeck(written(), KIT).deck;
    const id = d.slides[2]!.id;
    const op = applySlideOp(stored(d), { op: "duplicate", slide: id });
    if (!("deck" in op)) throw new Error("refused");
    const after = rebuildDeck(op.deck, KIT).deck;
    expect(placeOfOp({ op: "duplicate", slide: id }, d, after, op.slide)).toBe(3);
    expect(placeOfOp({ op: "move", slide: id, to: 5 }, d, after, id)).toBe(3);
    expect(placeOfOp({ op: "delete", slide: id }, d, after, id)).toBe(3);
  });

  it("a deck's size says its Sources pages apart from its slides", () => {
    const plain = "{{n}} slides made.";
    const withSources = "{{n}} slides + {{sources}} made.";
    expect(deckSize(plain, withSources, { slides: 10, sources: 0 })).toBe("10 slides made.");
    expect(deckSize(plain, withSources, { slides: 10, sources: 1 })).toBe(
      "10 slides + 1 source page made."
    );
    expect(deckSize(plain, withSources, { slides: 10, sources: 2 })).toBe(
      "10 slides + 2 source pages made."
    );
  });
});
