/**
 * Synthetic .pptx templates with a known look, built in code (no binary in the repo):
 *   themed   its first master uses theme2.xml (theme1.xml is a stock-Office decoy): accent1 #C2185B, dk2 #263238,
 *            Georgia for headings and body; its slides refer to the scheme (schemeClr), as a themed template does.
 *   painted  the stock Office scheme in theme1.xml, but every slide paints explicit colours (navy #1B2A4A text and band,
 *            plum #7B1FA2 accent, lavender #EDE3F2 cards) in Verdana: the look lives on the slides, not the theme.
 * Only the parts the look reader opens are written (plus content types), so these are look fixtures, not full decks.
 */
import { strToU8, zipSync } from "fflate";

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function theme(name: string, c: Record<string, string>, major: string, minor: string): string {
  const slot = (k: string) =>
    k === "dk1" || k === "lt1"
      ? `<a:${k}><a:sysClr val="${k === "dk1" ? "windowText" : "window"}" lastClr="${c[k]}"/></a:${k}>`
      : `<a:${k}><a:srgbClr val="${c[k]}"/></a:${k}>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme ${NS} name="${name}"><a:themeElements><a:clrScheme name="${name}">${[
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
  ]
    .map(slot)
    .join(
      ""
    )}<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="${name}"><a:majorFont><a:latin typeface="${major}" panose="02040502050405020303"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${minor}" panose="02040502050405020303"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
}

const OFFICE = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "44546A",
  lt2: "E7E6E6",
  accent1: "4472C4",
  accent2: "ED7D31",
  accent3: "A5A5A5",
  accent4: "FFC000",
  accent5: "5B9BD5",
  accent6: "70AD47",
};

/** The themed template's scheme (what the reader must find). */
export const THEMED = {
  dk1: "1A1A1A",
  lt1: "FFFFFF",
  dk2: "263238",
  lt2: "ECEFF1",
  accent1: "C2185B",
  accent2: "00796B",
  accent3: "F9A825",
  accent4: "5E35B1",
  accent5: "6D4C41",
  accent6: "0288D1",
};

function sp(body: string): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>${body}</p:sp>`;
}

function slide(shapes: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`;
}

function pkg(themes: Record<string, string>, masterTheme: string, slides: string[]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`
    ),
    "ppt/presentation.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides
        .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`)
        .join(
          ""
        )}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`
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
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${NS}><p:cSld><p:spTree/></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${'<a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr>'.repeat(60)}</p:bodyStyle></p:txStyles></p:sldMaster>`
    ),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/theme" Target="../theme/${masterTheme}"/></Relationships>`
    ),
  };
  for (const [name, xml] of Object.entries(themes)) files[`ppt/theme/${name}`] = strToU8(xml);
  slides.forEach((xml, i) => (files[`ppt/slides/slide${i + 1}.xml`] = strToU8(xml)));
  return zipSync(files);
}

/** Themed: the master's theme (theme2) carries the look; slides use the scheme. */
export function themedTemplate(): Uint8Array {
  const run = (scheme: string, sz: number, text: string) =>
    `<a:r><a:rPr lang="en-US" sz="${sz}"><a:solidFill><a:schemeClr val="${scheme}"/></a:solidFill><a:latin typeface="+mj-lt"/></a:rPr><a:t>${text}</a:t></a:r>`;
  const body = (title: string) =>
    sp(
      `<p:txBody><a:bodyPr/><a:p>${run("tx2", 3200, title)}</a:p><a:p>${run("tx1", 1400, "Body text")}</a:p><a:p>${run("accent1", 1200, "KICKER")}</a:p></p:txBody>`
    );
  return pkg(
    {
      "theme1.xml": theme("Office Theme", OFFICE, "Calibri Light", "Calibri"),
      "theme2.xml": theme("Synthetic", THEMED, "Georgia", "Georgia"),
    },
    "theme2.xml",
    [slide(body("Cover")), slide(body("Market size")), slide(body("Outlook"))]
  );
}

/** Painted: stock Office theme; the slides paint navy / plum / lavender in Verdana. */
export const PAINTED = { ink: "#1B2A4A", accent: "#7B1FA2", tint: "#EDE3F2", font: "Verdana" };

/** `pale`: a light brand colour painted more than the plum (a most-used accent under 3:1 on white). */
export function paintedTemplate(pale?: string): Uint8Array {
  const run = (hex: string, sz: number, text: string) =>
    `<a:r><a:rPr lang="en-US" sz="${sz}"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill><a:latin typeface="Verdana"/></a:rPr><a:t>${text}</a:t></a:r>`;
  const fill = (hex: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="3" name="f"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></p:spPr></p:sp>`;
  const page = (title: string) =>
    slide(
      [
        fill("EDE3F2"),
        fill("EDE3F2"),
        fill("EDE3F2"),
        fill("1B2A4A"),
        fill("1B2A4A"),
        fill("7B1FA2"),
        ...(pale ? Array.from({ length: 6 }, () => fill(pale)) : []),
        sp(
          `<p:txBody><a:bodyPr/><a:p>${run("1B2A4A", 3000, title)}</a:p><a:p>${run("1B2A4A", 1400, "Body")}</a:p><a:p>${run("1B2A4A", 1400, "More body")}</a:p><a:p>${run("7B1FA2", 1100, "Kicker")}</a:p></p:txBody>`
        ),
      ].join("")
    );
  return pkg(
    { "theme1.xml": theme("Office Theme", OFFICE, "Calibri Light", "Calibri") },
    "theme1.xml",
    [page("Cover"), page("Market"), page("Outlook"), page("Risks")]
  );
}
