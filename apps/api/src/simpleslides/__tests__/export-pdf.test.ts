/**
 * A deck's PDF download (export-pdf.ts): the renderer's one-page PDFs joined in order into one document named after
 * the deck, sent the stored pages and nothing else; all or nothing (no renderer, a wrong count, a page that is not one
 * PDF page: no file); the file name and Content-Disposition it is saved under. A stub printer: no browser, no network.
 */
import { describe, expect, it, vi } from "vitest";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import {
  attachmentHeader,
  deckPdf,
  exportFileName,
  joinPdfPages,
  type DeckPdfOptions,
} from "../export-pdf.js";

/** A one-page PDF at the deck's size (960 x 540 pt) saying `text`, as the renderer prints a slide. */
async function onePage(text: string, pages = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage([960, 540]).drawText(text, { x: 40, y: 480, font });
  return Buffer.from(await doc.save());
}

const deck = {
  title: "Battery outlook – 2030",
  css: "body{margin:0}",
  slides: [
    { id: "s_cover", html: "<p>Cover</p>", refs: [], charts: [] },
    { id: "s_two", html: "<p>Two</p>", refs: [], charts: [] },
    { id: "s_src", html: "<p>Sources</p>", refs: [], charts: [], end: "sources" as const },
  ],
};

/** A printer that prints every page it is sent (or what `answer` says), and keeps what it was sent. */
function printer(answer?: (n: number) => Promise<Buffer[] | null>) {
  const sent: { css: string; slides: { html: string }[] }[] = [];
  const print = vi.fn(async (d: { css: string; slides: { html: string }[] }) => {
    sent.push(d);
    if (answer) return answer(d.slides.length);
    return Promise.all(d.slides.map((s) => onePage(s.html)));
  }) as unknown as NonNullable<DeckPdfOptions["print"]>;
  return { print, sent };
}

describe("deckPdf", () => {
  it("prints every slide (cover, pages, Sources) from the stored pages and joins them in order, one page each", async () => {
    const { print, sent } = printer();
    const pdf = await deckPdf(deck, { print });
    expect(pdf).not.toBeNull();
    // Exactly the stored css and each page's html: nothing else reaches the renderer.
    expect(sent).toEqual([{ css: deck.css, slides: deck.slides.map((s) => ({ html: s.html })) }]);
    const doc = await PDFDocument.load(pdf!);
    expect(doc.getPageCount()).toBe(3);
    for (const p of doc.getPages()) expect(p.getSize()).toEqual({ width: 960, height: 540 });
    expect(doc.getTitle()).toBe(deck.title);
    expect(doc.getCreator()).toBe("Simplesurface");
  });

  it("keeps the slides' order: page k of the PDF is slide k", async () => {
    // Pages of different sizes make the order visible from outside.
    const sized = await Promise.all(
      [500, 600, 700].map(async (w) => {
        const d = await PDFDocument.create();
        d.addPage([w, 540]);
        return Buffer.from(await d.save());
      })
    );
    const joined = await PDFDocument.load(await joinPdfPages([...sized, await onePage("D")], "T"));
    expect(joined.getPages().map((p) => p.getWidth())).toEqual([500, 600, 700, 960]);
  });

  it("is null, never a partial file, when the renderer can't print (not configured, down, refused)", async () => {
    const { print } = printer(async () => null);
    expect(await deckPdf(deck, { print })).toBeNull();
  });

  it("is null when the renderer answers the wrong number of pages", async () => {
    const { print } = printer(async (n) =>
      Promise.all(Array.from({ length: n - 1 }, () => onePage("x")))
    );
    expect(await deckPdf(deck, { print })).toBeNull();
  });

  it("is null when a page is not a PDF, or is more than one page", async () => {
    const log = vi.fn();
    const junk = printer(async (n) => [
      ...(await Promise.all(Array.from({ length: n - 1 }, () => onePage("x")))),
      Buffer.from("not a pdf"),
    ]);
    expect(await deckPdf(deck, { print: junk.print, log })).toBeNull();
    expect(log).toHaveBeenCalledWith("deck pdf could not be joined", expect.any(Object));
    const two = printer(async (n) => Promise.all(Array.from({ length: n }, () => onePage("x", 2))));
    expect(await deckPdf(deck, { print: two.print })).toBeNull();
  });

  it("asks nothing of the renderer for a deck with no slides", async () => {
    const { print, sent } = printer();
    expect(await deckPdf({ ...deck, slides: [] }, { print })).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("a deck in a look prints in it: the look's CSS (faces, ground, overrides set last) reaches the printer unchanged", async () => {
    // A look's kit CSS after the house rules, as frame.ts houseCss stores it: the browser applies the cascade itself.
    const css =
      `@font-face{font-family:"Newsreader";src:url(data:font/woff2;base64,d09GMgABAAAA)}\n` +
      `:root{--ground:#FFFFFF;--title:#14264A}\n.ss-title{font-size:34px}\n` +
      `:root{--ss-look:editorial;--ground:#F6F1E7;--title:#2B2118;--ss-font-title:"Newsreader", Georgia, serif}\n` +
      `.ss-title { font-size: 40px; font-family: var(--ss-font-title) }`;
    const { print, sent } = printer();
    expect(await deckPdf({ ...deck, css }, { print })).not.toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.css).toBe(css);
    expect(sent[0]!.slides).toEqual(deck.slides.map((s) => ({ html: s.html })));
  });
});

describe("joinPdfPages keeps a page's links (27 Nov: the Sources page's domains)", () => {
  /** A one-page PDF with a URI link annotation over a box, as Chromium prints an `<a href>`. */
  async function linkedPage(uri: string): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([960, 540]);
    const link = doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [40, 40, 200, 60],
        Border: [0, 0, 0],
        A: { Type: "Action", S: "URI", URI: PDFString.of(uri) },
      })
    );
    page.node.set(PDFName.of("Annots"), doc.context.obj([link]));
    return Buffer.from(await doc.save());
  }
  const urisOf = (doc: PDFDocument) =>
    doc.getPages().map((p) => {
      const annots = p.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      return (annots?.asArray() ?? []).map((ref) => {
        const a = doc.context.lookup(ref, PDFDict);
        const action = a.lookup(PDFName.of("A"), PDFDict);
        return (action.lookup(PDFName.of("URI")) as PDFString).decodeText();
      });
    });

  it("each page's URI link annotations survive copyPages, on their own page", async () => {
    const joined = await joinPdfPages(
      [
        await linkedPage("https://www.ehpa.org/news?id=7&lang=en"),
        await onePage("no links"),
        await linkedPage("https://www.iea.org/reports/x"),
      ],
      "Deck"
    );
    expect(urisOf(await PDFDocument.load(joined))).toEqual([
      ["https://www.ehpa.org/news?id=7&lang=en"],
      [],
      ["https://www.iea.org/reports/x"],
    ]);
  });
});

describe("exportFileName and attachmentHeader", () => {
  it("names the file after the deck, without its own extension or characters no OS takes", () => {
    expect(exportFileName("Battery outlook", "pdf")).toBe("Battery outlook.pdf");
    expect(exportFileName("Q3: EU/UK <draft>.simpleslides", "pptx")).toBe("Q3 EU UK draft.pptx");
    expect(exportFileName("  \u0007 ", "pdf")).toBe("Deck.pdf");
    expect(exportFileName("x".repeat(300), "pdf")).toBe(`${"x".repeat(120)}.pdf`);
  });

  it("sends an ASCII fallback and the exact UTF-8 name", () => {
    expect(attachmentHeader('Battery "outlook" – 2030.pdf')).toBe(
      `attachment; filename="Battery _outlook_ _ 2030.pdf"; filename*=UTF-8''Battery%20%22outlook%22%20%E2%80%93%202030.pdf`
    );
  });
});
