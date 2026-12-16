/**
 * Drawing with a real Chromium, found by findChromium (CHROMIUM_PATH, a system Chromium or Chrome, or a Playwright
 * download). Skipped, with a note, where none is found.
 */
import { afterAll, describe, expect, it } from "vitest";
import { Busy, Renderer, findChromium } from "../render.js";

const chromiumPath = findChromium();
if (!chromiumPath)
  console.warn("slide-render: no Chromium found, so the drawing tests are skipped");

/** Width and height from a PNG's IHDR chunk. */
const sizeOf = (png: Buffer) => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });

/** The pages a PDF says it has (its page tree's /Count). */
const pageCount = (pdf: string) =>
  Number(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/s.exec(pdf)?.[1]);
/** Every page's MediaBox, as numbers. */
const mediaBoxes = (pdf: string) =>
  [...pdf.matchAll(/\/MediaBox\s*\[([^\]]+)\]/g)].map((m) => m[1]!.trim().split(/\s+/).map(Number));
/** A PDF without what changes from one print to the next (its dates and its id), to compare two prints. */
const stable = (pdf: Buffer) =>
  pdf
    .toString("latin1")
    .replace(/\/(CreationDate|ModDate)\s*\([^)]*\)/g, "")
    .replace(/\/ID\s*\[[^\]]*\]/g, "");

const CSS =
  "body{margin:0;font-family:Arial,sans-serif}.box{width:1280px;height:720px;background:#fff}";
const page = (text: string) => `<div class="box"><h1>${text}</h1></div>`;

describe.skipIf(!chromiumPath)("Renderer (real Chromium)", () => {
  const renderer = new Renderer({ executablePath: chromiumPath ?? "", noSandbox: true });
  afterAll(() => renderer.close());

  it("draws a sample deck: one 1280x720 PNG per page, in order", async () => {
    const pages = await renderer.render({
      css: CSS,
      slides: [{ html: page("Cover") }, { html: page("Two") }, { html: page("Three") }],
    });
    expect(pages.map((p) => p.n)).toEqual([1, 2, 3]);
    for (const p of pages) {
      expect(p.png.subarray(1, 4).toString()).toBe("PNG");
      expect(sizeOf(p.png)).toEqual({ w: 1280, h: 720 });
    }
    expect(pages[0]!.png.equals(pages[1]!.png)).toBe(false);
  });

  it("never runs a page's script: a page with scripts draws exactly as the page without them", async () => {
    const clean = page("Same");
    const hostile =
      clean +
      `<script>document.body.innerHTML='<div style="width:1280px;height:720px;background:red"></div>'</script>` +
      `<img src="x" onerror="document.body.style.background='red'">` +
      `<svg onload="document.body.style.background='red'"></svg>`;
    // The control has the same broken image and empty svg, without their handlers or the script.
    const control = clean + `<img src="x"><svg></svg>`;
    const [b, c] = await renderer.render({
      css: CSS,
      slides: [{ html: hostile }, { html: control }],
    });
    expect(b!.png.equals(c!.png)).toBe(true);
  });

  it("prints a sample deck as one-page PDFs, 1280x720 px (960x540 pt) each, in order, fonts embedded", async () => {
    const pages = await renderer.pdf({
      css: CSS,
      slides: [{ html: page("Cover") }, { html: page("Two") }],
    });
    expect(pages.map((p) => p.n)).toEqual([1, 2]);
    for (const p of pages) {
      const text = p.pdf.toString("latin1");
      expect(text.startsWith("%PDF-")).toBe(true);
      expect(pageCount(text)).toBe(1);
      expect(mediaBoxes(text)).toEqual([[0, 0, 960, 540]]);
      // The words are drawn with a font the PDF carries, not one the reader's machine must have.
      expect(text).toMatch(/\/FontFile[23]?\b/);
    }
  });

  it("prints the screen's styles, not print's: an @media print rule changes nothing", async () => {
    const [plain] = await renderer.pdf({ css: CSS, slides: [{ html: page("Same") }] });
    const [withPrint] = await renderer.pdf({
      css: CSS + "@media print{.box{display:none}}",
      slides: [{ html: page("Same") }],
    });
    expect(stable(withPrint!.pdf)).toBe(stable(plain!.pdf));
  });

  it("never runs a page's script when printing: a page with scripts prints as the page without them", async () => {
    const clean = page("Same");
    const hostile =
      clean +
      `<script>document.body.innerHTML='<h1>changed by a script</h1>'</script>` +
      `<img src="x" onerror="document.body.innerHTML='<h1>changed</h1>'">`;
    const control = clean + `<img src="x">`;
    const [b, c] = await renderer.pdf({
      css: CSS,
      slides: [{ html: hostile }, { html: control }],
    });
    expect(stable(b!.pdf)).toBe(stable(c!.pdf));
  });

  it("refuses a request as busy when every slot and the queue are full", async () => {
    const tight = new Renderer({
      executablePath: chromiumPath ?? "",
      noSandbox: true,
      maxActive: 1,
      maxWaiting: 0,
    });
    try {
      const first = tight.render({ css: CSS, slides: [{ html: page("A") }] });
      await expect(
        tight.render({ css: CSS, slides: [{ html: page("B") }] })
      ).rejects.toBeInstanceOf(Busy);
      expect((await first).length).toBe(1);
      // The slot is free again.
      expect((await tight.render({ css: CSS, slides: [{ html: page("C") }] })).length).toBe(1);
    } finally {
      await tight.close();
    }
  });
});
