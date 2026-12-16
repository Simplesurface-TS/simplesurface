/**
 * Synthetic .pptx templates with a known FRAME, built in code (no binary in the repo), modelled on the archive's
 * Consulting Report: a cover, then content slides that each paint a bar across the top edge, a letter-spaced capital
 * label above the title ("01 · MARKET"), a large Calibri Light title, a hairline under it, cards, and a footer with the
 * template's own name and "02 / 04". Two grounds:
 *   light  white pages, dark-teal ink and titles, teal labels, a dark-teal cover with a teal bar down its left edge
 *   dark   near-black navy pages, pale ink, white titles, sky-blue labels and accents, a darker cover
 * Every colour is painted on the slides (no scheme references), as in the archive templates.
 */
import { strToU8, zipSync } from "fflate";

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = 12192000;
const H = 6858000;

export type FramedColours = {
  paper: string;
  ink: string;
  titleInk: string;
  eyebrowInk: string;
  accent: string;
  tint: string;
  cover: string;
  coverInk: string;
  muted: string;
};

export const LIGHT: FramedColours = {
  paper: "FFFFFF",
  ink: "0F2A2E",
  titleInk: "0F3D49",
  eyebrowInk: "2F8A8E",
  accent: "2F8A8E",
  tint: "D9E5E5",
  cover: "0F3D49",
  coverInk: "FFFFFF",
  muted: "5C7780",
};

export const DARK: FramedColours = {
  paper: "0B1320",
  ink: "DCE6F2",
  titleInk: "FFFFFF",
  eyebrowInk: "7FB3FF",
  accent: "3B82F6",
  tint: "16233A",
  cover: "050A12",
  coverInk: "FFFFFF",
  muted: "9AA7B8",
};

/** The template's own name: its cover title and its footer's words. */
const FRAMED_NAME = "Framed Template";

let id = 10;
function shape(
  x: number,
  y: number,
  w: number,
  h: number,
  o: { fill?: string; runs?: string; algn?: "r" } = {}
): string {
  id++;
  const fill = o.fill ? `<a:solidFill><a:srgbClr val="${o.fill}"/></a:solidFill>` : "<a:noFill/>";
  const body = o.runs
    ? `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/><a:p>${o.algn ? `<a:pPr algn="${o.algn}"/>` : ""}${o.runs}</a:p></p:txBody>`
    : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</p:spPr>${body}</p:sp>`;
}

function run(
  text: string,
  o: { sz: number; colour: string; font?: string; bold?: boolean; spc?: number }
): string {
  const face = o.font ?? "Calibri";
  return `<a:r><a:rPr lang="en-US" sz="${o.sz * 100}"${o.bold ? ' b="1"' : ""}${o.spc ? ` spc="${o.spc * 100}"` : ""} dirty="0"><a:solidFill><a:srgbClr val="${o.colour}"/></a:solidFill><a:latin typeface="${face}"/></a:rPr><a:t>${text}</a:t></a:r>`;
}

function page(bg: string, shapes: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join("")}</p:spTree></p:cSld></p:sld>`;
}

function cover(c: FramedColours): string {
  return page(c.cover, [
    shape(0, 0, 164592, H, { fill: c.accent }),
    shape(W * 0.07, H * 0.2, W * 0.82, 274320, {
      runs: run("STRATEGY · FRAMED", { sz: 11, colour: c.eyebrowInk, bold: true, spc: 5 }),
    }),
    shape(W * 0.07, H * 0.267, W * 0.9, 1200000, {
      runs: run(FRAMED_NAME, { sz: 60, colour: c.coverInk, font: "Calibri Light" }),
    }),
    shape(W * 0.068, H * 0.807, W * 0.09, 27432, { fill: c.accent }),
  ]);
}

function content(c: FramedColours, n: number, total: number, label: string, title: string): string {
  const card = (x: number) => [
    shape(x, 2194560, 3520440, 2400000, { fill: c.tint }),
    shape(x + 274320, 2468880, 3000000, 1500000, {
      runs: run("A card's body text, set in the template's body size.", {
        sz: 11,
        colour: c.ink,
      }),
    }),
  ];
  return page(c.paper, [
    shape(685800, 6492240, 7315200, 274320, {
      runs: run(FRAMED_NAME, { sz: 9, colour: c.muted }),
    }),
    shape(9677095, 6492240, 1828800, 274320, {
      runs: run(`${String(n).padStart(2, "0")} / ${String(total).padStart(2, "0")}`, {
        sz: 9,
        colour: c.muted,
      }),
      algn: "r",
    }),
    shape(0, 0, W, 27432, { fill: c.titleInk }),
    shape(685800, 502920, 10820095, 274320, {
      runs: run(label, { sz: 10, colour: c.eyebrowInk, bold: true, spc: 5 }),
    }),
    shape(685800, 822960, 10820095, 777240, {
      runs: run(title, { sz: 36, colour: c.titleInk, font: "Calibri Light" }),
    }),
    shape(685800, 1828800, 10820095, 7315, { fill: c.tint }),
    ...card(685800),
    ...card(4335780),
    ...card(7985760),
    shape(685800, 5000000, 10820095, 400000, {
      runs: run("A line in the accent to rank it among the painted colours.", {
        sz: 11,
        colour: c.accent,
      }),
    }),
  ]);
}

/** The template: a cover and three content slides ("EXECUTIVE SUMMARY", "01 · MARKET", "02 · OUTLOOK"). */
export function framedTemplate(c: FramedColours = LIGHT): Uint8Array {
  const slides = [
    cover(c),
    content(c, 2, 4, "EXECUTIVE SUMMARY", "Three things you need to know"),
    content(c, 3, 4, "01 · MARKET", "How large the market is today"),
    content(c, 4, 4, "02 · OUTLOOK", "Where the market goes next"),
  ];
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`
    ),
    "ppt/presentation.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst>${slides
        .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`)
        .join(
          ""
        )}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`
    ),
    "ppt/_rels/presentation.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 2}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`
        )
        .join("")}</Relationships>`
    ),
  };
  slides.forEach((xml, i) => (files[`ppt/slides/slide${i + 1}.xml`] = strToU8(xml)));
  return zipSync(files);
}
