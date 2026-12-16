/**
 * W2-B: icons on a simpleslides page. The written token survives the sanitiser and is drawn as inline SVG; a name off
 * the list is dropped with a hint; the writer's rules (items of a set, every item or none, bar rows of at most 8 bars)
 * are kept by code (an icon out of place is taken out), each with a hint; the body's measure gives an icon its fixed box; the written and the drawn page read the same runs; the
 * renderer's icon item is read; and the deck's .pptx draws every icon as a PNG picture at ICON_SCALE times its box.
 * Stub renderer: no browser, no network.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { parseDocument } from "htmlparser2";
import { Element, type ChildNode } from "domhandler";
import { slideRuns, type DrawnPage, type SimpleEnvelope } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { assemblePage, fitOf, type Envelope } from "../assemble.js";
import { rebuildDeck } from "../deck.js";
import { applyWords } from "../hand.js";
import { runsOf } from "./fixtures/runs.js";
import { deckPptx } from "../export-pptx.js";
import { ICON_PX, ICON_SCALE, SIMPLE_ICONS, iconBody, iconPngs, iconSvg } from "../icons.js";
import { batteryWritten, envOf, KIT } from "./fixtures/deck-v2.js";
import { checkLines } from "../words.js";

const MARKET =
  "The German pod market reached €1.9 billion in 2025, up from €1.5 billion in 2020. Private label held 21% of sales in 2025.";

const facts = () =>
  readFacts({
    title: "Coffee pods, Germany",
    sources: [{ id: "A1", title: "The market", text: MARKET, publisher: "Euromonitor" }],
  });

const page = (env: Partial<Envelope>) =>
  assemblePage(
    { title: "Pods are a growing market", label: "Market size", html: "", ...env },
    { facts: facts(), palette: paletteOf("classic"), rowTitle: "The market", sources: ["A1"] }
  );

const card = (icon: string | null, kicker: string) =>
  `<div class="ss-card">${icon ? `<span class="ss-icon ss-icon-${icon}"></span>` : ""}<p class="ss-kicker">${kicker}</p><p><b>One clause.</b></p></div>`;

describe("icons (W2-B)", () => {
  it("lists about 60 Lucide icons, each one drawable", () => {
    expect(SIMPLE_ICONS.length).toBeGreaterThanOrEqual(55);
    expect(SIMPLE_ICONS.length).toBeLessThanOrEqual(65);
    for (const n of SIMPLE_ICONS)
      expect(iconBody(n), n).toMatch(/^<(path|circle|rect|line|polyline|ellipse|polygon)\b/);
    expect(iconSvg("not-an-icon")).toBeNull();
  });

  it("keeps the token through the sanitiser and draws it as inline SVG, in the page's colour", () => {
    const out = page({
      html: `<div class="ss-grid-2">${card("truck", "Road")}${card("ship", "Sea")}</div>`,
    });
    expect(out.body).toContain(
      '<span class="ss-icon ss-icon-truck" style="display:inline-block;vertical-align:middle;line-height:0"><svg class="ss-icon-svg"'
    );
    expect(out.body).toContain("ss-icon-ship");
    expect(out.body).toContain('stroke="currentColor"');
    expect(out.body).not.toContain("data-icon");
    expect(out.failures.filter((f) => /icon/i.test(f.text))).toEqual([]);
  });

  it("a name off the list is taken out (no broken picture) and the reviewer hears of it", () => {
    const out = page({
      html: `<div class="ss-grid-2">${card("unicorn", "A")}${card(null, "B")}</div>`,
    });
    expect(out.body).not.toContain("ss-icon");
    expect(
      out.failures.some((f) => f.soft === "hint" && /"ss-icon-unicorn" is not an icon/.test(f.text))
    ).toBe(true);
    // The class as written; a span with no name at all is said so.
    const hints = (html: string) =>
      page({ html: `<div class="ss-grid-2">${html}</div>` }).failures.map((f) => f.text);
    expect(hints(card("TRUCK", "A") + card("ship", "B")).join()).toMatch(
      /"ss-icon-TRUCK" is not an icon/
    );
    expect(
      hints(`<div class="ss-card"><span class="ss-icon"></span><p>A</p></div>${card("ship", "B")}`)
    ).toContain(checkLines().icon_unnamed);
  });

  it("every item or none, and only on items of a set: code takes out the icons out of place, with a hint", () => {
    const icons = (html: string) => (html.match(/<svg class="ss-icon-svg"/g) ?? []).length;
    const some = page({
      html: `<div class="ss-grid-2">${card("truck", "A")}${card(null, "B")}</div>`,
    });
    expect(some.failures.filter((f) => /Some items/.test(f.text))).toHaveLength(1);
    expect(some.failures.find((f) => /Some items/.test(f.text))!.soft).toBe("hint");
    expect(icons(some.body)).toBe(0);
    // Only the mixed set loses its icons: a whole set beside it keeps theirs.
    const two = page({
      html:
        `<div class="ss-grid-2">${card("truck", "A")}${card(null, "B")}</div>` +
        `<div class="ss-grid-2">${card("ship", "C")}${card("plane", "D")}</div>`,
    });
    expect(icons(two.body)).toBe(2);
    expect(two.body).toContain("ss-icon-ship");
    expect(two.body).not.toContain("ss-icon-truck");
    // A paragraph that was only the icon goes with it.
    expect(
      page({ html: `<p><span class="ss-icon ss-icon-truck"></span></p><p>Words.</p>` }).body
    ).not.toContain("<p></p>");
    for (const html of [
      `<p><span class="ss-icon ss-icon-truck"></span> Trucks.</p>`,
      `<div class="ss-tile"><span class="ss-icon ss-icon-truck"></span><p>T</p></div>`,
      `<table><tr><td><span class="ss-icon ss-icon-truck"></span> a</td></tr></table>`,
      `<div class="ss-hero"><span class="ss-icon ss-icon-truck"></span><p>H</p></div>`,
    ]) {
      const out = page({ html });
      expect(out.failures.some((f) => f.soft === "hint" && /outside a card/.test(f.text))).toBe(
        true
      );
      expect(icons(out.body)).toBe(0);
      expect(out.body).not.toContain("ss-icon");
    }
    const steps = page({
      html:
        '<ol class="ss-points"><li><span class="ss-icon ss-icon-search"></span><h3>Find</h3></li>' +
        '<li><span class="ss-icon ss-icon-rocket"></span><h3>Launch</h3></li></ol>',
    });
    expect(steps.failures.filter((f) => /icon/i.test(f.text))).toEqual([]);
    expect(icons(steps.body)).toBe(2);
  });

  it("a set of one is not a set: an icon on a card with no other item beside it is taken out, with a hint (review-1392)", () => {
    const icons = (html: string) => (html.match(/<svg class="ss-icon-svg"/g) ?? []).length;
    // A summary's lone "The ask" card in its strip, beside columns that are not items.
    const ask = page({
      html:
        `<div class="ss-grid-2"><div class="ss-col"><p class="ss-kicker">What is true</p></div><div class="ss-col"><p class="ss-kicker">What holds us back</p></div></div>` +
        `<div class="ss-strip">${card("banknote", "The ask")}</div>`,
    });
    expect(ask.failures.filter((f) => f.text === checkLines().icon_alone)).toHaveLength(1);
    expect(ask.failures.find((f) => f.text === checkLines().icon_alone)!.soft).toBe("hint");
    expect(icons(ask.body)).toBe(0);
    expect(ask.body).toContain("The ask");
    // Two cards side by side are a set: theirs stay, with no hint.
    const pair = page({
      html: `<div class="ss-grid-2">${card("ship", "A")}${card("plane", "B")}</div>`,
    });
    expect(pair.failures.filter((f) => /icon/i.test(f.text))).toEqual([]);
    expect(icons(pair.body)).toBe(2);
  });

  it("icon classes on a card or an item keep its words, with a hint (only an empty span is a token)", () => {
    const out = page({
      html:
        '<div class="ss-grid-2"><div class="ss-card ss-icon ss-icon-truck"><p class="ss-kicker">Road</p><p><b>One clause.</b></p></div>' +
        card(null, "Sea") +
        "</div>",
    });
    expect(out.body).toContain('<div class="ss-card"><p class="ss-kicker">Road</p>');
    expect(out.body).not.toContain("ss-icon");
    expect(out.failures.some((f) => f.soft === "hint" && /its own empty span/.test(f.text))).toBe(
      true
    );
  });

  it("measures an icon as a fixed box on its line", () => {
    const doc = (html: string) => {
      const d = parseDocument(html, { decodeEntities: true });
      return d;
    };
    const palette = paletteOf("classic");
    const without = fitOf(doc('<div class="ss-card"><p>Words.</p></div>'), palette);
    const withIcon = fitOf(
      doc('<div class="ss-card"><span class="ss-icon ss-icon-truck"></span><p>Words.</p></div>'),
      palette
    );
    // The icon's line, and the card's gap under it (as the browser lays it out: fit.chromium).
    expect(withIcon.height - without.height).toBe(ICON_PX + 8);
  });

  it("the written token and the drawn icon split the words the same way (hand edits line up)", () => {
    // Two cards: a set (a card alone is none, and code takes its icon out).
    const sea = `<div class="ss-card"><p><span class="ss-icon ss-icon-ship"></span> Sea.</p></div>`;
    const html = `<div class="ss-card"><p><span class="ss-icon ss-icon-truck"></span> Road freight <b>grew</b> fast.</p></div>${sea}`;
    const out = page({ html });
    const reader = {
      kids: (n: ChildNode) => ("children" in n ? (n.children as ChildNode[]) : []),
      text: (n: ChildNode) => (n.type === "text" ? (n as unknown as { data: string }).data : null),
      attr: (n: ChildNode, a: string) => (n instanceof Element ? (n.attribs[a] ?? null) : null),
      cls: (n: ChildNode) => (n instanceof Element ? (n.attribs.class ?? "") : ""),
      tag: (n: ChildNode) => (n instanceof Element ? n.name : null),
    };
    const runs = (h: string) =>
      slideRuns([parseDocument(h) as unknown as ChildNode], reader).map((r) =>
        r.segs.join("|").trim()
      );
    expect(runs(out.body)).toEqual(runs(html));
    expect(runs(html)).toEqual(["Road freight grew fast.", "Sea."]);
    // An icon inside the words: one space between them on both forms, never two.
    const mid = `<div class="ss-card"><p>Road <span class="ss-icon ss-icon-truck"></span> freight <b>grew</b>.</p></div>${sea}`;
    expect(runs(page({ html: mid }).body)).toEqual(runs(mid));
    expect(runs(mid)).toEqual(["Road freight grew.", "Sea."]);
  });

  it("bar rows carry an icon beside each label; a wrong list draws none, with a hint", () => {
    const f = facts();
    const refs = [...f.figures.values()].filter((x) => /€/.test(x.written)).map((x) => x.key);
    const chart = (icons: unknown) => ({
      id: "c1",
      w: 600,
      h: 240,
      type: "bar_ranked",
      title: "Market",
      items: refs.map((r, i) => ({ label: i ? "2020" : "2025", value: { ref: r } })),
      ...(icons === undefined ? {} : { icons }),
    });
    const draw = (icons: unknown) =>
      assemblePage(
        {
          title: "Pods",
          label: "Size",
          html: '<div data-chart="c1" style="height:240px"></div>',
          charts: [chart(icons)],
        },
        { facts: f, palette: paletteOf("classic"), rowTitle: "Pods", sources: ["A1"] }
      );
    const plain = draw(undefined);
    const iconed = draw(["coins", "wallet"]);
    expect(plain.body).not.toContain("ss-icon");
    expect(iconed.body.match(/<svg class="ss-icon-svg"/g)).toHaveLength(2);
    expect(iconed.chartData?.c1?.view?.kind).toBe("bars");
    const short = draw(["coins"]);
    expect(short.body).not.toContain("ss-icon-svg");
    expect(
      short.failures.some(
        (x) => x.soft === "hint" && /icons are not drawn: 1 icons for 2 bars/.test(x.text)
      )
    ).toBe(true);
  });

  it("reads the renderer's icon item, and leaves a malformed one off its page (never the page's layout)", () => {
    const base = { ground: "rgb(255, 255, 255)", groundGradient: null, cover: false, dark: false };
    const icon = {
      k: "icon",
      name: "truck",
      box: { x: 10, y: 10, w: 28, h: 28 },
      color: "rgb(1, 2, 3)",
      stroke: 1.75,
    };
    expect(readDrawnPage({ ...base, items: [icon] })?.items).toEqual([icon]);
    const text = { k: "rule", box: { x: 0, y: 0, w: 10, h: 1 }, color: "rgb(1, 2, 3)" };
    const kept = readDrawnPage({
      ...base,
      items: [
        { ...icon, color: "red" },
        { ...icon, stroke: 99 },
      ],
    });
    expect(kept?.items).toEqual([]);
    expect(readDrawnPage({ ...base, items: [icon, { ...text, k: "nonsense" }] })).toBeNull();
  });

  it("renders a PNG at ICON_SCALE times its box", async () => {
    const pngs = await iconPngs([{ name: "truck", color: "112233", px: 28 }]);
    const png = [...pngs.values()][0]!;
    expect(png.readUInt32BE(16)).toBe(28 * ICON_SCALE);
    expect(png.readUInt32BE(20)).toBe(28 * ICON_SCALE);
  });
});

/* ── The .pptx ─────────────────────────────────────────────────────── */

/** The battery deck with a page of pillars with icons, from its slide 9. */
function iconDeck() {
  const p9 = envOf({
    sources: ["S6", "S7", "S8"],
    env: {
      label: "Deployment bottleneck",
      title: "Interconnection is the <em>binding constraint</em>.",
      html:
        '<div class="ss-grid-2">' +
        '<div class="ss-card"><span class="ss-icon ss-icon-clock"></span><p class="ss-kicker">Slower</p><p><b>Connection times rose {70%} in a decade.</b></p></div>' +
        '<div class="ss-card"><span class="ss-icon ss-icon-trending-down"></span><p class="ss-kicker">Weak signal</p><p><b>About {80%} of requests are withdrawn.</b></p></div>' +
        "</div>",
    },
  });
  const written = batteryWritten({
    pages: 2,
    extra: [{ id: "s_00000099", env: p9 as SimpleEnvelope, sources: ["S6", "S7", "S8"] }],
  });
  return rebuildDeck(written, KIT).deck;
}

/** The battery deck with one more page, written as `html`. */
function iconPage(html: string) {
  const p9 = envOf({ sources: ["S6"], env: { label: "Modes", title: "Freight moves", html } });
  const written = batteryWritten({
    pages: 2,
    extra: [{ id: "s_00000099", env: p9 as SimpleEnvelope, sources: ["S6"] }],
  });
  return rebuildDeck(written, KIT).deck;
}

/** Each picture on a slide: its media part and its size (EMU). */
function picturesOf(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const out: { slide: string; media: string; cx: number; cy: number; png: Uint8Array }[] = [];
  for (const k of Object.keys(files).filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x))) {
    const xml = strFromU8(files[k]!);
    const rels = strFromU8(files[k.replace("slides/", "slides/_rels/") + ".rels"]!);
    for (const m of xml.matchAll(
      /<p:pic>[\s\S]*?r:embed="(rId\d+)"[\s\S]*?<a:ext cx="(\d+)" cy="(\d+)"/g
    )) {
      const target = new RegExp(`Id="${m[1]}"[^>]*Target="\\.\\./media/([^"]+)"`).exec(rels)?.[1];
      if (!target) continue;
      out.push({
        slide: k,
        media: target,
        cx: Number(m[2]),
        cy: Number(m[3]),
        png: files[`ppt/media/${target}`]!,
      });
    }
  }
  return out;
}

const EMU_PER_PX = 914400 / 96;
const pngW = (b: Uint8Array) => Buffer.from(b).readUInt32BE(16);

describe("icons kept through hand editing (W2-B)", () => {
  it("words typed beside an icon go where they were; the icon stays in the written form and is drawn again", () => {
    const deck = iconDeck();
    const slide = deck.slides.find((x) => x.id === "s_00000099")!;
    const run = runsOf(slide.html).find((r) => r.was.join("") === "Slower")!;
    expect(run).toBeDefined();
    const typed = applyWords(deck, slide.id, [{ ...run, now: ["Much slower"] }]);
    if (!("deck" in typed)) throw new Error(`refused: ${typed.refused}`);
    const env = typed.deck.slides.find((x) => x.id === slide.id)!.env!;
    expect(env.html).toContain(
      '<span class="ss-icon ss-icon-clock"></span><p class="ss-kicker">Much slower</p>'
    );
    const again = rebuildDeck(typed.deck, KIT).deck.slides.find((x) => x.id === slide.id)!;
    expect(again.html).toContain("Much slower");
    expect(again.html.match(/<svg class="ss-icon-svg"/g)).toHaveLength(2);
  });

  it("words typed around an icon in the middle of a run land, and the space by the icon stays", () => {
    const deck = iconPage(
      '<div class="ss-grid-2"><div class="ss-card"><p>Road <span class="ss-icon ss-icon-truck"></span> freight grew.</p></div>' +
        '<div class="ss-card"><p><span class="ss-icon ss-icon-ship"></span> Sea freight fell.</p></div></div>'
    );
    const slide = deck.slides.find((x) => x.id === "s_00000099")!;
    const run = runsOf(slide.html).find((r) => r.was.join("") === "Road freight grew.")!;
    expect(run).toBeDefined();
    for (const [now, html] of [
      [
        "Road freight grew a lot.",
        '<p>Road <span class="ss-icon ss-icon-truck"></span> freight grew a lot.</p>',
      ],
      [
        "Heavy road freight grew.",
        '<p>Heavy road <span class="ss-icon ss-icon-truck"></span> freight grew.</p>',
      ],
    ] as const) {
      const typed = applyWords(deck, slide.id, [{ ...run, now: [now] }]);
      if (!("deck" in typed)) throw new Error(`refused: ${typed.refused}`);
      expect(typed.deck.slides.find((x) => x.id === slide.id)!.env!.html).toContain(html);
    }
  });
});

describe("icons in the deck's .pptx (W2-B)", () => {
  it("draws each icon the renderer reports as a PNG picture at ICON_SCALE times its box", async () => {
    const deck = iconDeck();
    const boxes = [
      { x: 64, y: 200, w: 28, h: 28 },
      { x: 660, y: 200, w: 21, h: 21 },
    ];
    const layout = async (d: { slides: { html: string }[] }): Promise<DrawnPage[]> =>
      d.slides.map((s) => ({
        ground: "rgb(255, 255, 255)",
        groundGradient: null,
        cover: s.html.includes("ss-cover"),
        dark: false,
        items: s.html.includes("ss-icon-clock")
          ? [
              { k: "icon", name: "clock", box: boxes[0]!, color: "rgb(17, 17, 17)", stroke: 1.75 },
              {
                k: "icon",
                name: "trending-down",
                box: boxes[1]!,
                color: "rgb(17, 17, 17)",
                stroke: 1.75,
              },
              {
                k: "icon",
                name: "unicorn",
                box: boxes[0]!,
                color: "rgb(17, 17, 17)",
                stroke: 1.75,
              },
            ]
          : [],
      }));
    const pics = picturesOf(await deckPptx(deck, { layout, kit: KIT }));
    expect(pics).toHaveLength(2);
    for (const [i, p] of pics.entries()) {
      expect(p.media).toMatch(/\.png$/);
      expect(pngW(p.png)).toBe(boxes[i]!.w * ICON_SCALE);
      expect(Math.abs(p.cx - boxes[i]!.w * EMU_PER_PX)).toBeLessThan(EMU_PER_PX);
    }
  });

  it("with no layout from the renderer, an icon on its own line is still a PNG picture at ICON_SCALE times its box", async () => {
    const pics = picturesOf(
      await deckPptx(iconDeck(), { layout: async () => null, render: async () => null, kit: KIT })
    );
    expect(pics).toHaveLength(2);
    for (const p of pics) {
      expect(pngW(p.png)).toBe(ICON_PX * ICON_SCALE);
      expect(Math.abs(p.cx - ICON_PX * EMU_PER_PX)).toBeLessThan(EMU_PER_PX);
    }
  });

  it("with no layout from the renderer, every icon the page draws is a picture: steps, list items, words an icon starts", async () => {
    const steps = (inner: (n: string) => string) =>
      `<ol class="ss-points">${["truck", "ship", "plane"].map((n) => `<li>${inner(n)}</li>`).join("")}</ol>`;
    const icon = (n: string) => `<span class="ss-icon ss-icon-${n}"></span>`;
    const bodies = [
      // The writer's process form: an icon over each step's heading.
      steps((n) => `${icon(n)}<h3>Step</h3><p>What happens.</p>`),
      // An icon beside an item's words, and inside its paragraph.
      steps((n) => `${icon(n)} Road freight grew fast.`),
      steps((n) => `<p>${icon(n)} <b>Road</b> freight grew.</p>`),
      `<ul>${["truck", "ship"].map((n) => `<li>${icon(n)} Words</li>`).join("")}</ul>`,
      // A card's kicker an icon starts.
      `<div class="ss-grid-3">${["truck", "ship", "plane"].map((n) => `<div class="ss-card"><p class="ss-kicker">${icon(n)} Mode</p><p>x</p></div>`).join("")}</div>`,
    ];
    for (const html of bodies) {
      const deck = iconPage(html);
      const s = deck.slides.find((x) => x.id === "s_00000099")!;
      const svgs = (s.html.match(/<svg class="ss-icon-svg"/g) ?? []).length;
      expect(svgs).toBeGreaterThan(0);
      const pics = picturesOf(
        await deckPptx(deck, { layout: async () => null, render: async () => null, kit: KIT })
      );
      expect(pics).toHaveLength(svgs);
      for (const p of pics) expect(pngW(p.png)).toBe(ICON_PX * ICON_SCALE);
    }
  });

  it("a deck with no icons asks the renderer for none and draws no picture", async () => {
    const deck = rebuildDeck(batteryWritten({ pages: 2 }), KIT).deck;
    const pics = picturesOf(
      await deckPptx(deck, { layout: async () => null, render: async () => null, kit: KIT })
    );
    expect(pics).toHaveLength(0);
  });
});
