/**
 * Measuring a drawn page for editing on the slide (measure.ts).
 *   - boxesOf: a page's dump read into runs with the shared slideRuns, so each box carries the run place (`k`) and the
 *     words the API accepts. Runs everywhere, browser or not.
 *   - The renderer's measure on a real Chromium (skipped, with a note, where none is found): a fixture page whose boxes
 *     are set in px by its stylesheet, a body drawn smaller, and the proof that measuring runs no script and changes
 *     nothing in the page.
 */
import { afterAll, describe, expect, it } from "vitest";
import { chromium } from "playwright-core";
import { simpleSlideDoc } from "@simplesurface/shared";
import {
  DUMP_PAGE,
  boxesOf,
  mergeLines,
  type DumpNode,
  type DumpStyle,
  type PageDump,
} from "../measure.js";
import { Renderer, findChromium } from "../render.js";

const style = (o: Partial<DumpStyle> = {}): DumpStyle => ({
  size: 20,
  lh: 28,
  align: "left",
  color: "rgb(10, 20, 30)",
  bg: null,
  family: "Geist, Arial, sans-serif",
  weight: 400,
  italic: false,
  ls: 0,
  tt: "none",
  scale: 1,
  ...o,
});
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const el = (
  cls: string,
  b: ReturnType<typeof box>,
  k: DumpNode[],
  o: {
    fig?: string;
    chart?: string;
    s?: Partial<DumpStyle>;
    lines?: ReturnType<typeof box>[];
  } = {}
): DumpNode => ({
  e: 1,
  cls,
  fig: o.fig ?? null,
  chart: o.chart ?? null,
  box: b,
  r: o.lines ?? [b],
  s: style(o.s),
  k,
});
const txt = (t: string, ...r: ReturnType<typeof box>[]): DumpNode => ({ t, r });

describe("boxesOf: a page's dump as runs, read with the shared slideRuns", () => {
  const dump = {
    title: el("ss-title", box(64, 80, 900, 50), [
      txt("Costs fell ", box(64, 84, 200, 40)),
      el("fig", box(264, 84, 60, 40), [txt("40%", box(264, 84, 60, 40))], { fig: "A1:n2" }),
      txt(" in two years", box(324, 84, 240, 40)),
    ]),
    body: el("ss-body", box(64, 200, 1152, 400), [
      el("p", box(64, 200, 500, 60), [
        el("strong", box(64, 200, 120, 28), [txt("Bold lead.", box(64, 202, 120, 24))]),
        // A sentence that starts mid-line and wraps: two client rects.
        txt(" The rest wraps", box(184, 202, 380, 24), box(64, 230, 150, 24)),
      ]),
      { o: 1 },
      el("ss-callout", box(700, 200, 300, 80), [
        txt("Grew ", box(700, 210, 50, 24)),
        el("fig", box(750, 210, 40, 24), [txt("12", box(750, 210, 40, 24))], { fig: "A2:n1" }),
        el("ss-unit", box(790, 210, 30, 24), [txt(" GW", box(790, 210, 30, 24))]),
        txt(" a ", box(820, 210, 20, 24)),
        el("ss-nb", box(840, 210, 80, 24), [txt("year-on-year", box(840, 210, 80, 24))]),
      ]),
      el("chart", box(64, 320, 600, 260), [txt("2024", box(80, 560, 30, 12))], { chart: "c1" }),
      el(
        "ss-fit",
        box(64, 600, 400, 40),
        [
          el("p", box(64, 600, 400, 40), [txt("Small", box(64, 600, 40, 14))], {
            s: { scale: 0.75 },
          }),
        ],
        { s: { scale: 0.75 } }
      ),
    ]),
  };
  const boxes = boxesOf(dump);

  it("numbers runs as slideRuns does: title first, then the body in reading order, never inside a chart", () => {
    expect(boxes.runs.map((r) => [r.k, r.title, r.segs])).toEqual([
      [0, true, ["Costs fell ", " in two years"]],
      [1, false, ["Bold lead."]],
      [2, false, [" The rest wraps"]],
      [3, false, ["Grew ", " a year-on-year"]],
      [4, false, ["Small"]],
    ]);
    expect(boxes.runs[0]!.figs).toEqual(["40%"]);
  });

  it("gives each stretch of words its own lines, and the run its lines and box", () => {
    const rest = boxes.runs[2]!;
    expect(rest.segLines[0]).toEqual([box(184, 202, 380, 24), box(64, 230, 150, 24)]);
    expect(rest.lines).toHaveLength(2);
    expect(rest.box).toEqual(box(64, 202, 500, 52));
    const title = boxes.runs[0]!;
    // One line: its two stretches and its figure joined.
    expect(title.lines).toEqual([box(64, 84, 500, 40)]);
    expect(title.segLines.map((l) => l.length)).toEqual([1, 1]);
  });

  it("puts each figure where it is drawn, its unit included, and every chart", () => {
    expect(boxes.figs).toEqual([
      { k: 0, i: 0, text: "40%", box: box(264, 84, 60, 40), lines: [box(264, 84, 60, 40)] },
      { k: 3, i: 0, text: "12", box: box(750, 210, 70, 24), lines: [box(750, 210, 70, 24)] },
    ]);
    expect(boxes.charts).toEqual([{ box: box(64, 320, 600, 260) }]);
  });

  it("a figure that wraps is its two lines, not the box around them", () => {
    const wrapped = boxesOf({
      title: null,
      body: el("ss-body", box(0, 0, 400, 100), [
        el("p", box(0, 0, 400, 60), [
          txt("Packs reach roughly ", box(0, 0, 300, 28)),
          el("fig", box(0, 0, 400, 58), [txt("USD 70", box(300, 0, 50, 28))], {
            fig: "A1:n1",
            lines: [box(300, 0, 50, 28), box(0, 30, 30, 28)],
          }),
          txt(" by 2025", box(30, 30, 80, 28)),
        ]),
      ]),
    });
    expect(wrapped.figs[0]!.lines).toEqual([box(300, 0, 50, 28), box(0, 30, 30, 28)]);
    // The words after it are not under it.
    expect(wrapped.runs[0]!.segLines[1]).toEqual([box(30, 30, 80, 28)]);
  });

  it("takes the font from the run's element, scaled as a smaller-drawn body is", () => {
    expect(boxes.runs[0]!.font).toMatchObject({ size: 20, lineHeight: 28, align: "left" });
    expect(boxes.runs[4]!.font).toMatchObject({ size: 15, lineHeight: 21 });
  });

  it("joins boxes on one line and keeps lines apart", () => {
    expect(mergeLines([box(0, 0, 10, 20), box(12, 2, 10, 16), box(0, 30, 10, 20)])).toEqual([
      box(0, 0, 22, 20),
      box(0, 30, 10, 20),
    ]);
    expect(mergeLines([box(0, 0, 0, 20)])).toEqual([]);
  });
});

const chromiumPath = findChromium();
if (!chromiumPath)
  console.warn("slide-render: no Chromium found, so the measuring tests are skipped");

/** A page laid out in px, so its boxes are known. Monospace at a set size, so a word's width is known too. */
const CSS = [
  "body{margin:0;width:1280px;height:720px;position:relative;font-family:'Courier New',monospace}",
  "h1.ss-title{position:absolute;left:100px;top:50px;width:1000px;margin:0;font-size:40px;line-height:50px;font-weight:400}",
  "main.ss-body{position:absolute;left:100px;top:200px;width:1000px;height:480px}",
  ".p1{position:absolute;left:0;top:0;width:240px;margin:0;font-size:20px;line-height:30px;color:rgb(1,2,3)}",
  ".fig{display:inline-block;width:80px;height:30px}",
  ".chart{position:absolute;left:500px;top:100px;width:200px;height:100px}",
  ".dark{position:absolute;margin:0;left:0;top:300px;width:400px;background:rgb(10,20,60);color:rgb(255,255,255);font-size:16px;line-height:24px;text-transform:uppercase;text-align:center}",
  ".ss-fit p{margin:0}",
  ".ss-fit{position:absolute;left:0;top:400px;width:800px;transform:scale(.5);transform-origin:0 0;font-size:20px;line-height:30px}",
].join("");
const HTML =
  `<h1 class="ss-title">Prices fell <span class="fig" data-fig="A1:n1">40%</span></h1>` +
  `<main class="ss-body">` +
  `<p class="p1">Alpha beta gamma delta epsilon zeta eta theta iota</p>` +
  `<div class="chart" data-chart="c1"><p>2024</p></div>` +
  `<p class="dark">Commit in stages</p>` +
  `<div class="ss-fit"><p>Drawn smaller</p></div>` +
  `</main>`;

describe("boxesOf: a stretch's bold and emphasised words, as drawn (marks)", () => {
  const tagged = (tag: string, k: DumpNode[], s: Partial<DumpStyle> = {}): DumpNode => ({
    ...(el("", box(0, 0, 10, 10), k, { s }) as Extract<DumpNode, { e: 1 }>),
    tag,
  });
  const title = (k: DumpNode[]) => ({
    ...(el("ss-title", box(64, 80, 900, 50), k, { s: { weight: 500 } }) as Extract<
      DumpNode,
      { e: 1 }
    >),
    tag: "h1",
  });

  it("marks each range drawn in another weight, style or colour; the run's own words are not marked", () => {
    const b = boxesOf({
      title: title([
        txt("Storage ", box(64, 84, 80, 40)),
        tagged("em", [txt("grew fast", box(144, 84, 90, 40))], {
          weight: 600,
          color: "rgb(200, 80, 0)",
        }),
        txt(" while ", box(234, 84, 60, 40)),
        tagged("b", [txt("prices", box(294, 84, 60, 40))], { weight: 700 }),
        tagged("b", [txt(" fell", box(354, 84, 40, 40))], { weight: 700 }),
        txt(".", box(394, 84, 8, 40)),
      ]),
      body: null,
    });
    const [run] = b.runs;
    expect(run!.segs).toEqual(["Storage grew fast while prices fell."]);
    expect(run!.marks).toEqual([
      [
        { from: 8, to: 17, weight: 600, italic: false, color: "rgb(200, 80, 0)" },
        // Two bold nodes side by side, drawn alike: one range.
        { from: 24, to: 35, weight: 700, italic: false, color: "rgb(10, 20, 30)" },
      ],
    ]);
    expect(run!.segs[0]!.slice(8, 17)).toBe("grew fast");
    expect(run!.segs[0]!.slice(24, 35)).toBe("prices fell");
  });

  it("an inline element drawn as its run is no mark, and a run with none carries no marks", () => {
    const b = boxesOf({
      title: title([
        txt("Plain ", box(64, 84, 60, 40)),
        tagged("small", [txt("words", box(124, 84, 50, 40))], { weight: 500 }),
      ]),
      body: null,
    });
    expect(b.runs[0]!.segs).toEqual(["Plain words"]);
    expect(b.runs[0]!.marks).toBeUndefined();
  });

  it("marks count from each stretch's own start, around a figure", () => {
    const b = boxesOf({
      title: title([
        txt("Rose ", box(64, 84, 50, 40)),
        el("fig", box(114, 84, 40, 40), [txt("40%", box(114, 84, 40, 40))], { fig: "A1:n1" }),
        txt(" in ", box(154, 84, 30, 40)),
        tagged("em", [txt("two years", box(184, 84, 90, 40))], { italic: true, weight: 500 }),
      ]),
      body: null,
    });
    expect(b.runs[0]!.segs).toEqual(["Rose ", " in two years"]);
    expect(b.runs[0]!.marks).toEqual([
      [],
      [{ from: 4, to: 13, weight: 500, italic: true, color: "rgb(10, 20, 30)" }],
    ]);
  });
});

describe.skipIf(!chromiumPath)("measure (real Chromium)", () => {
  const renderer = new Renderer({ executablePath: chromiumPath ?? "", noSandbox: true });
  afterAll(() => renderer.close());
  const near = (a: number, b: number, tol = 1.5) =>
    expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

  it("finds each run, figure and chart where the stylesheet puts it", async () => {
    const [page] = await renderer.measure({ css: CSS, slides: [{ html: HTML }] });
    const b = page!.boxes;
    expect(b.runs.map((r) => r.segs)).toEqual([
      ["Prices fell ", ""],
      ["Alpha beta gamma delta epsilon zeta eta theta iota"],
      ["Commit in stages"],
      ["Drawn smaller"],
    ]);
    const [title, p1, dark, small] = b.runs;
    // The title: one line, starting at its element's left, inside its 50px line box.
    expect(title!.lines).toHaveLength(1);
    near(title!.box.x, 100);
    expect(title!.box.y).toBeGreaterThanOrEqual(50);
    expect(title!.box.y + title!.box.h).toBeLessThanOrEqual(101);
    expect(title!.font).toMatchObject({ size: 40, lineHeight: 50, weight: 400 });
    // The figure: an 80 x 30 box right after the words.
    expect(b.figs).toHaveLength(1);
    expect(b.figs[0]!.box.w).toBe(80);
    expect(b.figs[0]!.box.h).toBe(30);
    expect(b.figs[0]!.box.x).toBeGreaterThan(title!.segLines[0]![0]!.x);
    // The paragraph wraps inside its 240px: several lines, 30px apart, all within its box.
    expect(p1!.lines.length).toBeGreaterThanOrEqual(3);
    for (const l of p1!.lines) {
      near(l.x, 100);
      expect(l.x + l.w).toBeLessThanOrEqual(341);
    }
    near(p1!.lines[1]!.y - p1!.lines[0]!.y, 30, 0.5);
    expect(p1!.font).toMatchObject({ size: 20, lineHeight: 30, color: "rgb(1, 2, 3)", bg: null });
    // The chart, exactly.
    expect(b.charts).toEqual([{ box: { x: 600, y: 300, w: 200, h: 100 } }]);
    // White words on navy, uppercase and centred: the editor copies all of it.
    expect(dark!.font).toMatchObject({
      color: "rgb(255, 255, 255)",
      bg: "rgb(10, 20, 60)",
      transform: "uppercase",
      align: "center",
      size: 16,
    });
    near(dark!.box.y, 500, 6);
    // A body drawn at half size: half the font, and boxes where the scale puts them.
    expect(small!.font).toMatchObject({ size: 10, lineHeight: 15 });
    near(small!.box.y, 600, 6);
    expect(small!.box.h).toBeLessThanOrEqual(16);
  });

  it("marks a title's bold and emphasised words with the weight and colour the browser draws them in", async () => {
    const css = `${CSS}h1.ss-title em{font-style:normal;font-weight:700;color:rgb(200,80,0)}`;
    const [page] = await renderer.measure({
      css,
      slides: [
        { html: `<h1 class="ss-title">Storage <em>grew fast</em> while <b>prices</b> fell</h1>` },
      ],
    });
    const [run] = page!.boxes.runs;
    expect(run!.segs).toEqual(["Storage grew fast while prices fell"]);
    expect(run!.marks).toEqual([
      [
        { from: 8, to: 17, weight: 700, italic: false, color: "rgb(200, 80, 0)" },
        { from: 24, to: 30, weight: 700, italic: false, color: run!.font.color },
      ],
    ]);
  });

  it("measures the cover's title, then its sentence where a page's body is", async () => {
    const [page] = await renderer.measure({
      css: CSS,
      slides: [
        {
          html:
            '<section class="ss-slide ss-cover"><div class="ss-cover-main"><div class="ss-kicker">For the board</div>' +
            '<h1 class="ss-title">Pods outlook</h1><div class="ss-sub">Demand keeps rising.</div></div></section>',
        },
      ],
    });
    expect(page!.boxes.runs.map((r) => [r.title, r.segs])).toEqual([
      [true, ["Pods outlook"]],
      [false, ["Demand keeps rising."]],
    ]);
  });

  it("is script-free: measuring changes nothing in the page, and a hostile page measures as its control", async () => {
    const browser = await chromium.launch({
      executablePath: chromiumPath ?? undefined,
      headless: true,
      chromiumSandbox: false,
    });
    try {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        javaScriptEnabled: false,
        offline: true,
      });
      const page = await context.newPage();
      await page.setContent(simpleSlideDoc({ css: CSS }, { html: HTML }), { waitUntil: "load" });
      const before = { html: await page.content(), png: await page.screenshot() };
      const dumped = (await page.evaluate(DUMP_PAGE)) as PageDump;
      const after = { html: await page.content(), png: await page.screenshot() };
      expect(after.html).toBe(before.html);
      expect(after.png.equals(before.png)).toBe(true);
      expect(boxesOf(dumped).runs).toHaveLength(4);
      // No script element, no handler attribute, nothing the measuring left behind.
      expect(after.html).not.toMatch(/<script|data-measure|__pw/i);
      await context.close();
    } finally {
      await browser.close();
    }
    // Scripts and handlers in the page would move or rewrite its words if they ran; the boxes show none did.
    const hostile =
      HTML +
      `<script>document.querySelector('.p1').textContent='pwned';document.body.style.zoom=2</script>` +
      `<img src="x" onerror="document.querySelector('h1').style.marginTop='200px'">`;
    const [h, c] = await renderer.measure({
      css: CSS,
      slides: [{ html: hostile }, { html: HTML + `<img src="x">` }],
    });
    expect(h!.boxes).toEqual(c!.boxes);
  });
});
