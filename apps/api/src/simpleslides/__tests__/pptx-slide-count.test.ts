/**
 * The deck's PowerPoint has exactly the slides the deck shows (26 Nov, staging: a 6-slide deck in a workspace template
 * look opened as an 8-slide PPTX). Not the template's own slides: the export never opens the template's package (the
 * workspace look carries its colours, faces and logo as CSS; the file is written fresh by pptxgenjs). The two extra
 * slides were the one Sources page continued onto two more slides (pptx-sources.ts): now one slide per Sources page,
 * as the deck shows it, every source in full in its notes. Hidden slides are left out (shared shownDeck). Download and
 * Open as PPTX share this converter (routes/documents/simpleslides.ts pptxOf). Stub renderer: no browser, no network.
 */
import fs from "node:fs";
import path from "node:path";
import posix from "node:path/posix";
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { DrawnPage, SimpleDeck } from "@simplesurface/shared";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { paintedTemplate } from "../../template-reader/__tests__/fixtures/synthetic-template.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import { sourceName, sourcesPages, type SourceRef } from "../assemble.js";
import { inWorkspaceLooks, wsLookId, type WorkspaceLook } from "../bench/workspace-looks.js";
import type { SlideKit } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";

const WS = "33333333-3333-4333-8333-333333333333";
const OWN = "TEMPLATE OWN SLIDE";
const EMU = 914400;
const SLIDE_W = 13.333 * EMU;
const SLIDE_H = 7.5 * EMU;

/**
 * A customer's template as a full package with slides of its own: the painted fixture's four slides, a fifth with
 * words no deck has, and the presentation part, its rels and content types that list all five.
 */
function templateWithOwnSlides(): Uint8Array {
  const parts = unzipSync(paintedTemplate());
  const NS =
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  parts["ppt/slides/slide5.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${OWN}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  );
  const ids = [1, 2, 3, 4, 5];
  parts["ppt/presentation.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${ids
      .map((n) => `<p:sldId id="${255 + n}" r:id="rId${n + 1}"/>`)
      .join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`
  );
  parts["ppt/_rels/presentation.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${ids
      .map(
        (n) =>
          `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`
      )
      .join("")}</Relationships>`
  );
  return zipSync(parts);
}

const look: WorkspaceLook = {
  id: wsLookId("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
  rec: templateToLook(templateWithOwnSlides(), "Acme.pptx").record,
  logo: null,
  sourceDocumentId: null,
  createdAt: new Date(0).toISOString(),
};

const raw = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "layouts", "heatpump-b.json"), "utf8")
) as { deck: SimpleDeck; kit: SlideKit; layouts: unknown[] };
const layouts = raw.layouts.map(readDrawnPage) as DrawnPage[];

/** Forty sources: the deck's one Sources page lists them all; drawn wrapped they once needed three slides. */
const TITLES = [
  "Regulatory framework for the promotion of heat pumps in the European Union",
  "Decarbonizing heat in the European buildings sector: options, progress and challenges",
  "Heat pump sales drop 21% in 2024, leading to thousands of European job losses - European Heat Pump Association",
  "Technology: Heat pumps – Global Energy Review 2026 – Analysis - IEA",
  "Current market development of heat pumps: opportunities for the real estate industry - PAUL Tech DE",
];
const refs: SourceRef[] = Array.from({ length: 40 }, (_, i) => {
  const t = `${TITLES[i % TITLES.length]} (${i + 1})`;
  return {
    key: `u:${i}`,
    name: sourceName(t),
    full: sourceName(t, null, false, true),
    publisher: "EHPA",
    year: "2025",
    host: "ehpa.org",
  };
});
const [sourcesPage] = sourcesPages([refs], paletteOf("classic"));

/**
 * The deck as stored: heatpump-b in the template's look (the look's kit CSS after the house rules), its Sources page
 * listing forty sources, and a hidden page among the shown ones (six shown, seven stored).
 */
function storedDeck(): SimpleDeck {
  const deck = structuredClone(raw.deck);
  const end = deck.slides.length - 1;
  deck.slides[end] = {
    ...deck.slides[end]!,
    html: deck.slides[end]!.html.replace(
      /<main class="ss-body">[\s\S]*<\/main>/,
      `<main class="ss-body">${sourcesPage!.body}</main>`
    ),
  };
  deck.slides.splice(2, 0, { ...deck.slides[1]!, id: "hidden-page", hidden: true });
  return { ...deck, css: `${deck.css}\n${look.rec.kit.css}` };
}

const none = (async () => null) as unknown;
const placedOpts: DeckPptxOptions = {
  kit: { ...raw.kit, look: look.id },
  layout: (async (d: { slides: unknown[] }) =>
    d.slides.length === layouts.length ? layouts : null) as unknown as DeckPptxOptions["layout"],
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
};
const htmlOnlyOpts: DeckPptxOptions = {
  ...placedOpts,
  layout: none as DeckPptxOptions["layout"],
};

const exported = (opts: DeckPptxOptions) =>
  inWorkspaceLooks(WS, [look], async () =>
    unzipSync(new Uint8Array(await deckPptx(storedDeck(), opts)))
  );

const slideNo = (k: string) => Number(/(\d+)\.xml$/.exec(k)![1]);
const slidePartsOf = (files: Record<string, Uint8Array>) =>
  Object.keys(files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => slideNo(a) - slideNo(b));

/** Every package relationship (but external links) names a part the package holds. */
function danglingRels(files: Record<string, Uint8Array>): string[] {
  const out: string[] = [];
  for (const rels of Object.keys(files).filter((k) => k.endsWith(".rels"))) {
    // `ppt/slides/_rels/slide1.xml.rels` describes `ppt/slides/slide1.xml`: targets resolve from `ppt/slides/`.
    const dir = posix.dirname(posix.dirname(rels));
    for (const m of strFromU8(files[rels]!).matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = m[0];
      if (/TargetMode="External"/.test(tag)) continue;
      const target = /Target="([^"]+)"/.exec(tag)![1]!;
      const part = target.startsWith("/")
        ? target.slice(1)
        : posix.normalize(posix.join(dir === "." ? "" : dir, target));
      if (!files[part]) out.push(`${rels} -> ${target}`);
    }
  }
  return out;
}

describe.each([
  ["placed from the browser's layout", placedOpts],
  ["laid out from the HTML (no renderer)", htmlOnlyOpts],
])("a 6-slide deck in a template look with slides of its own, %s", (_, opts) => {
  it("has exactly the deck's six shown slides, listed once each and nothing else", async () => {
    const files = await exported(opts);
    const slides = slidePartsOf(files);
    expect(slides).toEqual([1, 2, 3, 4, 5, 6].map((n) => `ppt/slides/slide${n}.xml`));

    // presentation.xml's sldIdLst: six slides, each its rel to a slide part the package holds, in order.
    const pres = strFromU8(files["ppt/presentation.xml"]!);
    const presRels = strFromU8(files["ppt/_rels/presentation.xml.rels"]!);
    const relTarget = new Map(
      [...presRels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [
        /Id="([^"]+)"/.exec(m[0])![1]!,
        /Target="([^"]+)"/.exec(m[0])![1]!,
      ])
    );
    const listed = [...pres.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)].map(
      (m) => `ppt/${relTarget.get(m[1]!)}`
    );
    expect(listed).toEqual(slides);
    // presentation.xml.rels names no slide beyond them.
    const slideRels = [...presRels.matchAll(/Target="(slides\/slide\d+\.xml)"/g)].map(
      (m) => `ppt/${m[1]}`
    );
    expect(slideRels.sort((a, b) => slideNo(a) - slideNo(b))).toEqual(slides);
    // [Content_Types].xml: an override for each of those slides and no other.
    const types = strFromU8(files["[Content_Types].xml"]!);
    const typed = [...types.matchAll(/PartName="\/(ppt\/slides\/slide\d+\.xml)"/g)].map(
      (m) => m[1]!
    );
    expect(typed.sort((a, b) => slideNo(a) - slideNo(b))).toEqual(slides);
    for (const m of types.matchAll(/<Override PartName="\/([^"]+)"/g))
      expect(files[m[1]!], `[Content_Types].xml names ${m[1]}`).toBeDefined();
  });

  it("opens structurally: every relationship's target is in the package", async () => {
    expect(danglingRels(await exported(opts))).toEqual([]);
  });

  it("carries none of the template's own slides or the hidden page", async () => {
    const files = await exported(opts);
    const all = slidePartsOf(files)
      .map((k) => strFromU8(files[k]!))
      .join("");
    expect(all).not.toContain(OWN);
    expect(Object.values(files).some((v) => strFromU8(v).includes(OWN))).toBe(false);
  });
});

describe("the Sources page in the template look's PowerPoint", () => {
  it("is one slide, every shape inside it, every source in full in its notes", async () => {
    const files = await exported(placedOpts);
    const xml = strFromU8(files["ppt/slides/slide6.xml"]!);
    expect(xml).toContain("Sources");
    for (const m of xml.matchAll(
      /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g
    )) {
      const [x, y, w, h] = m.slice(1).map(Number) as [number, number, number, number];
      // The list's shapes (below the page's header, which is placed as the browser draws it).
      if (y < SLIDE_H / 6) continue;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(SLIDE_W + 1);
      expect(y + h).toBeLessThanOrEqual(SLIDE_H + 1);
    }
    // Numbered 01 to 40 on the slide itself.
    expect(xml).toContain("<a:t>40</a:t>");
    const notesRel = strFromU8(files["ppt/slides/_rels/slide6.xml.rels"]!);
    const notesPart = /Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/.exec(notesRel)![1]!;
    const notes = strFromU8(files[`ppt/notesSlides/${notesPart}`]!);
    for (const r of refs) expect(notes).toContain((r.full ?? r.name).replace(/&/g, "&amp;"));
  });
});
