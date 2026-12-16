/**
 * W2-C: the drawn shapes a page holds (an element's own `--ss-shape`), on a real Chromium (skipped, with a note, where
 * none is found): each read as a `shape` item of its form, with its fill, its line and its count; the words inside a
 * shape still words; a shape in a cell or a line of words keeps its room there; and a page with no shape reads as it did.
 */
import { afterAll, describe, expect, it } from "vitest";
import type { DrawnPage, LayoutShape, LayoutText } from "@simplesurface/shared";
import { Renderer, findChromium } from "../render.js";

const chromiumPath = findChromium();
if (!chromiumPath) console.warn("slide-render: no Chromium found, so the shape tests are skipped");

const CSS = [
  "body{margin:0;width:1280px;height:720px;font-family:'Courier New',monospace;font-size:20px;line-height:30px}",
  ".ss-slide{position:relative;width:1280px;height:720px;background:rgb(255,255,255)}",
  ".ss-ball{--ss-shape:ball-0;display:inline-block;width:18px;height:18px;border:2px solid rgb(0,100,90);border-radius:50%;box-sizing:border-box}",
  ".ss-ball-3{--ss-shape:ball-3}",
  ".ss-chevs{position:absolute;left:100px;top:100px;width:600px;display:flex;list-style:none;margin:0;padding:0;--ss-point:18px}",
  ".ss-chev{--ss-shape:chevron;flex:1;padding:10px 30px;background:rgb(230,240,240)}",
  ".ss-chev:first-child{--ss-shape:pentagon}",
  ".ss-hairgrid{--ss-shape:grid-3;--ss-line:1px;position:absolute;left:100px;top:300px;width:600px;height:60px;color:rgb(200,200,200);display:grid;grid-template-columns:repeat(3,1fr)}",
  ".ss-circle{--ss-shape:circle;position:absolute;left:800px;top:100px;width:40px;height:40px;border-radius:50%;background:rgb(31,154,144)}",
  ".odd{--ss-shape:star;position:absolute;left:900px;top:100px;width:40px;height:40px;background:rgb(10,10,10)}",
  "p.lead{position:absolute;left:100px;top:500px;margin:0}",
  "table{position:absolute;left:100px;top:400px;border-collapse:collapse}",
].join("");
const HTML =
  `<section class="ss-slide">` +
  `<ol class="ss-chevs"><li class="ss-chev">Summary</li><li class="ss-chev"><b>Demand</b> now</li></ol>` +
  `<div class="ss-hairgrid"><div>Matter</div><div>Paper</div><div>Section</div></div>` +
  `<span class="ss-circle"></span><div class="odd"></div>` +
  `<table><tr><td><span class="ss-ball ss-ball-3"></span> Strong</td></tr></table>` +
  `<p class="lead"><span class="ss-ball"></span> None yet</p>` +
  `</section>`;

const shapes = (p: DrawnPage) => p.items.filter((x): x is LayoutShape => x.k === "shape");
const texts = (p: DrawnPage) => p.items.filter((x): x is LayoutText => x.k === "text");

describe.skipIf(!chromiumPath)("shapes (real Chromium)", () => {
  const renderer = new Renderer({ executablePath: chromiumPath ?? "", noSandbox: true });
  afterAll(() => renderer.close());

  it("reads each shape by its form, where the browser draws it", async () => {
    const [laid] = await renderer.layout({ css: CSS, slides: [{ html: HTML }] });
    const page = laid!.layout;
    const got = shapes(page);
    expect(got.map((s) => s.form)).toEqual([
      "pentagon",
      "chevron",
      "grid",
      "circle",
      "ball",
      "ball",
    ]);
    const [first, second, grid, circle, cellBall, lineBall] = got;
    expect(first!.box.x).toBe(100);
    expect(first!.fill).toBe("rgb(230, 240, 240)");
    expect(first!.n).toBe(18);
    expect(second!.n).toBe(18);
    expect(grid).toMatchObject({ n: 3, fill: null, line: { w: 1, color: "rgb(200, 200, 200)" } });
    expect(grid!.box).toEqual({ x: 100, y: 300, w: 600, h: 60 });
    expect(circle).toMatchObject({ fill: "rgb(31, 154, 144)", line: null, n: 0 });
    expect(cellBall).toMatchObject({ n: 3, fill: "rgb(0, 100, 90)", line: { w: 2 } });
    expect(lineBall!.n).toBe(0);
    // A value the renderer does not know is no shape: the element is a painted box, as before.
    expect(page.items.some((i) => i.k === "box" && i.cls === "odd")).toBe(true);
    // The words inside a step stay words; the shape's own words are not a shape again (its child inherits its value).
    const words = texts(page).map((t) => t.runs.map((r) => r.text).join(""));
    expect(words).toContain("Summary");
    expect(words).toContain("Demand now");
    // A ball's room in the words: no-break spaces before them, in a cell and leading a line.
    const room = (w: string) => words.find((x) => x.endsWith(w))!;
    expect(room("None yet")).toMatch(/^\u00a0+ ?None yet$/);
    const cell = page.items.find((i) => i.k === "table");
    const cellWords =
      cell?.k === "table" ? cell.rows[0]!.cells[0]!.runs.map((r) => r.text).join("") : "";
    expect(cellWords).toMatch(/^\u00a0+ ?Strong$/);
  }, 120_000);

  it("draws a shape inside an inline element, and one with no words beside it", async () => {
    const [laid] = await renderer.layout({
      css:
        CSS +
        "p.nest{position:absolute;left:100px;top:600px;margin:0}.lone{position:absolute;left:600px;top:600px}",
      slides: [
        {
          html:
            `<section class="ss-slide">` +
            `<p class="nest"><strong><span class="ss-ball ss-ball-3"></span> Good</strong></p>` +
            `<div class="lone"><span class="ss-circle" style="position:static;display:inline-block"></span><p>Pending</p></div>` +
            `</section>`,
        },
      ],
    });
    const got = shapes(laid!.layout);
    expect(got.map((x) => x.form)).toEqual(["ball", "circle"]);
    expect(got[0]!.n).toBe(3);
    expect(got[1]!.box.x).toBe(600);
  }, 120_000);

  it("reads a page with no shape as before: no shape items", async () => {
    const [laid] = await renderer.layout({
      css: "body{margin:0}.ss-slide{width:1280px;height:720px}.b{width:20px;height:20px;border-radius:50%;background:rgb(0,0,0)}",
      slides: [{ html: `<section class="ss-slide"><div class="b"></div><p>Words</p></section>` }],
    });
    expect(shapes(laid!.layout)).toEqual([]);
    expect(laid!.layout.items.find((i) => i.k === "box")).toMatchObject({ cls: "b" });
  }, 120_000);
});
