/**
 * The layout a deck's .pptx is placed from (layout.ts, POST /layout), on a real Chromium (skipped, with a note, where
 * none is found): a page set in px, so every box is known, read into painted boxes, blocks of words, a table and a
 * chart slot; and the proof that reading it runs no script and changes nothing in the page.
 */
import { afterAll, describe, expect, it } from "vitest";
import { chromium } from "playwright-core";
import { simpleSlideDoc, type DrawnPage, type LayoutText } from "@simplesurface/shared";
import { LAYOUT_PAGE, layoutOf } from "../layout.js";
import { Renderer, findChromium } from "../render.js";

const chromiumPath = findChromium();
if (!chromiumPath) console.warn("slide-render: no Chromium found, so the layout tests are skipped");

const CSS = [
  "body{margin:0;width:1280px;height:720px;font-family:'Courier New',monospace}",
  ".ss-slide{position:relative;width:1280px;height:720px;background:rgb(255,255,255)}",
  "h1.ss-title{position:absolute;left:100px;top:40px;width:600px;margin:0;font-size:40px;line-height:50px;font-weight:400;text-wrap:balance}",
  "h1.ss-title em{font-style:normal;font-weight:700;color:rgb(0,100,90)}",
  ".card{position:absolute;left:100px;top:200px;width:300px;height:150px;padding:20px;box-sizing:border-box;background:rgb(240,242,245);border-top:3px solid rgb(31,154,144)}",
  ".card p{margin:0;font-size:20px;line-height:30px;text-transform:uppercase}",
  ".ss-unit{margin-left:6px;font-size:10px}",
  ".cut{position:absolute;left:500px;top:200px;width:100px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:20px;line-height:30px}",
  "table{position:absolute;left:100px;top:400px;width:600px;border-collapse:collapse;font-size:16px;line-height:24px}",
  "td,th{padding:5px 10px;border-bottom:1px solid rgb(200,200,200)}",
  ".chart{position:absolute;left:800px;top:400px;width:300px;height:200px}",
  ".gone{display:none}",
].join("");
const HTML =
  `<section class="ss-slide">` +
  `<h1 class="ss-title">Prices fell by <em>forty per cent in two years</em> across the market</h1>` +
  `<div class="card"><p>Alpha <b>12</b><span class="ss-unit">GW</span></p><p class="gone">hidden words</p></div>` +
  `<div class="cut">A very long source title that is cut</div>` +
  `<table><tr><th style="width:200px">Year</th><th>Value</th></tr><tr><td>2024</td><td>40%</td></tr></table>` +
  `<div class="chart" data-chart="c1"><svg><text>2024</text></svg></div>` +
  `</section>`;

const texts = (p: DrawnPage) => p.items.filter((x): x is LayoutText => x.k === "text");
const words = (t: LayoutText) => t.runs.map((r) => (r.br ? "\n" : "") + r.text).join("");

describe.skipIf(!chromiumPath)("layout (real Chromium)", () => {
  const renderer = new Renderer({ executablePath: chromiumPath ?? "", noSandbox: true });
  afterAll(() => renderer.close());
  const near = (a: number, b: number, tol = 1.5) =>
    expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

  it("an absolutely placed box is not clipped by the static boxes between it and its containing block", async () => {
    const css =
      ".ss-slide{position:relative;width:1280px;height:720px}" +
      "main{width:300px;height:100px;overflow:hidden;font-size:20px;line-height:30px}" +
      ".tall{height:400px}" +
      ".lift{position:absolute;left:600px;top:500px;width:300px;font-size:20px;line-height:30px}";
    const html =
      `<section class="ss-slide"><main><div class="lift">Lifted words</div>` +
      `<div class="tall">Body words</div></main></section>`;
    const [laid] = await renderer.layout({ css, slides: [{ html }] });
    const all = texts(laid!.layout).map(words);
    expect(all).toContain("Lifted words");
    expect(all).toContain("Body words");
  });

  it("reads every painted box, block of words, table and chart slot where the browser puts them", async () => {
    const [laid] = await renderer.layout({ css: CSS, slides: [{ html: HTML }] });
    const page: DrawnPage = laid!.layout;
    expect(page.ground).toBe("rgb(255, 255, 255)");
    const [title, card, cut] = texts(page);
    // The title: its box, its runs in their own weights and colours, and its lines broken where the browser balanced them.
    expect(title!.role).toBe("title");
    expect(title!.balanced).toBe(true);
    near(title!.box.x, 100);
    near(title!.box.y, 40);
    expect(title!.lines.length).toBeGreaterThanOrEqual(2);
    expect(title!.runs.some((r) => r.br)).toBe(true);
    expect(title!.runs.find((r) => r.text.includes("forty"))!.font).toMatchObject({
      weight: 700,
      color: "rgb(0, 100, 90)",
      size: 40,
    });
    // The card: its fill and top edge, then its words at its content box (padding in), the unit set apart and smaller.
    const box = page.items.find((x) => x.k === "box" && x.cls === "card");
    expect(box).toMatchObject({
      k: "box",
      box: { x: 100, y: 200, w: 300, h: 150 },
      fill: "rgb(240, 242, 245)",
      edges: { t: { w: 3, color: "rgb(31, 154, 144)" }, r: null, b: null, l: null },
    });
    near(card!.box.x, 120);
    near(card!.box.y, 223);
    expect(words(card!)).toMatch(/^Alpha 12 +GW$/);
    expect(card!.runs[0]!.font.transform).toBe("uppercase");
    expect(card!.runs.at(-1)!.font.size).toBe(10);
    // Hidden words are not read.
    expect(JSON.stringify(page)).not.toContain("hidden words");
    // A line the page cuts with an ellipsis: what it shows.
    expect(cut!.clipped).toBe(true);
    expect(cut!.nowrap).toBe(true);
    expect(words(cut!)).toMatch(/…$/);
    expect(words(cut!).length).toBeLessThan("A very long source title that is cut".length);
    // The table: its columns' widths and each cell's padding and rule.
    const table = page.items.find((x) => x.k === "table")!;
    expect(table.k === "table" && table.cols.map((c) => Math.round(c.w))).toEqual([220, 380]);
    if (table.k === "table") {
      expect(table.rows).toHaveLength(2);
      expect(table.rows[0]!.cells[0]).toMatchObject({ head: true, pad: [5, 10, 5, 10] });
      expect(table.rows[1]!.cells[1]!.edges.b).toEqual({ w: 1, color: "rgb(200, 200, 200)" });
    }
    // The chart slot, exactly, and none of its drawing's words.
    expect(page.items.find((x) => x.k === "chart")).toEqual({
      k: "chart",
      id: "c1",
      box: { x: 800, y: 400, w: 300, h: 200 },
    });
  }, 120_000);

  it("keeps a balanced title's superscript on its line: a break only where the browser broke", async () => {
    // 5 Dec walk, slide 4: a source mark in a title ("70%²˒⁵") read as a line of its own, so the file broke the
    // title before every mark and ran it into the chart title.
    const css =
      CSS +
      ".fig{font-weight:700}.ss-cite{font-size:11px;line-height:0;vertical-align:super;margin-left:1px}";
    const html =
      `<section class="ss-slide"><h1 class="ss-title">Connection queues hold <span class="fig">2,600` +
      `<sup class="ss-cite">3</sup></span> GW, and connection times rose <span class="fig">70%` +
      `<sup class="ss-cite">2,5</sup></span> in a decade</h1></section>`;
    const [laid] = await renderer.layout({ css, slides: [{ html }] });
    const title = texts(laid!.layout).find((t) => t.role === "title")!;
    const breaks = title.runs.filter((r) => r.br).length;
    // The browser's lines: line boxes whose middles lie within half a line (50px) of each other are one.
    const mids = title.lines.map((l) => l.y + l.h / 2).sort((a, z) => a - z);
    const rows = mids.filter((m, i) => i === 0 || m > mids[i - 1]! + 25).length;
    expect(rows).toBeGreaterThanOrEqual(2);
    expect(breaks).toBe(rows - 1);
    for (const sup of title.runs.filter((r) => r.font.shift === "super"))
      expect(sup.br).toBeFalsy();
  }, 120_000);

  it("draws a chip that paints its own ground in a table cell over the table: its box, then its words", async () => {
    // 27 Nov walk, Open as PPTX slide 4: the focus row's "Fastest rise" chip (ss-chip ss-good: white on the accent)
    // came out as white words on the row's pale tint. A chip with only a border stays words of its cell, as before.
    // Only a chip that is its cell's only content is lifted (a cell with other words: the next tests).
    const css =
      CSS +
      "tr.focus td{background:rgb(225,242,238)}" +
      ".chip{display:inline-block;padding:3px 8px;border:1px solid rgb(31,154,144);font-size:12px;line-height:16px}" +
      ".chip.good{background:rgb(31,154,144);color:rgb(255,255,255)}";
    const html =
      `<section class="ss-slide"><table>` +
      `<tr><th>Measure</th><th>Pace</th></tr>` +
      `<tr class="focus"><td>Rents</td><td><span class="chip good">Fastest rise</span></td></tr>` +
      `<tr><td>Pay</td><td><span class="chip">Behind rents</span></td></tr>` +
      `</table></section>`;
    const [laid] = await renderer.layout({ css, slides: [{ html }] });
    const page: DrawnPage = laid!.layout;
    const at = page.items.findIndex((x) => x.k === "table");
    const table = page.items[at]!;
    if (table.k !== "table") throw new Error("no table");
    const cellWords = (r: number, c: number) =>
      table.rows[r]!.cells[c]!.runs.map((x) => x.text).join("");
    // The painted chip's words leave the cell; the cell keeps its tint.
    expect(cellWords(1, 1)).toBe("");
    expect(table.rows[1]!.cells[1]!.fill).toBe("rgb(225, 242, 238)");
    // A chip with no ground of its own stays words of its cell (unchanged).
    expect(cellWords(2, 1)).toBe("Behind rents");
    // After the table: the chip's box in its own ground, then its words in their own colour, over it.
    const after = page.items.slice(at + 1);
    const box = after.find((x) => x.k === "box");
    const text = after.find((x): x is LayoutText => x.k === "text");
    expect(box).toMatchObject({ k: "box", fill: "rgb(31, 154, 144)" });
    expect(words(text!)).toBe("Fastest rise");
    expect(text!.runs[0]!.font.color).toBe("rgb(255, 255, 255)");
    expect(after.indexOf(box!)).toBeLessThan(after.indexOf(text!));
    // The words sit inside the chip's box.
    if (box?.k === "box") {
      expect(text!.box.x).toBeGreaterThanOrEqual(box.box.x);
      expect(text!.box.x + text!.box.w).toBeLessThanOrEqual(box.box.x + box.box.w + 0.5);
    }
    expect(after.filter((x) => x.k === "box")).toHaveLength(1);
  }, 120_000);

  describe("a chip that paints its own ground in a cell with other words stays words of its cell", () => {
    // Review of #1325: PowerPoint re-lays a cell's words by the cell's alignment, so a chip drawn over the table at the
    // browser's position would sit on the cell's other words. In such a cell the chip's words stay in the cell's runs,
    // in the cell's own colour (the chip's white would sit on the cell's tint alone).
    const css =
      CSS +
      "tr.focus td{background:rgb(225,242,238);color:rgb(20,30,40)}" +
      "td.num{text-align:right}" +
      ".chip{display:inline-block;padding:3px 8px;border:1px solid rgb(31,154,144);font-size:12px;line-height:16px}" +
      ".chip.good{background:rgb(31,154,144);color:rgb(255,255,255)}" +
      ".chip.watch{background:rgb(240,180,40);border-color:rgb(240,180,40);color:rgb(20,30,40)}";
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
        const x = Number(v) / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    const overlaps = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number }
    ) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const cases = [
      {
        name: "a right-aligned figure, then a chip",
        cell: `<td class="num">12.5 <span class="chip watch">High</span></td>`,
        row: "",
        chip: "High",
        words: /^12\.5\s+High$/,
        align: "right",
      },
      {
        name: "a chip, then a figure, on a tinted row",
        cell: `<td><span class="chip good">Up</span> 9%</td>`,
        row: ` class="focus"`,
        chip: "Up",
        words: /^Up\s+9%$/,
        align: "left",
      },
    ];
    for (const t of cases)
      it(
        t.name,
        async () => {
          const html =
            `<section class="ss-slide"><table>` +
            `<tr><th>Measure</th><th>Pace</th></tr>` +
            `<tr${t.row}><td>Rents</td>${t.cell}</tr>` +
            `<tr><td>Pay</td><td><span class="chip">Behind rents</span></td></tr>` +
            `</table></section>`;
          const [laid] = await renderer.layout({ css, slides: [{ html }] });
          const page: DrawnPage = laid!.layout;
          const at = page.items.findIndex((x) => x.k === "table");
          const table = page.items[at]!;
          if (table.k !== "table") throw new Error("no table");
          const cell = table.rows[1]!.cells[1]!;
          // Every word of the cell is the cell's, in the page's order, laid by the cell's own alignment.
          expect(cell.runs.map((x) => x.text).join("")).toMatch(t.words);
          expect(cell.align).toBe(t.align);
          // Nothing is drawn over the cell: no words of its own can sit under another's.
          for (const x of page.items.slice(at + 1))
            if (x.k === "box" || x.k === "text") expect(overlaps(x.box, cell.box)).toBe(false);
          // The chip's words read on the cell's ground (at least 4.5:1).
          const ground = cell.fill ?? page.ground ?? "rgb(255, 255, 255)";
          const run = cell.runs.find((x) => x.text.includes(t.chip))!;
          expect(contrast(run.font.color, ground)).toBeGreaterThanOrEqual(4.5);
          // A chip with no ground of its own stays words of its cell, in its own colour (unchanged).
          expect(table.rows[2]!.cells[1]!.runs.map((x) => x.text).join("")).toBe("Behind rents");
        },
        120_000
      );
  });

  it("reports icons only when asked (W2-B): each one's box, name, colour and line width, its container once, and room in its line", async () => {
    const svg =
      '<svg class="ss-icon-svg" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="8"/></svg>';
    const css = CSS + ".ss-icon{color:rgb(10,20,30)}.boxed{background:rgb(200,0,0);padding:4px}";
    const html =
      `<section class="ss-slide">` +
      `<div class="card"><span class="ss-icon ss-icon-truck boxed" style="display:inline-block;vertical-align:middle;line-height:0">${svg}</span><p>Road</p></div>` +
      `<div class="cut" style="width:400px;top:500px"><span class="ss-icon ss-icon-ship" style="display:inline-block;vertical-align:middle;line-height:0">${svg}</span> Sea freight</div>` +
      `</section>`;
    const [plain] = await renderer.layout({ css, slides: [{ html }] });
    expect(plain!.layout.items.some((x) => x.k === "icon")).toBe(false);
    const [laid] = await renderer.layout({ css, slides: [{ html }], icons: true });
    const icons = laid!.layout.items.filter((x) => x.k === "icon");
    expect(icons.map((x) => x.k === "icon" && x.name)).toEqual(["truck", "ship"]);
    for (const i of icons)
      if (i.k === "icon") {
        expect(i.box.w).toBe(28);
        expect(i.color).toBe("rgb(10, 20, 30)");
        expect(i.stroke).toBe(1.75);
      }
    // The container is one box (the red fill), before the icon.
    expect(
      laid!.layout.items.filter((x) => x.k === "box" && x.fill === "rgb(200, 0, 0)")
    ).toHaveLength(1);
    // The words beside an icon start past it: its 28px as no-break spaces of the line's own face (Courier New at 20px:
    // 12px each, so two), then the page's own space.
    const sea = texts(laid!.layout).find((t) => words(t).includes("Sea freight"))!;
    expect(words(sea)).toBe("\u00a0\u00a0 Sea freight");
    expect(words(texts(plain!.layout).find((t) => words(t).includes("Sea freight"))!)).toBe(
      "Sea freight"
    );
  });

  it("is script-free: reading the layout changes nothing in the page, and a hostile page reads as its control", async () => {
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
      const laid = layoutOf((await page.evaluate(LAYOUT_PAGE)) as DrawnPage);
      const after = { html: await page.content(), png: await page.screenshot() };
      expect(after.html).toBe(before.html);
      expect(after.png.equals(before.png)).toBe(true);
      expect(texts(laid).length).toBeGreaterThan(2);
      await context.close();
    } finally {
      await browser.close();
    }
    const hostile =
      HTML.replace("</section>", "") +
      `<script>document.querySelector('.card').style.left='0px'</script>` +
      `<img src="x" onerror="document.querySelector('h1').textContent='pwned'"></section>`;
    const [h, c] = await renderer.layout({
      css: CSS,
      slides: [{ html: hostile }, { html: HTML.replace("</section>", `<img src="x"></section>`) }],
    });
    expect(h!.layout).toEqual(c!.layout);
  }, 180_000);
});
