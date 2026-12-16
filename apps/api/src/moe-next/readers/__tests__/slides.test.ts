/** The PowerPoint reader: slides in order with text, markdown tables, chart numbers and speaker notes, a cap with a
 *  plain note, and plain reasons for files it cannot read. Fixtures are real .pptx files built with pptxgenjs. */
import { describe, expect, it } from "vitest";
import pptxgen from "pptxgenjs";
import { strToU8, zipSync } from "fflate";
import { readSlides } from "../slides.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS, type FileInput } from "../types.js";

const MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const file = (bytes: Uint8Array, name = "deck.pptx"): FileInput => ({
  name,
  mimeType: MIME,
  bytes,
});
const build = async (make: (p: pptxgen) => void) => {
  const p = new pptxgen();
  make(p);
  return new Uint8Array((await p.write({ outputType: "arraybuffer" })) as ArrayBuffer);
};
const passagesOf = async (bytes: Uint8Array) => {
  const r = await readSlides(file(bytes));
  if (!r.ok) throw new Error(r.reason);
  return r;
};

describe("readSlides", () => {
  it("reads text, a table, a chart and speaker notes, each passage labelled with its slide", async () => {
    const bytes = await build((p) => {
      const s1 = p.addSlide();
      s1.addText("Market size", { x: 1, y: 0.5, w: 8, h: 1, fontSize: 28 });
      s1.addText("Global capacity was 237 MMT in 2023.", { x: 1, y: 2, w: 8, h: 1 });
      s1.addNotes("Say that EU share is 20 percent.");
      const s2 = p.addSlide();
      s2.addText("Revenue by region", { x: 1, y: 0.5, w: 8, h: 1 });
      s2.addTable(
        [
          [{ text: "Region" }, { text: "Revenue ($m)" }],
          [{ text: "EU" }, { text: "1,240.5" }],
          [{ text: "US" }, { text: "980" }],
        ],
        { x: 1, y: 2, w: 6 }
      );
      const s3 = p.addSlide();
      s3.addText("Price forecast", { x: 1, y: 0.5, w: 8, h: 1 });
      s3.addChart(
        p.ChartType.bar,
        [{ name: "US $/MT", labels: ["2024", "2025"], values: [581, 612.5] }],
        {
          x: 1,
          y: 1.5,
          w: 6,
          h: 4,
        }
      );
    });
    const r = await passagesOf(bytes);
    expect(r.note).toBeUndefined();
    const all = r.passages.join("\n");
    expect(r.passages.every((x) => x.length <= PASSAGE_CHARS)).toBe(true);
    // Slides in order, each labelled.
    expect(r.passages[0]).toMatch(/^Slide 1: /);
    expect(r.passages.some((x) => x.startsWith("Slide 2: "))).toBe(true);
    expect(r.passages.filter((x) => x.startsWith("Slide 3: ")).length).toBeGreaterThan(0);
    expect(all).toContain("Global capacity was 237 MMT in 2023.");
    // Table as markdown, numbers exactly as written.
    expect(all).toContain("| Region | Revenue ($m) |");
    expect(all).toContain("| --- | --- |");
    expect(all).toContain("| EU | 1,240.5 |");
    // Chart numbers.
    expect(all).toMatch(/Chart .*\(bar\)/);
    expect(all).toContain("2025 612.5");
    expect(all).toContain("2024 581");
    // Speaker notes, on the slide they belong to.
    const notesPassage = r.passages.find((x) =>
      x.includes("Notes: Say that EU share is 20 percent.")
    );
    expect(notesPassage).toMatch(/^Slide 1: /);
  });

  it("puts the slide title in the label and keeps short slides to one passage", async () => {
    const r = await passagesOf(
      await build((p) => {
        const s = p.addSlide();
        s.addText("Outlook", { x: 1, y: 1, w: 5, h: 1 });
        s.addText("Demand grows 4% a year.", { x: 1, y: 2, w: 5, h: 1 });
      })
    );
    expect(r.passages).toHaveLength(1);
    expect(r.passages[0]).toContain("Demand grows 4% a year.");
    expect(r.passages[0]).toMatch(/^Slide 1: .+: /);
  });

  it("doesn't repeat the title when the slide's first text line is the title", async () => {
    const r = await passagesOf(
      await build((p) => {
        const s = p.addSlide();
        s.addText("Subscribers", { x: 1, y: 0.5, w: 8, h: 1, fontSize: 28 });
        s.addText("Fibre subscribers reached 4.2 million.", { x: 1, y: 2, w: 8, h: 1 });
      })
    );
    expect(r.passages).toEqual(["Slide 1: Subscribers: Fibre subscribers reached 4.2 million."]);
  });

  it("splits a long slide and repeats the table header in every piece", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => [
      { text: `Product number ${i + 1}` },
      { text: `${(i + 1) * 1000}` },
    ]);
    const r = await passagesOf(
      await build((p) => {
        const s = p.addSlide();
        s.addText("Price list", { x: 1, y: 0.2, w: 5, h: 0.5 });
        s.addTable([[{ text: "Item" }, { text: "Price" }], ...rows], { x: 0.5, y: 1, w: 6 });
      })
    );
    expect(r.passages.length).toBeGreaterThan(1);
    for (const x of r.passages) {
      expect(x.length).toBeLessThanOrEqual(PASSAGE_CHARS);
      expect(x).toMatch(/^Slide 1: /);
      expect(x).toContain("| Item | Price |");
    }
    const all = r.passages.join("\n");
    expect(all).toContain("| Product number 1 | 1000 |");
    expect(all).toContain("| Product number 60 | 60000 |");
  });

  it("stops at the cap and says how far it read", async () => {
    const total = MAX_PASSAGES_PER_FILE + 20;
    const r = await passagesOf(
      await build((p) => {
        for (let i = 1; i <= total; i++) {
          const s = p.addSlide();
          s.addText(`Topic ${i}`, { x: 1, y: 0.5, w: 5, h: 1 });
          s.addText(`Point for slide ${i}: revenue was ${i * 10} million.`, {
            x: 1,
            y: 2,
            w: 8,
            h: 1,
          });
        }
      })
    );
    expect(r.passages.length).toBeLessThanOrEqual(MAX_PASSAGES_PER_FILE);
    expect(r.passages[0]).toMatch(/^Slide 1: Topic 1: /);
    expect(r.passages.at(-1)).toMatch(new RegExp(`^Slide ${MAX_PASSAGES_PER_FILE}: `));
    expect(r.note).toBe(`Read slides 1–${MAX_PASSAGES_PER_FILE} of ${total}.`);
  });

  it("says so when the slides have no text", async () => {
    const bytes = await build((p) => {
      p.addSlide();
      p.addSlide();
    });
    expect(await readSlides(file(bytes))).toEqual({
      ok: false,
      reason: "This PPTX file has no text Moe can read (its slides may be pictures).",
    });
  });

  it("gives a plain reason for bytes that are not a PowerPoint", async () => {
    for (const bytes of [
      new Uint8Array(0),
      new TextEncoder().encode("this is just a note, not a deck"),
      new Uint8Array(Array.from({ length: 300 }, (_, i) => (i * 37) % 256)),
    ]) {
      const r = await readSlides(file(bytes));
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.reason).toMatch(/PPTX/);
        expect(r.reason).not.toMatch(/Error|undefined|at \w+/);
      }
    }
  });

  it("asks for a .pptx when given the older .ppt format", async () => {
    const old = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    const r = await readSlides(file(old, "old.ppt"));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain(".pptx");
  });

  it("says so when a zip file holds no slides", async () => {
    const r = await readSlides(file(zipSync({ "word/document.xml": strToU8("<w:document/>") })));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toMatch(/slides/);
  });
});
