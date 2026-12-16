import { describe, expect, it } from "vitest";
import {
  HAND_SLIDE_TYPE,
  slideTypeOf,
  slideRuns,
  SLIDE_RUN_SKIP_CLASSES,
  type SlideRunsReader,
  fillPictures,
  pictureIdsIn,
  readSimpleDeck,
  simpleDeckEditable,
  simpleSlideDoc,
  slideCss,
} from "./simpleslides.js";

describe("simpleslides page document", () => {
  it("no stylesheet can close its <style> early, however it nests (review of #1137)", () => {
    const doc = simpleSlideDoc(
      { css: "a{color:red}<</style/style><script>x</script>" },
      { html: "<p>Page</p>" }
    );
    expect(doc.match(/<\/style/g)).toHaveLength(1);
    expect(doc).not.toContain("<script");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("<body><p>Page</p></body>");
  });

  it("embeds only the faces a page names; none named, every face; a face it can't read stays", () => {
    const face = (w: string, st = "normal") =>
      `@font-face{font-family:"Geist";font-style:${st};font-weight:${w};src:url(data:font/woff2;base64,AA)}`;
    const css = [
      face("300"),
      face("400"),
      face("400", "italic"),
      face("200 700"),
      ":root{--x:1}",
    ].join("\n");
    const lean = slideCss(css, ["Geist|normal|400"]);
    expect(lean).toContain(face("400"));
    expect(lean).not.toContain(face("300"));
    expect(lean).not.toContain(face("400", "italic"));
    expect(lean).toContain(face("200 700"));
    expect(lean).toContain(":root{--x:1}");
    expect(slideCss(css, undefined)).toBe(css);
    expect(simpleSlideDoc({ css }, { html: "x", faces: ["Geist|normal|400"] })).not.toContain(
      "font-weight:300"
    );
    expect(simpleSlideDoc({ css }, { html: "x" })).toContain("font-weight:300");
    expect(
      readSimpleDeck({
        kind: "simpleslides",
        css: "",
        slides: [{ id: "p1", html: "x", faces: ["a"] }],
      })?.slides[0]?.faces
    ).toEqual(["a"]);
  });

  it("reads a stored deck, and nothing else as one", () => {
    expect(
      readSimpleDeck({ kind: "simpleslides", css: "", slides: [{ id: "p1", html: "x" }] })
    ).toMatchObject({ slides: [{ id: "p1", html: "x", refs: [], charts: [] }] });
    expect(readSimpleDeck({ kind: "other" })).toBeNull();
    expect(readSimpleDeck("<script>")).toBeNull();
  });

  it("reads a deck kept as written (v2): each page's written form and row, the cover's, the plan by id, the kit", () => {
    const sha = "0123456789abcdef".repeat(4);
    const deck = readSimpleDeck({
      kind: "simpleslides",
      v: 2,
      css: "",
      title: "T",
      slides: [
        {
          id: "s_00000001",
          html: "c",
          cover: { sentence: "A {A1:n1} rise.", date: "17 November 2026" },
        },
        {
          id: "s_00000002",
          html: "p",
          env: {
            label: "L",
            title: "Up {A1:n1}",
            html: "<p>x</p>",
            charts: [],
            facts: [],
            extra: 1,
          },
          row: { title: "Up", settled: "Up", sources: ["A1", 3] },
          by: "hand",
          typed: ["40%"],
          mark: { filingId: "f1", line: "Shorter title.", beforeVersion: 3 },
        },
      ],
      plan: {
        v: 2,
        rows: { s_00000002: { job: "j", claim: "c", refs: ["A1:n1"], example: "e", exhibit: "x" } },
      },
      kit: { sha },
    })!;
    expect(deck.v).toBe(2);
    expect(deck.kit).toEqual({ sha });
    expect(deck.slides[0]!.cover).toEqual({
      sentence: "A {A1:n1} rise.",
      date: "17 November 2026",
    });
    expect(deck.slides[1]).toMatchObject({
      env: { label: "L", title: "Up {A1:n1}", html: "<p>x</p>" },
      row: { title: "Up", settled: "Up", sources: ["A1"] },
      by: "hand",
      typed: ["40%"],
      mark: { filingId: "f1", line: "Shorter title.", beforeVersion: 3 },
    });
    expect(deck.slides[1]!.env).not.toHaveProperty("extra");
    expect(deck.plan).toEqual({
      v: 2,
      rows: { s_00000002: { job: "j", claim: "c", refs: ["A1:n1"], example: "e", exhibit: "x" } },
    });
    expect(simpleDeckEditable(deck)).toBe(true);
    // A page without its written form, a cover without its own, or no kit: read only.
    expect(simpleDeckEditable({ ...deck, kit: undefined })).toBe(false);
    expect(
      simpleDeckEditable({
        ...deck,
        slides: [deck.slides[0]!, { ...deck.slides[1]!, env: undefined }],
      })
    ).toBe(false);
    expect(
      simpleDeckEditable({
        ...deck,
        slides: [{ ...deck.slides[0]!, cover: undefined }, deck.slides[1]!],
      })
    ).toBe(false);
    expect(simpleDeckEditable({ ...deck, v: 1 })).toBe(false);
  });

  it("Wave 1: a plan row keeps its type and chart kind; one it does not know is dropped; an old row still reads", () => {
    const row = { job: "j", claim: "c", refs: [], example: "e", exhibit: "x" };
    const deck = readSimpleDeck({
      kind: "simpleslides",
      v: 2,
      css: "",
      title: "T",
      slides: [
        { id: "s_00000001", html: "c", cover: { sentence: null, date: "4 December 2026" } },
        { id: "s_00000002", html: "p" },
        { id: "s_00000003", html: "p" },
        { id: "s_00000004", html: "p" },
        { id: "s_00000005", html: "p" },
        { id: "s_00000006", html: "s", end: "sources" },
      ],
      plan: {
        v: 2,
        rows: {
          s_00000002: { ...row, type: "key_figures", chart: "column" },
          s_00000003: { ...row, type: "slide-ish", chart: "pie" },
          s_00000004: row,
        },
      },
    })!;
    const rows = (deck.plan as { rows: Record<string, unknown> }).rows;
    expect(rows.s_00000002).toEqual({ ...row, type: "key_figures", chart: "column" });
    expect(rows.s_00000003).toEqual(row);
    expect(rows.s_00000004).toEqual(row);
    const typeOf = (i: number) => slideTypeOf(deck, deck.slides[i]!);
    // The cover and the Sources pages are code's; a page's type is its row's; a page with no row was added by hand.
    expect([0, 1, 2, 3, 4, 5].map(typeOf)).toEqual([
      "cover",
      "key_figures",
      undefined,
      undefined,
      HAND_SLIDE_TYPE,
      "sources",
    ]);
    // A v1 deck's plan is by position.
    const v1 = readSimpleDeck({
      kind: "simpleslides",
      v: 1,
      css: "",
      title: "T",
      slides: [
        { id: "p1", html: "c" },
        { id: "p2", html: "p" },
      ],
      plan: { v: 1, rows: [{ ...row, type: "hero" }] },
    })!;
    expect(slideTypeOf(v1, v1.slides[1]!)).toBe("hero");
  });
});

describe("simpleslides pictures (23 Nov)", () => {
  const sha = "ab".repeat(32);
  const src = "data:image/jpeg;base64,/9j/AAAA";
  const base = {
    kind: "simpleslides",
    v: 2,
    css: "",
    title: "T",
    slides: [{ id: "s_1", html: "x", cover: { sentence: null, date: "d", picture: "p_0000aaaa" } }],
  };

  it("reads a deck's pictures: ids, types and sizes checked, a src kept only as a data: image of our two types", () => {
    const deck = readSimpleDeck({
      ...base,
      pictures: {
        p_0000aaaa: { sha, mime: "image/jpeg", w: 10, h: 5, by: "moe", alt: "A", src },
        p_0000bbbb: {
          sha,
          mime: "image/png",
          w: 10,
          h: 5,
          by: "hand",
          alt: "B",
          src: "https://x/y.png",
        },
        p_bad: { sha, mime: "image/png", w: 1, h: 1, by: "hand", alt: "" },
        p_0000cccc: { sha, mime: "image/svg+xml", w: 1, h: 1, by: "hand", alt: "" },
      },
    });
    expect(Object.keys(deck!.pictures!)).toEqual(["p_0000aaaa", "p_0000bbbb"]);
    expect(deck!.pictures!.p_0000aaaa!.src).toBe(src);
    expect(deck!.pictures!.p_0000bbbb!.src).toBeUndefined();
    expect(deck!.slides[0]!.cover!.picture).toBe("p_0000aaaa");
  });

  it("fills only code's empty slots, only with a checked data: URI, its alt escaped", () => {
    const pictures = {
      p_0000aaaa: {
        sha,
        mime: "image/jpeg" as const,
        w: 1,
        h: 1,
        by: "moe" as const,
        alt: 'a "b" <c>',
        src,
      },
      p_0000bbbb: {
        sha,
        mime: "image/jpeg" as const,
        w: 1,
        h: 1,
        by: "moe" as const,
        alt: "",
        src: "javascript:x",
      },
    };
    const html =
      '<figure class="ss-picture" data-picture="p_0000aaaa"></figure>' +
      '<figure class="ss-picture" data-picture="p_0000bbbb"></figure>' +
      '<figure class="ss-picture" data-picture="p_0000cccc"></figure>';
    const doc = simpleSlideDoc({ css: "", pictures }, { html });
    expect(doc.match(/<img/g)).toHaveLength(1);
    expect(doc).toContain(
      `<img class="ss-picture-img" src="${src}" alt="a &quot;b&quot; &lt;c&gt;">`
    );
    expect(doc).toContain("img-src data:;");
    expect(pictureIdsIn(html)).toEqual(["p_0000aaaa", "p_0000bbbb", "p_0000cccc"]);
    expect(fillPictures(html, undefined)).toBe(html);
  });
});

/* ── slideRuns: inline emphasis read through (25 Nov) ────────────────────────────────────────── */

type T = { tag?: string; cls?: string; fig?: string; chart?: string; text?: string; kids?: T[] };
const el = (tag: string, kids: (T | string)[], o: Omit<T, "tag" | "kids"> = {}): T => ({
  tag,
  ...o,
  kids: kids.map((k) => (typeof k === "string" ? { text: k } : k)),
});
const treeReader: SlideRunsReader<T> = {
  kids: (n) => n.kids ?? [],
  text: (n) => n.text ?? null,
  attr: (n, name) =>
    n.tag === undefined
      ? null
      : name === "data-fig"
        ? (n.fig ?? null)
        : name === "data-chart"
          ? (n.chart ?? null)
          : null,
  cls: (n) => n.cls ?? "",
  tag: (n) => n.tag ?? null,
};

describe("slideRuns: bold and italic inside a line are one run", () => {
  it("a title with a bold clause is one run, the full stop after it included", () => {
    const title = el("h1", [
      "NBC's host-led show fits Analysis, with ",
      el("b", ["creator-led status still open"]),
      ".",
    ]);
    const runs = slideRuns([title, null], treeReader);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.segs).toEqual([
      "NBC's host-led show fits Analysis, with creator-led status still open.",
    ]);
    // One run whose words span the three text nodes; its parent is the title, not the <b>.
    expect(runs[0]!.nodes.map((n) => ("seg" in n ? n.seg : -1))).toEqual([0, 0, 0]);
    expect(runs[0]!.parent).toBe(title);
  });

  it("every inline emphasis the guard allows reads through; a block, a plain span and a chart still break", () => {
    for (const tag of ["b", "strong", "em", "i", "small", "sup", "sub"]) {
      const runs = slideRuns([el("p", ["a ", el(tag, ["b"]), " c"])], treeReader);
      expect(
        runs.map((r) => r.segs),
        tag
      ).toEqual([["a b c"]]);
    }
    const body = el("main", [
      el("p", [el("strong", ["Clause:"]), " follow-on"]),
      el("div", ["kicker"], { cls: "ss-kicker" }),
      el("p", ["a ", el("span", ["chip"], { cls: "ss-chip" }), " b"]),
      el("div", [], { chart: "c1" }),
    ]);
    expect(slideRuns([body], treeReader).map((r) => r.segs)).toEqual([
      ["Clause: follow-on"],
      ["kicker"],
      ["a "],
      ["chip"],
      [" b"],
    ]);
  });

  it("a drawn shape (a harvey ball, a disc) is no words: it never splits a run, and keeps one space across it", () => {
    const ball = (q: number) => el("span", [], { cls: `ss-ball ss-ball-${q}` });
    const body = el("main", [
      el("p", [ball(2), " Leading words."]),
      el("p", ["Grants are ", ball(3), " good across the board."]),
      el("p", ["A disc ", el("span", [], { cls: "ss-circle" }), " in line."]),
    ]);
    expect(slideRuns([body], treeReader).map((r) => r.segs)).toEqual([
      [" Leading words."],
      ["Grants are good across the board."],
      ["A disc in line."],
    ]);
    // A ball beside an icon in one run: both passed over, one space kept.
    const icon = el("span", [], { cls: "ss-icon ss-icon-truck" });
    const both = el("main", [el("p", ["Road ", icon, " ", ball(1), " freight grew."])]);
    expect(slideRuns([both], treeReader).map((r) => r.segs.join(""))).toEqual([
      "Road freight grew.",
    ]);
  });

  it("a figure inside the bold part is still a figure: a break between stretches, locked", () => {
    const p = el("p", [
      "Costs ",
      el("b", [
        "fell ",
        el("span", ["12%"], { cls: "fig", fig: "A1:n2" }),
        el("span", [" GW"], { cls: "ss-unit" }),
        " a year",
      ]),
      ".",
    ]);
    const [run] = slideRuns([p], treeReader);
    expect(run!.segs).toEqual(["Costs fell ", " a year."]);
    expect(run!.figs).toEqual(["12%"]);
    expect(run!.nodes.filter((n) => "fig" in n)).toHaveLength(2);
    expect(run!.parent).toBe(p);
  });
});

/* ── slideRuns: spans that are no words (W2-B icons) ─────────────────────────────────────────── */

describe("slideRuns: a span that is no words is passed over, one space kept around it", () => {
  const icon = () => el("span", [el("svg", [])], { cls: "ss-icon ss-icon-truck" });
  it("lists the icon's class", () => {
    expect(SLIDE_RUN_SKIP_CLASSES).toContain("ss-icon");
  });

  it("a figure or table line (W3-B, code's words) is no run, and never splits the words around it", () => {
    expect(SLIDE_RUN_SKIP_CLASSES).toContain("ss-fig-n");
    const line = el("p", [el("span", ["Table 1"], { cls: "ss-fig-n" })], { cls: "ss-figlabel" });
    expect(slideRuns([line], treeReader)).toEqual([]);
    const [run] = slideRuns(
      [el("p", ["See ", el("span", ["Figure 2"], { cls: "ss-fig-n" }), " below."])],
      treeReader
    );
    expect(run!.segs).toEqual(["See below."]);
  });

  it("an icon inside the words: one space between them, and the node says what it leaves out", () => {
    const [run] = slideRuns([el("p", ["Road ", icon(), " freight grew."])], treeReader);
    expect(run!.segs).toEqual(["Road freight grew."]);
    expect(run!.nodes.map((n) => ("seg" in n ? (n.cut ?? 0) : -1))).toEqual([0, 1]);
    // Through emphasis, and with two icons in a row, the same.
    const [b] = slideRuns(
      [el("p", ["Road ", icon(), icon(), el("b", ["  freight"]), " grew."])],
      treeReader
    );
    expect(b!.segs).toEqual(["Road freight grew."]);
    // A line break in the source between the icon and the words is left out with the space.
    const [n] = slideRuns(
      [el("p", ["Road ", icon(), "\n", el("b", [" freight"]), " grew."])],
      treeReader
    );
    expect(n!.segs).toEqual(["Road freight grew."]);
  });

  it("an icon ending a block cuts nothing in the next run", () => {
    const runs = slideRuns(
      [el("div", [el("h3", ["Road ", icon()]), " Trucks move."], { cls: "ss-card" })],
      treeReader
    );
    expect(runs.map((r) => r.segs)).toEqual([["Road "], [" Trucks move."]]);
    expect(runs[1]!.nodes.some((n) => "cut" in n)).toBe(false);
  });

  it("an icon at the start or with no space beside it leaves the words as written", () => {
    const at = (kids: (T | string)[]) => slideRuns([el("p", kids)], treeReader)[0]!;
    expect(at([icon(), " Sea freight fell."]).segs).toEqual([" Sea freight fell."]);
    expect(at(["Road", icon(), " freight"]).segs).toEqual(["Road freight"]);
    expect(at(["Road ", icon(), "freight"]).segs).toEqual(["Road freight"]);
    expect(at(["Road ", icon()]).segs).toEqual(["Road "]);
    expect(at(["Road ", icon(), " freight"]).nodes.every((n) => !("cut" in n) || n.cut)).toBe(true);
  });
});
