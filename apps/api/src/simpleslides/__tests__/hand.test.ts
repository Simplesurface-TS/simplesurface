/**
 * simpleslides editing, phase 1: words typed by hand (hand.ts), proved on the first real deck's pages (15 Nov, battery
 * storage), with no model call:
 *   - every run of words the editor reads from a drawn page (shared slideRuns, as the browser reads it) is matched to its
 *     piece of the written form; sending every run back unchanged changes nothing;
 *   - a typed change lands in its piece, every figure's token where it was, and the page is drawn again by code;
 *   - a figure typed by hand is kept (founder, 17 Nov): listed on the slide as typed, drawn as typed, and still there
 *     after the deck is drawn again and a slide is moved; a slide with no typed figure draws exactly as before;
 *   - tags, the cover and a run that matches nothing are refused; a change is never guessed into place.
 */
import { describe, expect, it } from "vitest";
import { readSimpleDeck, type SimpleDeck } from "@simplesurface/shared";
import { applySlideOp, rebuildDeck, withChartsRedrawn } from "../deck.js";
import { applyWords, longerNow, piecesOf, spliceWords, spread, writtenRuns } from "../hand.js";
import { parseDocument } from "htmlparser2";
import type { Envelope } from "../assemble.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { runsOf } from "./fixtures/runs.js";
import { PPTX_DECKS } from "./fixtures/pptx-decks.js";

const deck0 = rebuildDeck(batteryWritten(), KIT).deck;
const stored = (d: SimpleDeck) => readSimpleDeck(JSON.parse(JSON.stringify(d)))!;

const pages = deck0.slides.slice(1);

/** The written form's runs as hand.ts reads them (inline emphasis read through, as the browser reads the drawn page). */
const writtenOf = (env: Envelope) =>
  writtenRuns(
    parseDocument(env.title, { decodeEntities: true }),
    parseDocument(env.html, { decodeEntities: true })
  ).map((r) => r.text);

describe("hand edits: the drawn page's runs are the written form's pieces", () => {
  it("every run of every page matches its piece; all sent back unchanged change nothing", () => {
    let runs = 0;
    for (const s of pages) {
      const got = runsOf(s.html);
      const pieces = writtenOf(s.env as Envelope);
      runs += got.length;
      // Each run has as many stretches of words as its piece has, around the same number of figures.
      expect(got.length, s.id).toBe(pieces.length);
      for (const r of got)
        expect(r.was.length, `${s.id} run ${r.k}`).toBe(pieces[r.k]!.split(/\{[^{}]*\}/).length);
      const same = applyWords(deck0, s.id, got);
      expect("deck" in same).toBe(true);
      if (!("deck" in same)) continue;
      expect(writtenOf(same.deck.slides.find((x) => x.id === s.id)!.env as Envelope)).toEqual(
        pieces
      );
      expect(same.typed).toEqual([]);
    }
    expect(runs).toBeGreaterThan(40);
  });

  it("a word typed into any run of any page lands in its piece, with every token where it was", () => {
    for (const s of pages) {
      const runs = runsOf(s.html);
      const pieces = writtenOf(s.env as Envelope);
      for (const r of runs) {
        // Typed at the end of the run's last stretch of words.
        const now = [...r.was];
        now[now.length - 1] = `${now[now.length - 1]} ok`;
        const out = applyWords(deck0, s.id, [{ ...r, now }]);
        expect("deck" in out, `${s.id} run ${r.k}`).toBe(true);
        if (!("deck" in out)) continue;
        const after = writtenOf(out.deck.slides.find((x) => x.id === s.id)!.env as Envelope);
        const toks = (x: string) => x.match(/\{[^{}]*\}/g) ?? [];
        expect(toks(after[r.k]!)).toEqual(toks(pieces[r.k]!));
        expect(after[r.k]!.endsWith("ok")).toBe(true);
        // No other piece changed.
        after.forEach((p, j) => j !== r.k && expect(p).toBe(pieces[j]));
      }
    }
  });

  it("a word typed over at a run's end, then a space: the space is in the written piece (staging walk, 26 Nov)", () => {
    const s = pages[1]!;
    const [title] = runsOf(s.html);
    const last = title!.was.length - 1;
    const now = [...title!.was];
    now[last] = `${now[last]!.replace(/\S+\s*$/, "")}quickly `;
    const out = applyWords(deck0, s.id, [{ ...title!, now }]);
    if (!("deck" in out)) throw new Error(out.refused);
    const after = writtenOf(out.deck.slides.find((x) => x.id === s.id)!.env as Envelope);
    expect(after[title!.k]!.endsWith("quickly ")).toBe(true);
  });

  it("a title changed by hand is drawn again by code, the page's figures written as before", () => {
    const s = pages[1]!;
    const [title] = runsOf(s.html);
    const now = title!.was.map((w, i) => (i === 0 ? `Clearly, ${w.trimStart()}` : w));
    const out = applyWords(deck0, s.id, [{ ...title!, now }]);
    if (!("deck" in out)) throw new Error(out.refused);
    const drawn = rebuildDeck(out.deck, KIT).deck;
    const page = drawn.slides.find((x) => x.id === s.id)!;
    expect(page.html).toContain("Clearly,");
    expect(page.by).toBe("hand");
    expect(page.refs).toEqual(s.refs);
    // Every other page is drawn exactly as it was.
    drawn.slides.forEach((x, i) => x.id !== s.id && expect(x.html).toBe(deck0.slides[i]!.html));
  });
});

describe("hand edits: a figure typed by hand is kept (founder, 17 Nov)", () => {
  /** The first run on a page with words of its own: where the test types. */
  const target = () => {
    for (const s of pages) {
      const r = runsOf(s.html).find((x, i) => i > 0 && x.was.length === 1 && x.was[0]!.trim());
      if (r) return { s, r };
    }
    throw new Error("no run");
  };

  it("is listed on the slide, drawn as typed, and survives drawing again and a move", () => {
    const { s, r } = target();
    const out = applyWords(deck0, s.id, [
      { ...r, now: [`${r.was[0]!.trimEnd()} Output grew 40%.`] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(out.typed).toEqual(["40%"]);
    const drawn = rebuildDeck(out.deck, KIT);
    const page = drawn.deck.slides.find((x) => x.id === s.id)!;
    expect(page.typed).toEqual(["40%"]);
    expect(page.html).toContain("Output grew 40%.");
    // The guard holds it as the analyst's, not a stray: no hard failure on the page.
    expect(drawn.checked.get(s.id)!.failures.filter((f) => !f.soft)).toEqual([]);
    // Stored and drawn again, then a slide moved: still there.
    const again = rebuildDeck(stored(drawn.deck), KIT).deck;
    expect(JSON.stringify(again)).toBe(JSON.stringify(drawn.deck));
    const moved = applySlideOp(again, { op: "move", slide: pages.at(-1)!.id, to: 2 });
    if (!("deck" in moved)) throw new Error(moved.refused);
    const after = rebuildDeck(moved.deck, KIT).deck.slides.find((x) => x.id === s.id)!;
    expect(after.html).toContain("Output grew 40%.");
    expect(after.typed).toEqual(["40%"]);
  });

  it("without the mark the same words are a stray figure, which the last resort takes out", () => {
    const { s, r } = target();
    const out = applyWords(deck0, s.id, [
      { ...r, now: [`${r.was[0]!.trimEnd()} Output grew 40%.`] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    const unmarked = {
      ...out.deck,
      slides: out.deck.slides.map((x) => (x.id === s.id ? { ...x, typed: undefined } : x)),
    };
    const page = rebuildDeck(unmarked, KIT).deck.slides.find((x) => x.id === s.id)!;
    expect(page.html).not.toContain("40%");
  });

  it("a typed figure removed again leaves the slide's list", () => {
    const { s, r } = target();
    const one = applyWords(deck0, s.id, [
      { ...r, now: [`${r.was[0]!.trimEnd()} Output grew 40%.`] },
    ]);
    if (!("deck" in one)) throw new Error(one.refused);
    const d1 = rebuildDeck(one.deck, KIT).deck;
    const r1 = runsOf(d1.slides.find((x) => x.id === s.id)!.html).find((x) => x.k === r.k)!;
    const two = applyWords(d1, s.id, [{ ...r1, now: [r.was[0]!] }]);
    if (!("deck" in two)) throw new Error(two.refused);
    expect(two.deck.slides.find((x) => x.id === s.id)!.typed).toBeUndefined();
  });
});

describe("hand edits: what is refused", () => {
  const s = pages[0]!;
  const [r] = runsOf(s.html);

  it("tags, the cover, a slide that is gone", () => {
    expect(applyWords(deck0, s.id, [{ ...r!, now: r!.was.map(() => "<b>x</b>") }])).toEqual({
      refused: "words_tags",
    });
    // The cover's runs are its own (its title, its sentence): a page's run is no piece of it.
    expect(applyWords(deck0, deck0.slides[0]!.id, [{ ...r!, now: ["x"] }])).toEqual({
      refused: "words_unmatched",
    });
    expect(applyWords(deck0, "s_gone0000", [{ ...r!, now: ["x"] }])).toEqual({
      refused: "not_found",
    });
  });

  it("a run whose words are no piece's, and a change that cannot be placed", () => {
    const fake = {
      k: r!.k,
      was: r!.was.map(() => "Words this page never had"),
      now: r!.was.map(() => "x"),
    };
    expect(applyWords(deck0, s.id, [fake])).toEqual({ refused: "words_unmatched" });
  });

  it("a line with no figure typed empty: it would leave the page for good", () => {
    const plain = runsOf(s.html).find((x) => x.was.length === 1 && x.was[0]!.trim())!;
    expect(applyWords(deck0, s.id, [{ ...plain, now: ["  "] }])).toEqual({
      refused: "words_empty",
    });
  });

  it("bodies that are not runs", () => {
    expect(piecesOf([])).toBeNull();
    expect(piecesOf([{ k: 0, was: ["a"], now: ["a", "b"] }])).toBeNull();
    expect(piecesOf([{ k: -1, was: ["a"], now: ["b"] }])).toBeNull();
    expect(piecesOf([{ k: 0, was: ["a"], now: ["b"] }])).toEqual([
      { k: 0, was: ["a"], now: ["b"] },
    ]);
  });
});

describe("spliceWords: a typed change carried into the written words", () => {
  it("replaces words that read as drawn, keeping the spaces at their ends", () => {
    expect(spliceWords(" rose sharply ", " rose sharply ", " fell ")).toBe(" fell ");
    expect(spliceWords("a b", "a b", "a b")).toBe("a b");
  });
  // Staging walk, 26 Nov: a word typed over, then a space for the next word, lost the space on the pause's save.
  it("keeps a space typed after the word typed over, and one typed before it", () => {
    expect(spliceWords("Prices rose fast", "Prices rose fast", "Prices rose quickly ")).toBe(
      "Prices rose quickly "
    );
    expect(spliceWords("fast", "fast", " quickly")).toBe(" quickly");
    // Spaces the drawn words already had at an end are the written ones', not doubled.
    expect(spliceWords("rose", "rose ", "fell ")).toBe("fell");
  });
  it("places a change after code's unit into the written words", () => {
    expect(spliceWords(" rose", " GW rose", " GW fell")).toBe(" fell");
    expect(spliceWords("", " GW", " GW by 2024")).toBe(" by 2024");
    // The unit itself is code's.
    expect(spliceWords(" rose", " GW rose", " MW rose")).toBeNull();
  });
  it("finds a change by the words around it, only where they occur once", () => {
    expect(spliceWords("costs USD fell", "costs fell", "prices fell")).toBe("prices USD fell");
    expect(spliceWords("a x a x", "a x", "a y")).toBeNull();
  });
});

/* ── Bold and italic inside a line (25 Nov): one run, the emphasis kept ────────────────────────── */

describe("hand edits: emphasis inside a line is read through and kept", () => {
  const BOLD = "NBC's host-led show fits Analysis, with <b>creator-led status still open</b>.";
  const withTitle = (title: string) => {
    const s = pages[1]!;
    const slides = deck0.slides.map((x) =>
      x.id === s.id ? { ...x, env: { ...(x.env as Envelope), title } } : x
    );
    return { deck: rebuildDeck({ ...deck0, slides }, KIT).deck, id: s.id };
  };
  const envOf = (d: SimpleDeck, id: string) => d.slides.find((x) => x.id === id)!.env as Envelope;

  it("a title with a bold clause is one run, its full stop included, as drawn and as written", () => {
    const { deck, id } = withTitle(BOLD);
    const page = deck.slides.find((x) => x.id === id)!;
    // Drawn with the clause in <em>, its hyphenated word kept whole: one run all the same.
    expect(page.html).toContain(
      '<em><span class="ss-nb">creator-led</span> status still open</em>.</h1>'
    );
    const [title] = runsOf(page.html);
    expect(title!.was).toEqual([
      "NBC's host-led show fits Analysis, with creator-led status still open.",
    ]);
    expect(writtenOf(envOf(deck, id))[0]).toBe(
      "NBC's host-led show fits Analysis, with creator-led status still open."
    );
    // Sent back unchanged: the title as written.
    const same = applyWords(deck, id, [title!]);
    if (!("deck" in same)) throw new Error(same.refused);
    expect(envOf(same.deck, id).title).toBe(BOLD);
  });

  it("a word edited inside the bold part stays bold; the plain words keep their node", () => {
    const { deck, id } = withTitle(BOLD);
    const [title] = runsOf(deck.slides.find((x) => x.id === id)!.html);
    const out = applyWords(deck, id, [
      { ...title!, now: [title!.was[0]!.replace("status", "question")] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(envOf(out.deck, id).title).toBe(
      "NBC's host-led show fits Analysis, with <b>creator-led question still open</b>."
    );
    const drawn = rebuildDeck(out.deck, KIT).deck.slides.find((x) => x.id === id)!;
    expect(drawn.html).toContain(
      '<em><span class="ss-nb">creator-led</span> question still open</em>.</h1>'
    );
  });

  it("an edit to the plain part leaves the bold part untouched", () => {
    const { deck, id } = withTitle(BOLD);
    const [title] = runsOf(deck.slides.find((x) => x.id === id)!.html);
    const out = applyWords(deck, id, [
      { ...title!, now: [title!.was[0]!.replace("NBC's host-led", "ABC's anchor-led")] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(envOf(out.deck, id).title).toBe(
      "ABC's anchor-led show fits Analysis, with <b>creator-led status still open</b>."
    );
  });

  it("a word typed after the full stop goes into the plain node after the bold", () => {
    const { deck, id } = withTitle(BOLD);
    const [title] = runsOf(deck.slides.find((x) => x.id === id)!.html);
    const out = applyWords(deck, id, [{ ...title!, now: [`${title!.was[0]} Again.`] }]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(envOf(out.deck, id).title).toBe(`${BOLD} Again.`);
  });

  it("a card's bold clause and its follow-on are one run; each part edited keeps its emphasis", () => {
    const s = pages.find((x) => (x.env as Envelope).html.includes("<strong>Underwrite"))!;
    const runs = runsOf(s.html);
    const r = runs.find((x) => x.was[0]!.startsWith("Underwrite"))!;
    expect(r.was).toEqual([
      "Underwrite grid access before equipment: connection certainty is a prerequisite for committing capital.",
    ]);
    const out = applyWords(deck0, s.id, [
      {
        ...r,
        now: [
          r.was[0]!.replace("before equipment", "before kit").replace("committing", "spending"),
        ],
      },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(envOf(out.deck, s.id).html).toContain(
      "<strong>Underwrite grid access before kit:</strong> connection certainty is a prerequisite for spending capital."
    );
  });

  it("a figure inside the bold part stays locked: its token never moves, the words around it edit", () => {
    const s = pages.find((x) => (x.env as Envelope).html.includes("{S6:n3}"))!;
    const slides = deck0.slides.map((x) =>
      x.id === s.id
        ? {
            ...x,
            env: {
              ...(x.env as Envelope),
              title: "Connection times rose <b>{S6:n3} over the decade</b>.",
            },
          }
        : x
    );
    const deck = rebuildDeck({ ...deck0, slides }, KIT).deck;
    const [title] = runsOf(deck.slides.find((x) => x.id === s.id)!.html);
    // One run: the words before the figure, the figure (locked), the words after it to the full stop.
    expect(title!.was).toEqual(["Connection times rose ", " over the decade."]);
    const out = applyWords(deck, s.id, [
      { ...title!, now: ["Wait times rose ", " across the decade."] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(envOf(out.deck, s.id).title).toBe("Wait times rose <b>{S6:n3} across the decade</b>.");
  });
});

describe("spread: a run's new words put back into its text nodes", () => {
  it("keeps every node outside the change exactly", () => {
    expect(
      spread(["Alpha ", "beta", " gamma"], ["Alpha beta gamma"], [], ["Alpha beta delta"])
    ).toEqual(["Alpha ", "beta", " delta"]);
  });
  it("changes on both sides of a bold word keep the bold word in its node", () => {
    expect(
      spread(["Alpha ", "beta", " gamma"], ["Alpha beta gamma"], [], ["Alpha2 beta gamma2"])
    ).toEqual(["Alpha2 ", "beta", " gamma2"]);
  });
  it("a word continued at a node's end stays in that node", () => {
    expect(spread(["with ", "creator", "."], ["with creator."], [], ["with creator-led."])).toEqual(
      ["with ", "creator-led", "."]
    );
    expect(spread(["with ", "creator", "."], ["with creator."], [], ["with new creator."])).toEqual(
      ["with new ", "creator", "."]
    );
  });
  it("a change across nodes that matches nothing goes into the node whose words it mostly replaces", () => {
    expect(spread(["a ", "bold words", " z"], ["a bold words z"], [], ["replaced"])).toEqual([
      "",
      "replaced",
      "",
    ]);
  });
  it("two words changed far apart are two changes: the words between stay in their nodes", () => {
    expect(
      spread(
        ["Underwrite before equipment:", " certainty for committing capital."],
        ["Underwrite before equipment: certainty for committing capital."],
        [],
        ["Underwrite before kit: certainty for spending capital."]
      )
    ).toEqual(["Underwrite before kit:", " certainty for spending capital."]);
  });
  it("never moves a token out of its node: each stretch between tokens is changed on its own", () => {
    // "Costs fell {A1:n2} a year", the token and " a year" in bold.
    const out = spread(
      ["Costs fell ", "{A1:n2} a year"],
      ["Costs fell ", " a year"],
      ["{A1:n2}"],
      ["Prices fell ", " each year"]
    );
    expect(out).toEqual(["Prices fell ", "{A1:n2} each year"]);
  });
  it("spaces written differently from how they are drawn are not a change", () => {
    expect(
      spread(["Costs\n  fell ", "fast"], ["Costs\n  fell fast"], [], ["Costs fell fast"])
    ).toEqual(["Costs\n  fell ", "fast"]);
  });
});

describe("hand edits: the other runs' marks stay, and 'Long for this slide' only when the change drew it smaller", () => {
  const TITLE =
    "Storage <em>grew fast</em> while <b>prices fell</b> across <strong>every</strong> market.";
  const s = pages[1]!;
  const slides = deck0.slides.map((x) =>
    x.id === s.id ? { ...x, env: { ...(x.env as Envelope), title: TITLE } } : x
  );
  const deck = rebuildDeck({ ...deck0, slides }, KIT).deck;

  it("typing over one word keeps every other emphasis of the title as written", () => {
    const [title] = runsOf(deck.slides.find((x) => x.id === s.id)!.html);
    expect(title!.was).toEqual(["Storage grew fast while prices fell across every market."]);
    for (const [from, to] of [
      ["Storage", "Capacity"],
      ["across", "in"],
      ["market", "region"],
      ["fast", "quickly"],
    ] as const) {
      const out = applyWords(deck, s.id, [{ ...title!, now: [title!.was[0]!.replace(from, to)] }]);
      if (!("deck" in out)) throw new Error(out.refused);
      const env = out.deck.slides.find((x) => x.id === s.id)!.env as Envelope;
      expect(env.title).toBe(TITLE.replace(from, to));
      expect(env.title).toContain("<b>prices fell</b>");
      expect(env.title).toContain("<strong>every</strong>");
    }
  });

  it("says the slide is long only when this change drew it smaller than it was", () => {
    expect(longerNow(1, 1)).toBe(false);
    expect(longerNow(0.9, 0.9)).toBe(false);
    expect(longerNow(0.9, 0.95)).toBe(false);
    expect(longerNow(1, 0.9)).toBe(true);
    expect(longerNow(0.9, 0.8)).toBe(true);
  });
});

describe("hand edits: the cover's title and sentence are typed like a page's (staging walk, 26 Nov)", () => {
  const SENTENCE = "Storage capacity is set to grow quickly as costs keep falling.";
  const withSentence = (sentence: string | null) => {
    const slides = deck0.slides.map((x, i) =>
      i === 0 ? { ...x, cover: { ...x.cover!, sentence } } : x
    );
    return rebuildDeck({ ...deck0, slides }, KIT).deck;
  };
  const cover = (d: SimpleDeck) => d.slides[0]!;

  it("the drawn cover's runs are its title, then its sentence, as the editor reads them", () => {
    const d = withSentence(SENTENCE);
    expect(cover(d).html).toContain('class="ss-sub"');
    expect(runsOf(cover(d).html, true).map((r) => r.was)).toEqual([[d.title], [SENTENCE]]);
  });

  it("a word typed over in the title changes the deck's title, drawn again on the cover", () => {
    const d = withSentence(SENTENCE);
    const [title] = runsOf(cover(d).html, true);
    const out = applyWords(d, cover(d).id, [
      { ...title!, now: [title!.was[0]!.replace("outlook", "forecast")] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(out.deck.title).toBe("Global grid-scale battery storage forecast 2025–2030");
    expect(cover(out.deck).by).toBe("hand");
    const drawn = rebuildDeck(out.deck, KIT).deck;
    expect(cover(drawn).html).toContain("storage forecast 2025–2030</h1>");
    // The sentence and the rest of the cover as they were.
    expect(cover(drawn).cover!.sentence).toBe(SENTENCE);
  });

  it("a word typed over in the sentence changes the cover's sentence", () => {
    const d = withSentence(SENTENCE);
    const [, sentence] = runsOf(cover(d).html, true);
    const out = applyWords(d, cover(d).id, [
      { ...sentence!, now: [SENTENCE.replace("quickly", "fast")] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(cover(out.deck).cover!.sentence).toBe(SENTENCE.replace("quickly", "fast"));
    expect(cover(rebuildDeck(out.deck, KIT).deck).html).toContain("grow fast as costs");
  });

  it("the cover's title is never typed empty, and a figure typed into its sentence takes it off the cover", () => {
    const d = withSentence(SENTENCE);
    const [title, sentence] = runsOf(cover(d).html, true);
    expect(applyWords(d, cover(d).id, [{ ...title!, now: ["  "] }])).toEqual({
      refused: "words_empty",
    });
    expect(applyWords(d, cover(d).id, [{ ...title!, now: ["<i>x</i>"] }])).toEqual({
      refused: "words_tags",
    });
    // The route refuses this one (cover_figure): drawn again, the cover would lose its sentence.
    const out = applyWords(d, cover(d).id, [
      { ...sentence!, now: [SENTENCE.replace("quickly", "by 40%")] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(cover(rebuildDeck(out.deck, KIT).deck).html).not.toContain('class="ss-sub"');
  });
});

/* ── A line is matched by its own words, "one inside the other" only next to a figure (review-1379-r2 S2) ────── */

describe("hand edits: a line matches its piece exactly; inside only next to a figure", () => {
  /** A page written with these lines (no figures), as the server holds it. */
  const plain = (title: string, lines: readonly string[]): SimpleDeck => ({
    kind: "simpleslides",
    v: 2,
    theme: "classic",
    title: "T",
    css: "",
    slides: [
      { id: "c", html: "", refs: [], charts: [], cover: { sentence: null, date: "x" } },
      {
        id: "s",
        html: "",
        refs: [],
        charts: [],
        env: { title, html: lines.map((l) => `<p>${l}</p>`).join("") },
      },
    ],
  });
  const bodyOf = (out: ReturnType<typeof applyWords>) =>
    "deck" in out ? (out.deck.slides[1]!.env as Envelope).html : out.refused;

  it("a cut line whose words are inside a neighbour's is refused, never typed over the neighbour", () => {
    const d = plain("Market grows", ["Beta two", "Gamma three"]);
    expect(applyWords(d, "s", [{ k: 1, was: ["Beta"], now: ["Beta typed"] }])).toEqual({
      refused: "words_unmatched",
    });
    const r = plain("Outlook", ["Risks to growth", "Upside"]);
    expect(applyWords(r, "s", [{ k: 1, was: ["Risks"], now: ["Risks ahead"] }])).toEqual({
      refused: "words_unmatched",
    });
    // Its own words, spaces evened out, still match.
    expect(
      bodyOf(applyWords(r, "s", [{ k: 1, was: [" Risks  to growth"], now: ["Risks to trade"] }]))
    ).toBe("<p>Risks to trade</p><p>Upside</p>");
  });

  it("a line drawn with a failing sentence taken out still reads as its piece", () => {
    // The guard drops a sentence whole (here a stray figure); the drawn line is the rest.
    const d = plain("Market", ["Sales rose this year. Margins hit 47.3% in Q9."]);
    expect(
      bodyOf(
        applyWords(d, "s", [
          { k: 1, was: ["Sales rose this year. "], now: ["Sales fell this year. "] },
        ])
      )
    ).toBe("<p>Sales fell this year. Margins hit 47.3% in Q9.</p>");
    // Part of a sentence is not a sentence taken out.
    expect(applyWords(d, "s", [{ k: 1, was: ["Sales rose"], now: ["Sales fell"] }])).toEqual({
      refused: "words_unmatched",
    });
  });

  it("words saved once and sent again are refused, never typed in twice", () => {
    const d = plain("Market grows fast", ["Beta two"]);
    expect(
      applyWords(d, "s", [{ k: 0, was: ["Market grows"], now: ["Market grows fast"] }])
    ).toEqual({ refused: "words_unmatched" });
  });

  it("next to a figure, the drawn words may still hold code's unit (the rule's own case)", () => {
    const { deck } = PPTX_DECKS.grocery!();
    const s = deck.slides.find((x) => x.id === "s_00000012")!;
    // Drawn " kg in 2020 to " is inside the written "/kg in 2020 to ".
    const r = runsOf(s.html).find((x) => x.was[0] === "Down from ")!;
    expect(r.was).toEqual(["Down from ", " kg in 2020 to ", " kg in 2024."]);
    const out = applyWords(deck, s.id, [
      { ...r, now: ["Down from ", " kg in 2020 to ", " kg in 2024, a third less."] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(writtenOf(out.deck.slides.find((x) => x.id === s.id)!.env as Envelope)[5]).toBe(
      "Down from {S3:n2}/kg in 2020 to {S3:n1}/kg in 2024, a third less."
    );
  });

  it("a page drawn with a sentence taken out: the line after it goes to the one piece with its words", () => {
    // Staging refused this: "Intensity" read as inside the line, so two pieces matched.
    const { deck } = PPTX_DECKS.grocery!();
    const s = deck.slides.find((x) => x.id === "s_00000012")!;
    const r = runsOf(s.html).find((x) => x.was[0]!.startsWith("Plastic intensity"))!;
    const out = applyWords(deck, s.id, [
      { ...r, now: ["Plastic intensity is reported per kilo."] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    const after = writtenOf(out.deck.slides.find((x) => x.id === s.id)!.env as Envelope);
    expect(after[7]).toBe("Plastic intensity is reported per kilo.");
    expect(after[4]).toBe("Intensity");
  });

  it("every run of every fixture deck's pages still saves into its own piece", () => {
    let runs = 0;
    for (const make of Object.values(PPTX_DECKS)) {
      const { name, deck } = make();
      for (const s of deck.slides.slice(1)) {
        if (s.end) continue;
        const pieces = writtenOf(s.env as Envelope);
        for (const r of runsOf(s.html)) {
          runs++;
          const now = [...r.was];
          now[now.length - 1] = `${now[now.length - 1]} ok`;
          const out = applyWords(deck, s.id, [{ ...r, now }]);
          if (!("deck" in out)) throw new Error(`${name} ${s.id} run ${r.k}: ${out.refused}`);
          const after = writtenOf(out.deck.slides.find((x) => x.id === s.id)!.env as Envelope);
          const changed = after.flatMap((p, j) => (p === pieces[j] ? [] : [j]));
          expect(changed, `${name} ${s.id} run ${r.k}`).toHaveLength(1);
          expect(after[changed[0]!]!, `${name} ${s.id} run ${r.k}`).toContain(" ok");
        }
      }
    }
    expect(runs).toBeGreaterThan(100);
  });
});

/* ── A tile's label written with its figure's unit at its head (review-1379-r3 B1) ───────────────────────────────── */

describe("hand edits: a label after a figure, drawn with the unit code took out of its head", () => {
  /** The battery deck with its storage tile's label written "GW of storage…": code draws it without "GW". */
  const unitHeaded = () => {
    const w = batteryWritten();
    const env = w.slides[4]!.env as Envelope;
    env.html = env.html.replace('class="ss-tile-label">', 'class="ss-tile-label">GW of ');
    return rebuildDeck(w, KIT).deck;
  };

  it("saves into the label, its unit kept, as staging did", () => {
    const deck = unitHeaded();
    const s = deck.slides[4]!;
    const r = runsOf(s.html).find((x) => /Storage awaiting/i.test(x.was[0]!))!;
    expect(r.was[0]!.toLowerCase().startsWith("gw")).toBe(false);
    const out = applyWords(deck, s.id, [{ ...r, now: [`${r.was[0]} ok`] }]);
    if (!("deck" in out)) throw new Error(out.refused);
    const after = writtenOf(out.deck.slides[4]!.env as Envelope);
    expect(
      after.filter((p) => p.startsWith("GW of Storage awaiting") && p.endsWith(" ok"))
    ).toHaveLength(1);
  });

  it("the unit written in the value too: code takes both out, and the label still saves", () => {
    // Self-review, round 4: the piece before ends on its unit ("{S7:n1} GW"), not on the figure.
    const w = batteryWritten();
    const env = w.slides[4]!.env as Envelope;
    env.html = env.html
      .replace(/(class="ss-tile-value">\{S7:n1\})/, "$1 GW")
      .replace('class="ss-tile-label">', 'class="ss-tile-label">GW ');
    const deck = rebuildDeck(w, KIT).deck;
    const s = deck.slides[4]!;
    const r = runsOf(s.html).find((x) => /Storage awaiting/i.test(x.was[0]!))!;
    expect(r.was[0]!.trim().startsWith("Storage")).toBe(true);
    const out = applyWords(deck, s.id, [{ ...r, now: [`${r.was[0]} ok`] }]);
    if (!("deck" in out)) throw new Error(out.refused);
    const after = writtenOf(out.deck.slides[4]!.env as Envelope);
    expect(
      after.filter((p) => p.startsWith("GW Storage awaiting") && p.endsWith(" ok"))
    ).toHaveLength(1);
  });

  it("only a head as long as a unit, and only after a figure: a short line still never matches a longer one", () => {
    const d: SimpleDeck = {
      kind: "simpleslides",
      v: 2,
      theme: "classic",
      title: "T",
      css: "",
      slides: [
        { id: "c", html: "", refs: [], charts: [], cover: { sentence: null, date: "x" } },
        {
          id: "s",
          html: "",
          refs: [],
          charts: [],
          env: {
            title: "Outlook",
            html: "<p>Up {S1:n1}</p><p>a head far longer than any unit is ever written, then the label</p><p>Beta two</p>",
          },
        },
      ],
    };
    // Written "Beta two", drawn "Beta": not a suffix.
    expect(applyWords(d, "s", [{ k: 3, was: ["Beta"], now: ["Beta x"] }])).toEqual({
      refused: "words_unmatched",
    });
    // After the figure, the head taken out is words, not code words; and a cut inside a word.
    expect(
      applyWords(d, "s", [
        { k: 9, was: ["far longer than any unit is ever written, then the label"], now: ["x"] },
      ])
    ).toEqual({
      refused: "words_unmatched",
    });
    expect(
      applyWords(d, "s", [
        { k: 9, was: ["ead far longer than any unit is ever written, then the label"], now: ["x"] },
      ])
    ).toEqual({
      refused: "words_unmatched",
    });
    // After the figure, but the head taken out is longer than a unit.
    expect(
      applyWords(d, "s", [{ k: 2, was: ["then the label"], now: ["then the label x"] }])
    ).toEqual({
      refused: "words_unmatched",
    });
  });
});

/* ── Placed by the drawn page the editor typed on (review-1379-r3 S2, early-open-s2) ───────────────────────────── */

describe("hand edits: a run is placed by the drawn page it was typed on", () => {
  /** The battery deck with its third page's body written as these lines, drawn by code (its slide.html stored). */
  const drawnWith = (body: string) => {
    const w = batteryWritten();
    (w.slides[2]!.env as Envelope).html = body;
    const deck = rebuildDeck(w, KIT).deck;
    return { deck, s: deck.slides[2]! };
  };
  const linesOf = (out: ReturnType<typeof applyWords>) =>
    "deck" in out ? writtenOf(out.deck.slides[2]!.env as Envelope).slice(1) : out.refused;

  it("switch 0: a dropped paragraph shifts the places; each line goes to the piece it was drawn from", () => {
    const { deck, s } = drawnWith(
      "<p>Margins hit 47.3% in Q9.</p><p>Costs fell. Demand held.</p><p>Costs fell.</p><p>Tail line.</p>"
    );
    const runs = runsOf(s.html);
    expect(runs.map((r) => r.was[0])).toEqual([
      expect.any(String),
      "Costs fell. Demand held.",
      "Costs fell.",
      "Tail line.",
    ]);
    const typed = (k: number) =>
      linesOf(applyWords(deck, s.id, [{ ...runs[k]!, now: [`${runs[k]!.was[0]} TYPED`] }]));
    const stray = "Margins hit 47.3% in Q9.";
    // Staging refused this one: its own place held the stray figure's line, and two pieces held its words.
    expect(typed(1)).toEqual([
      stray,
      "Costs fell. Demand held. TYPED",
      "Costs fell.",
      "Tail line.",
    ]);
    // Staging typed this into the line above, which reads as it with "Demand held." taken out (S2's switch-0 case).
    expect(typed(2)).toEqual([
      stray,
      "Costs fell. Demand held.",
      "Costs fell. TYPED",
      "Tail line.",
    ]);
    expect(typed(3)).toEqual([
      stray,
      "Costs fell. Demand held.",
      "Costs fell.",
      "Tail line. TYPED",
    ]);
  });

  it("a line drawn with a sentence taken out, beside a line with its words: each goes to its own", () => {
    // The first line is dropped whole and the second drawn without its last sentence, so k 1 and k 2 both draw
    // "Costs fell.". Staging refused k 1 (two pieces read as it); the drawn page tells them apart.
    const { deck, s } = drawnWith(
      "<p>Margins hit 47.3% in Q9.</p><p>Costs fell. Margins hit 47.3%.</p><p>Costs fell.</p><p>Tail line.</p>"
    );
    const runs = runsOf(s.html);
    expect(runs.slice(1, 3).map((r) => r.was.map((x) => x.trim()))).toEqual([
      ["Costs fell."],
      ["Costs fell."],
    ]);
    const rose = (k: number) =>
      linesOf(
        applyWords(deck, s.id, [{ ...runs[k]!, now: [runs[k]!.was[0]!.replace("fell", "rose")] }])
      );
    expect(rose(1)).toEqual([
      "Margins hit 47.3% in Q9.",
      "Costs rose. Margins hit 47.3%.",
      "Costs fell.",
      "Tail line.",
    ]);
    expect(rose(2)).toEqual([
      "Margins hit 47.3% in Q9.",
      "Costs fell. Margins hit 47.3%.",
      "Costs rose.",
      "Tail line.",
    ]);
  });

  it("switch on: a line the polish cut, sent at its old place, is refused, never typed into a neighbour", () => {
    // Typed on "Alpha one." (k 1); the polish then cut that line, and the deck read again holds "Alpha one. Beta two."
    // at k 1. The editor finds no line reading "Alpha one." and sends it as it was (hand-editor.tsx rebase).
    const { deck, s } = drawnWith("<p>Alpha one. Beta two.</p><p>Gamma three.</p>");
    expect(
      runsOf(s.html)
        .slice(1)
        .map((r) => r.was)
    ).toEqual([["Alpha one. Beta two."], ["Gamma three."]]);
    for (const k of [1, 2, 3])
      expect(
        applyWords(deck, s.id, [{ k, was: ["Alpha one."], now: ["Alpha one, typed."] }])
      ).toEqual({ refused: "words_unmatched" });
    // The line it now reads as, at its place, still saves.
    expect(
      linesOf(
        applyWords(deck, s.id, [
          { k: 1, was: ["Alpha one. Beta two."], now: ["Alpha one, typed. Beta two."] },
        ])
      )
    ).toEqual(["Alpha one, typed. Beta two.", "Gamma three."]);
  });

  it("words the drawn page does not show at that place are refused: a save sent over words already saved", () => {
    const { deck, s } = drawnWith("<p>Costs fell.</p><p>Tail line.</p>");
    const r = runsOf(s.html)[1]!;
    expect(
      applyWords(deck, s.id, [{ ...r, was: ["Costs"], now: ["Costs fell sharply."] }])
    ).toEqual({
      refused: "words_unmatched",
    });
    // Spaces as the browser may read them still match; other words are not the page's.
    expect(
      linesOf(applyWords(deck, s.id, [{ ...r, was: [" Costs  fell. "], now: ["Costs rose."] }]))
    ).toEqual(["Costs rose.", "Tail line."]);
    expect(applyWords(deck, s.id, [{ ...r, was: ["Costs fell!"], now: ["Costs rose!"] }])).toEqual({
      refused: "words_unmatched",
    });
  });

  it("a drawn page that reads two ways at a run is refused there, never guessed", () => {
    // A stored page with one line drawn, from two pieces that could each draw it ("Costs fell.", and "Costs fell.
    // Demand held." with its last sentence taken out): which one it came from is not on the page.
    const d: SimpleDeck = {
      kind: "simpleslides",
      v: 2,
      theme: "classic",
      title: "T",
      css: "",
      slides: [
        { id: "c", html: "", refs: [], charts: [], cover: { sentence: null, date: "x" } },
        {
          id: "s",
          html: '<section class="ss-slide"><header><h1 class="ss-title">Outlook</h1></header><main class="ss-body"><p>Costs fell.</p><p>Tail line.</p></main></section>',
          refs: [],
          charts: [],
          env: {
            title: "Outlook",
            html: "<p>Costs fell.</p><p>Costs fell. Demand held.</p><p>Tail line.</p>",
          },
        },
      ],
    };
    expect(applyWords(d, "s", [{ k: 1, was: ["Costs fell."], now: ["Costs rose."] }])).toEqual({
      refused: "words_unmatched",
    });
    // The lines around it are placed: every reading of the page agrees on them.
    const out = applyWords(d, "s", [{ k: 2, was: ["Tail line."], now: ["Tail line, typed."] }]);
    expect("deck" in out && (out.deck.slides[1]!.env as Envelope).html).toBe(
      "<p>Costs fell.</p><p>Costs fell. Demand held.</p><p>Tail line, typed.</p>"
    );
  });

  it("a drawn line that reads as no piece of its own never takes a neighbour's piece", () => {
    // A stored page whose first line is drawn as words its own piece does not read as, but the next line's piece does
    // (with "Demand held." taken out). Every best laying lays it or the next line on that piece, never both: so neither
    // is placed (layOver `left`), and typing on it never goes into the line below (review-1422 S1).
    const d: SimpleDeck = {
      kind: "simpleslides",
      v: 2,
      theme: "classic",
      title: "T",
      css: "",
      slides: [
        { id: "c", html: "", refs: [], charts: [], cover: { sentence: null, date: "x" } },
        {
          id: "s",
          html: '<section class="ss-slide"><header><h1 class="ss-title">Outlook</h1></header><main class="ss-body"><p>Costs fell.</p><p>Costs fell. Demand held.</p><p>Tail line.</p></main></section>',
          refs: [],
          charts: [],
          env: {
            title: "Outlook",
            html: "<p>Costs fell sharply in the third quarter.</p><p>Costs fell. Demand held.</p><p>Tail line.</p>",
          },
        },
      ],
    };
    expect(
      applyWords(d, "s", [{ k: 1, was: ["Costs fell."], now: ["Costs fell. TYPED"] }])
    ).toEqual({ refused: "words_unmatched" });
    expect(
      applyWords(d, "s", [
        { k: 2, was: ["Costs fell. Demand held."], now: ["Costs fell. Demand held. TYPED"] },
      ])
    ).toEqual({ refused: "words_unmatched" });
    // The line after them is placed: every best laying puts it on its own piece.
    const out = applyWords(d, "s", [{ k: 3, was: ["Tail line."], now: ["Tail line, typed."] }]);
    expect("deck" in out && (out.deck.slides[1]!.env as Envelope).html).toBe(
      "<p>Costs fell sharply in the third quarter.</p><p>Costs fell. Demand held.</p><p>Tail line, typed.</p>"
    );
  });
});

/* ── A figure line drawn with a sentence taken out reads as its piece (review-1422 B1) ──────────────────────────── */

describe("hand edits: a figure line drawn with a sentence taken out does not cost its neighbours their place", () => {
  // The stray-figure sentence the guard drops. Before the B1 fix, the line it was dropped from (drawn " GW … ", code's
  // unit at its head) read as no piece, tied for the next line's piece through "inside", and both were refused.
  const STRAY = "Margins hit 47.3% in Q9.";
  /** The battery deck's second page written as `body` and drawn; " ok" typed at the end of drawn run k. */
  const typedAt = (body: string, k: number) => {
    const w = batteryWritten();
    (w.slides[1]!.env as Envelope).html = body;
    const deck = rebuildDeck(w, KIT).deck;
    const s = deck.slides[1]!;
    const r = runsOf(s.html)[k]!;
    const now = [...r.was];
    now[now.length - 1] = `${now[now.length - 1]} ok`;
    const out = applyWords(deck, s.id, [{ ...r, now }]);
    return "deck" in out ? (out.deck.slides[1]!.env as Envelope).html : out.refused;
  };

  it("a list of figures, the first with a sentence the guard drops: each saves in its own line", () => {
    const body = `<ul><li>{S2:n1} installed by 2030, stated policies. ${STRAY}</li><li>{S2:n2} installed by 2030</li><li>{S2:n3} installed by 2030</li></ul>`;
    expect(typedAt(body, 2)).toBe(
      `<ul><li>{S2:n1} installed by 2030, stated policies. ${STRAY}</li><li>{S2:n2} installed by 2030 ok</li><li>{S2:n3} installed by 2030</li></ul>`
    );
    expect(typedAt(body, 3)).toBe(
      `<ul><li>{S2:n1} installed by 2030, stated policies. ${STRAY}</li><li>{S2:n2} installed by 2030</li><li>{S2:n3} installed by 2030 ok</li></ul>`
    );
  });

  it("the line that lost a sentence: typed inside, it saves; typed at its end, it is refused, never run into that sentence", () => {
    const body = `<ul><li>{S2:n1} installed by 2030, stated policies. ${STRAY}</li><li>{S2:n2} installed by 2030</li></ul>`;
    const w = batteryWritten();
    (w.slides[1]!.env as Envelope).html = body;
    const deck = rebuildDeck(w, KIT).deck;
    const s = deck.slides[1]!;
    const r = runsOf(s.html)[1]!;
    expect(r.was.at(-1)!.trim()).toBe("GW installed by 2030, stated policies.");
    const at = (now: string) => {
      const out = applyWords(deck, s.id, [{ ...r, now: [...r.was.slice(0, -1), now] }]);
      return "deck" in out ? (out.deck.slides[1]!.env as Envelope).html : out.refused;
    };
    expect(at(r.was.at(-1)!.replace("2030", "2031"))).toBe(
      `<ul><li>{S2:n1} installed by 2031, stated policies. ${STRAY}</li><li>{S2:n2} installed by 2030</li></ul>`
    );
    // As a line drawn without its last sentence and no figure (spliceWords): " ok" would read "okMargins …", a sentence
    // the guard drops whole, and the analyst's words with it.
    expect(at(`${r.was.at(-1)!.trimEnd()} ok`)).toBe("words_unmatched");
  });

  it("a short figure line after a longer one with a sentence the guard drops", () => {
    const body = `<p>{S2:n2} by 2030 in the policy case. ${STRAY}</p><p>{S2:n3} by 2030</p><p>Tail.</p>`;
    expect(typedAt(body, 2)).toBe(
      `<p>{S2:n2} by 2030 in the policy case. ${STRAY}</p><p>{S2:n3} by 2030 ok</p><p>Tail.</p>`
    );
  });

  it("only the code words at a stretch's head are cut: a line's own words never make it read as another", () => {
    // A stored page against a written form that no longer draws it: drawn " GW sharply rose. Costs fell." would read as
    // "rose. Costs fell. Extra here." if any head up to a unit's length could be cut ("GW sharply ").
    const w = batteryWritten();
    (w.slides[1]!.env as Envelope).html =
      "<p>{S2:n1} unrelated words.</p><p>{S2:n2} sharply rose. Costs fell.</p><p>Tail.</p>";
    const deck = rebuildDeck(w, KIT).deck;
    const s = deck.slides[1]!;
    const env =
      "<p>{S2:n1} rose. Costs fell. Extra here.</p><p>{S2:n2} other words.</p><p>Tail.</p>";
    (s.env as Envelope).html = env;
    const r = runsOf(s.html)[2]!;
    expect(r.was.at(-1)!.trim()).toBe("GW sharply rose. Costs fell.");
    const now = [...r.was.slice(0, -1), `${r.was.at(-1)} ok`];
    expect(applyWords(deck, s.id, [{ ...r, now }])).toEqual({ refused: "words_unmatched" });
  });

  it("the same figure line twice, the first with a sentence the guard drops", () => {
    const body = `<p>{S2:n1} by 2030. ${STRAY}</p><p>{S2:n1} by 2030.</p><p>Tail.</p>`;
    expect(typedAt(body, 2)).toBe(
      `<p>{S2:n1} by 2030. ${STRAY}</p><p>{S2:n1} by 2030. ok</p><p>Tail.</p>`
    );
  });
});

describe("hand edits: the page placing a run is the one the editor was shown", () => {
  it("a deck stored drawn by older code is shown with its charts drawn again: typed on that page, it saves", () => {
    // As a deck drawn before a fix would be stored: its chart's words and one line's words as older code drew them.
    const s = deck0.slides.find((x) => x.id === "s_00000013")!;
    const stale: SimpleDeck = {
      ...deck0,
      slides: deck0.slides.map((x) =>
        x.id === s.id
          ? {
              ...x,
              html: x.html
                .replace(/(<text\b[^>]*>)[^<]+/, "$1Older chart words")
                .replace(">US grid access constraint<", ">US grid access<"),
            }
          : x
      ),
    };
    // What the reader is shown (store.ts readShownDeck): the page as code draws it now.
    const shown = withChartsRedrawn(stale, KIT);
    const page = shown.slides.find((x) => x.id === s.id)!;
    expect(page.html).toBe(s.html);
    const r = runsOf(page.html)[1]!;
    expect(r.was).toEqual(["US grid access constraint"]);
    const p = [{ ...r, now: ["US grid access constraint, typed"] }];
    // Placed by the stored page it would not be: that page shows other words there.
    expect(applyWords(stale, s.id, p)).toEqual({ refused: "words_unmatched" });
    const out = applyWords(stale, s.id, p, shown);
    if (!("deck" in out)) throw new Error(out.refused);
    expect(writtenOf(out.deck.slides.find((x) => x.id === s.id)!.env as Envelope)[1]).toBe(
      "US grid access constraint, typed"
    );
  });

  it("words sent in another case than drawn, as the editor moves them onto a page read again: still placed", () => {
    // hand-editor.tsx readsAs evens out case when a page is read again; the words it was typed over go as they were.
    const w = batteryWritten();
    (w.slides[2]!.env as Envelope).html = "<p>Revenue grew in the north.</p><p>Tail line.</p>";
    const deck = rebuildDeck(w, KIT).deck;
    const out = applyWords(deck, deck.slides[2]!.id, [
      { k: 1, was: ["Revenue Grew in the north."], now: ["Revenue Grew in the north-east."] },
    ]);
    if (!("deck" in out)) throw new Error(out.refused);
    expect((out.deck.slides[2]!.env as Envelope).html).toBe(
      "<p>Revenue grew in the north-east.</p><p>Tail line.</p>"
    );
  });

  it("a page of many lines is laid over its written form at once", () => {
    // 400 lines drawn of 401 written (the first one dropped): every place shifts, and the last line still lands. The
    // stored page is built here: the guard would not draw a body this long.
    const lines = Array.from(
      { length: 400 },
      (_, i) => `Line ${i} holds its words, and a few more to read. Then a second sentence.`
    );
    const p = (ls: readonly string[]) => ls.map((l) => `<p>${l}</p>`).join("");
    const d: SimpleDeck = {
      kind: "simpleslides",
      v: 2,
      theme: "classic",
      title: "T",
      css: "",
      slides: [
        { id: "c", html: "", refs: [], charts: [], cover: { sentence: null, date: "x" } },
        {
          id: "s",
          html: `<h1 class="ss-title">Many</h1><main class="ss-body">${p(lines)}</main>`,
          refs: [],
          charts: [],
          env: { title: "Many", html: p(["Margins hit 47.3% in Q9.", ...lines]) },
        },
      ],
    };
    const t0 = performance.now();
    const out = applyWords(d, "s", [
      { k: 400, was: [lines[399]!], now: ["Line 399 holds new words."] },
    ]);
    const ms = performance.now() - t0;
    if (!("deck" in out)) throw new Error(out.refused);
    expect(writtenOf(out.deck.slides[1]!.env as Envelope)[401]).toBe("Line 399 holds new words.");
    // Laid in a band first (each drawn line on its own place or a few after): about 15 ms here, 700 ms without.
    expect(ms).toBeLessThan(250);
  });
});

/* ── No drawn page: own place first, then the one piece; never guessed (review-1379-r3 S2) ───────────────────────── */

describe("hand edits with no drawn page: a line is typed at its own place, else on the one piece with its words", () => {
  /** A page written with these lines and never drawn (its stored slide.html reads no runs): the old rules hold. */
  const plain = (title: string, lines: readonly string[]): SimpleDeck => ({
    kind: "simpleslides",
    v: 2,
    theme: "classic",
    title: "T",
    css: "",
    slides: [
      { id: "c", html: "", refs: [], charts: [], cover: { sentence: null, date: "x" } },
      {
        id: "s",
        html: "",
        refs: [],
        charts: [],
        env: { title, html: lines.map((l) => `<p>${l}</p>`).join("") },
      },
    ],
  });
  const bodyOf = (out: ReturnType<typeof applyWords>) =>
    "deck" in out ? (out.deck.slides[1]!.env as Envelope).html : out.refused;

  it("a line drawn with a sentence taken out, beside a line with its words: typed at its own place", () => {
    // Self-review: an exact piece taken before the own place typed this into the line below (staging: here).
    const d = plain("T", ["Costs fell. Margins hit 47.3%.", "Costs fell."]);
    const p = [{ k: 1, was: ["Costs fell."], now: ["Costs rose."] }];
    expect(bodyOf(applyWords(d, "s", p))).toBe(
      "<p>Costs rose. Margins hit 47.3%.</p><p>Costs fell.</p>"
    );
    const e = plain("T", ["Costs fell. Margins hit 47.3%.", "Costs fell.", "Costs fell."]);
    expect(bodyOf(applyWords(e, "s", p))).toBe(
      "<p>Costs rose. Margins hit 47.3%.</p><p>Costs fell.</p><p>Costs fell.</p>"
    );
  });

  it("away from its place, two pieces that read as it: refused; its own words in one piece only: placed", () => {
    const two = plain("T", ["Intro.", "Costs fell. Margins hit 47.3%.", "Costs fell."]);
    expect(applyWords(two, "s", [{ k: 9, was: ["Costs fell."], now: ["Costs rose."] }])).toEqual({
      refused: "words_unmatched",
    });
    const d = plain("T", ["Costs fell. Demand held.", "Costs rose."]);
    expect(
      bodyOf(applyWords(d, "s", [{ k: 7, was: ["Costs rose."], now: ["Costs rose sharply."] }]))
    ).toBe("<p>Costs fell. Demand held.</p><p>Costs rose sharply.</p>");
  });

  it("the old rules' gap, only here: a cut line's words typed into a neighbour that starts with them", () => {
    // What the drawn page closes (the describe above); a slide is drawn before it is ever saved, so no stored deck
    // reaches this.
    const d = plain("T", ["Alpha one. Beta two.", "Gamma three."]);
    expect(
      bodyOf(applyWords(d, "s", [{ k: 1, was: ["Alpha one."], now: ["Alpha one, typed."] }]))
    ).toBe("<p>Alpha one, typed. Beta two.</p><p>Gamma three.</p>");
  });

  it("punctuation and case: each line goes to the piece that reads as it exactly", () => {
    const d = plain("T", ["Risks.", "Risks!", "risks"]);
    const at = (was: string) =>
      bodyOf(applyWords(d, "s", [{ k: 1, was: [was], now: [`${was} X`] }]));
    expect(at("Risks.")).toBe("<p>Risks. X</p><p>Risks!</p><p>risks</p>");
    expect(at("Risks!")).toBe("<p>Risks.</p><p>Risks! X</p><p>risks</p>");
    expect(at("risks")).toBe("<p>Risks.</p><p>Risks!</p><p>risks X</p>");
  });

  it("a sentence twice in a line, drawn with the middle taken out: the edit lands on the last", () => {
    const d = plain("T", ["Costs fell. Demand held. Costs fell.", "Other."]);
    expect(
      bodyOf(
        applyWords(d, "s", [
          { k: 1, was: ["Costs fell. Costs fell."], now: ["Costs fell. Costs rose."] },
        ])
      )
    ).toBe("<p>Costs fell. Demand held. Costs rose.</p><p>Other.</p>");
  });

  it("words typed on after a save, sent over the words drawn before it: refused, never typed in twice", () => {
    // Staging wrote "Market grows fast now fast". The editor now sends them over the saved words (review-1379-r3 S1).
    const d = plain("Market grows fast", ["Alpha one.", "Beta two."]);
    expect(
      applyWords(d, "s", [{ k: 0, was: ["Market grows"], now: ["Market grows fast now"] }])
    ).toEqual({ refused: "words_unmatched" });
    expect(
      applyWords(d, "s", [{ k: 0, was: ["Market grows fast"], now: ["Market grows fast now"] }])
    ).not.toHaveProperty("refused");
  });
});
