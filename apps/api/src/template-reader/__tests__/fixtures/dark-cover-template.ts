/**
 * Synthetic .pptx templates with a dark full-bleed cover over a light master, built in code (no binary in the repo).
 * Modelled on two of the staging walk's templates (26 Nov), which a person's look read as "light cover":
 *   battery     (template 02) the master's ground is the scheme's bg1 (white, by bgRef), the title layout sets none;
 *               every slide paints a near-black navy rectangle across the whole page (srgbClr), white titles, blue and
 *               amber accents. The template's cover is the same dark navy, full-bleed.
 *   coldChain   (template 08) the master's ground is the scheme's bg2 (a pale grey); the cover paints the whole page in
 *               the scheme's tx2 (a navy, schemeClr), a gold rule and a slab-serif title; content slides are pale grey.
 * Only the parts the look and frame readers open are written (plus content types): look fixtures, not full decks.
 */
import { strToU8, zipSync } from "fflate";

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = 12192000;
const H = 6858000;

type Scheme = Record<
  | "dk1"
  | "lt1"
  | "dk2"
  | "lt2"
  | "accent1"
  | "accent2"
  | "accent3"
  | "accent4"
  | "accent5"
  | "accent6",
  string
>;

function theme(c: Scheme, major: string, minor: string): string {
  const slot = (k: keyof Scheme) => `<a:${k}><a:srgbClr val="${c[k]}"/></a:${k}>`;
  const keys: (keyof Scheme)[] = [
    "dk1",
    "lt1",
    "dk2",
    "lt2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme ${NS} name="T"><a:themeElements><a:clrScheme name="T">${keys.map(slot).join("")}<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="T"><a:majorFont><a:latin typeface="${major}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${minor}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
}

let id = 10;
/** A rectangle: `fill` is an srgbClr hex, or "scheme:<val>" for a schemeClr. */
function rect(
  x: number,
  y: number,
  w: number,
  h: number,
  o: { fill?: string; runs?: string } = {}
): string {
  id++;
  const fill = o.fill
    ? o.fill.startsWith("scheme:")
      ? `<a:solidFill><a:schemeClr val="${o.fill.slice(7)}"/></a:solidFill>`
      : `<a:solidFill><a:srgbClr val="${o.fill}"/></a:solidFill>`
    : "<a:noFill/>";
  const body = o.runs
    ? `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/><a:p>${o.runs}</a:p></p:txBody>`
    : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}<a:ln><a:noFill/></a:ln></p:spPr>${body}</p:sp>`;
}

function run(text: string, o: { sz: number; colour: string; font: string; bold?: boolean }) {
  return `<a:r><a:rPr lang="en-US" sz="${o.sz * 100}"${o.bold ? ' b="1"' : ""} dirty="0"><a:solidFill><a:srgbClr val="${o.colour}"/></a:solidFill><a:latin typeface="${o.font}"/></a:rPr><a:t>${text}</a:t></a:r>`;
}

/** A slide: `bg` its own p:bg (srgbClr hex), or none (the master's shows, under what the slide paints). */
function slide(shapes: string[], bg?: string): string {
  const own = bg
    ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}><p:cSld>${own}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join("")}</p:spTree></p:cSld></p:sld>`;
}

function pkg(o: { theme: string; masterBg: string; slides: string[] }): Uint8Array {
  const { slides } = o;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`
    ),
    "ppt/presentation.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides
        .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`)
        .join(
          ""
        )}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`
    ),
    "ppt/_rels/presentation.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 2}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`
        )
        .join("")}</Relationships>`
    ),
    "ppt/slideMasters/slideMaster1.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${NS}><p:cSld><p:bg>${o.masterBg}</p:bg><p:spTree/></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3600"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`
    ),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`
    ),
    // The title layout sets no ground of its own: the master's shows through.
    "ppt/slideLayouts/slideLayout1.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS} type="title"><p:cSld name="Title Slide"><p:spTree/></p:cSld></p:sldLayout>`
    ),
    "ppt/theme/theme1.xml": strToU8(o.theme),
  };
  slides.forEach((xml, i) => (files[`ppt/slides/slide${i + 1}.xml`] = strToU8(xml)));
  return zipSync(files);
}

/** Template 02's colours: near-black navy pages, white titles, blue and amber accents. */
export const BATTERY = {
  page: "070E1C",
  title: "FFFFFF",
  ink: "DCE3EE",
  accent: "3B82F6",
  accent2: "5EA0FF",
  amber: "FFC24B",
};

export function batteryTemplate(): Uint8Array {
  const c = BATTERY;
  const face = "IBM Plex Sans";
  const ground = () => rect(0, 0, W, H, { fill: c.page });
  const content = (n: number, label: string, title: string) =>
    slide([
      ground(),
      rect(685800, 457200, 10820095, 274320, {
        runs: run(label, { sz: 10, colour: c.accent2, font: "IBM Plex Mono", bold: true }),
      }),
      rect(685800, 777240, 10820095, 777240, {
        runs: run(title, { sz: 32, colour: c.title, font: face, bold: true }),
      }),
      rect(685800, 2194560, 10820095, 1600000, {
        runs: run("Grid-scale storage body text in the template's own ink colour.", {
          sz: 14,
          colour: c.ink,
          font: "Inter",
        }),
      }),
      rect(685800, 4200000, 3200000, 900000, { fill: c.accent }),
      rect(4200000, 4200000, 3200000, 900000, { fill: c.amber }),
      rect(685800, 5300000, 10820095, 400000, {
        runs: run("A line in the accent to rank it among the painted colours.", {
          sz: 12,
          colour: c.accent,
          font: "Inter",
        }),
      }),
      rect(9677095, 6400000, 1828800, 274320, {
        runs: run(`0${n} / 04`, { sz: 9, colour: c.ink, font: "IBM Plex Mono" }),
      }),
    ]);
  return pkg({
    theme: theme(
      {
        dk1: "000000",
        lt1: "FFFFFF",
        dk2: "1F2937",
        lt2: "F3F4F6",
        accent1: c.accent,
        accent2: c.amber,
        accent3: c.accent2,
        accent4: "F5A524",
        accent5: "22C55E",
        accent6: "A855F7",
      },
      face,
      "Inter"
    ),
    masterBg: `<p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef>`,
    slides: [
      slide([
        ground(),
        rect(W * 0.07, H * 0.22, W * 0.8, 274320, {
          runs: run("GRID-SCALE STORAGE · 2026", {
            sz: 11,
            colour: c.accent2,
            font: "IBM Plex Mono",
            bold: true,
          }),
        }),
        rect(W * 0.07, H * 0.3, W * 0.86, 1400000, {
          runs: run("Battery storage on the grid", {
            sz: 54,
            colour: c.title,
            font: face,
            bold: true,
          }),
        }),
        rect(W * 0.07, H * 0.55, W * 0.86, 900000, {
          runs: run("Where the market goes next", { sz: 40, colour: c.accent2, font: face }),
        }),
      ]),
      content(2, "01 · MARKET", "How large the market is today"),
      content(3, "02 · COST", "What a megawatt-hour costs to store"),
      content(4, "03 · OUTLOOK", "Where the market goes next"),
    ],
  });
}

/** Template 08's colours: a navy cover (the scheme's tx2) with a gold rule, pale grey content pages. */
export const COLD_CHAIN = {
  navy: "0F2240",
  pale: "EAEEF2",
  gold: "B8975A",
  rust: "B04730",
  slate: "5B6B85",
  ink: "1B2A40",
};

export function coldChainTemplate(): Uint8Array {
  const c = COLD_CHAIN;
  const slab = "Roboto Slab";
  const content = (n: number, label: string, title: string) =>
    slide(
      [
        rect(685800, 457200, 10820095, 274320, {
          runs: run(label, { sz: 10, colour: c.rust, font: "Arimo", bold: true }),
        }),
        rect(685800, 777240, 10820095, 777240, {
          runs: run(title, { sz: 32, colour: c.navy, font: slab, bold: true }),
        }),
        rect(685800, 1700000, 10820095, 27432, { fill: c.gold }),
        rect(685800, 2194560, 10820095, 1600000, {
          runs: run("Cold-chain body text in the template's own ink colour.", {
            sz: 14,
            colour: c.ink,
            font: "Arimo",
          }),
        }),
        rect(685800, 4200000, 3200000, 900000, { fill: c.slate }),
        rect(9677095, 6400000, 1828800, 274320, {
          runs: run(`0${n} / 04`, { sz: 9, colour: c.slate, font: "Arimo" }),
        }),
      ],
      c.pale
    );
  return pkg({
    theme: theme(
      {
        dk1: "000000",
        lt1: "FFFFFF",
        dk2: c.navy,
        lt2: c.pale,
        accent1: "2A3A55",
        accent2: c.gold,
        accent3: c.rust,
        accent4: c.slate,
        accent5: "8C9BB0",
        accent6: "3E5C76",
      },
      slab,
      "Arimo"
    ),
    masterBg: `<p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill><a:effectLst/></p:bgPr>`,
    slides: [
      slide([
        rect(0, 0, W, H, { fill: "scheme:tx2" }),
        rect(W * 0.07, H * 0.2, W * 0.1, 45720, { fill: c.gold }),
        rect(W * 0.07, H * 0.28, W * 0.86, 1400000, {
          runs: run("Cold-chain logistics in India", {
            sz: 52,
            colour: "FFFFFF",
            font: slab,
            bold: true,
          }),
        }),
        rect(W * 0.07, H * 0.55, W * 0.86, 600000, {
          runs: run("A board paper for the investment committee", {
            sz: 20,
            colour: c.gold,
            font: "Arimo",
          }),
        }),
      ]),
      content(2, "01 · DEMAND", "How much produce spoils today"),
      content(3, "02 · CAPACITY", "Where the cold stores are"),
      content(4, "03 · RETURNS", "What a cold store earns"),
    ],
  });
}
