// Native Word charts. One chart is three parts of the .docx package: the DrawingML chart (word/charts/chartN.xml, with
// the numbers cached inside it so Word and LibreOffice draw it without opening anything), a small workbook
// (word/embeddings/…xlsx) so "Edit Data" in Word works, and a relationship joining the two.
import { zipSync } from "fflate";
import { NS, REL, XML_DECL, esc, utf8 } from "./docx-xml.js";
import type { ChartSpec } from "@simplesurface/simpledoc";

const COLORS = ["2F5D8A", "D9822B", "4C9A6A", "B5483A", "7A5C99", "3AA7B8", "C9A227", "6B6B6B"];
const INK = "3A342C";
const GRID = "D9D3C7";

/** Spreadsheet column letters: 0 -> A, 25 -> Z, 26 -> AA. */
export function colLetter(i: number): string {
  let s = "";
  for (let n = i; n >= 0; n = Math.floor(n / 26) - 1) s = String.fromCharCode(65 + (n % 26)) + s;
  return s;
}

/**
 * The Excel number format for a chart's values. Values are in true units ("$16.1B" is 16100000000), so a big scale is
 * shown with Excel's thousands-scaling commas: "$"0.0,,,"B". Percent values are already in percent (12 for 12%).
 */
export function formatFor(unit: string | null, maxAbs = 0): string {
  const u = (unit ?? "").replace(/["\\]/g, "").slice(0, 4);
  if (u === "%") return 'General"%"';
  const prefix = u ? `"${u}"` : "";
  if (maxAbs >= 1e9) return `${prefix}0.0,,,"B"`;
  if (maxAbs >= 1e6) return `${prefix}0.0,,"M"`;
  if (maxAbs >= 1e4) return `${prefix}#,##0`;
  return `${prefix}General`;
}

const maxAbsOf = (spec: ChartSpec) =>
  Math.max(0, ...spec.series.flatMap((s) => s.values.map((v) => (v === null ? 0 : Math.abs(v)))));

const sheetRef = (col: number, from: number, to: number) =>
  `Sheet1!$${colLetter(col)}$${from}:$${colLetter(col)}$${to}`;

const richText = (s: string, size = 900, bold = false, color = INK) =>
  `<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}"/></a:pPr>` +
  `<a:r><a:rPr lang="en-US" sz="${size}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr>` +
  `<a:t>${esc(s)}</a:t></a:r></a:p></c:rich></c:tx>`;

const txPr = (size = 900) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}"><a:solidFill><a:srgbClr val="${INK}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

const fill = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;

function catXml(spec: ChartSpec): string {
  const n = spec.categories.length;
  const pts = spec.categories
    .map((c, i) => `<c:pt idx="${i}"><c:v>${esc(c)}</c:v></c:pt>`)
    .join("");
  return `<c:cat><c:strRef><c:f>${sheetRef(0, 2, n + 1)}</c:f><c:strCache><c:ptCount val="${n}"/>${pts}</c:strCache></c:strRef></c:cat>`;
}

function valXml(spec: ChartSpec, s: number): string {
  const n = spec.categories.length;
  const pts = spec.series[s]!.values.map((v, i) =>
    v === null ? "" : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`
  ).join("");
  return (
    `<c:val><c:numRef><c:f>${sheetRef(s + 1, 2, n + 1)}</c:f><c:numCache><c:formatCode>${esc(formatFor(spec.unit, maxAbsOf(spec)))}</c:formatCode>` +
    `<c:ptCount val="${n}"/>${pts}</c:numCache></c:numRef></c:val>`
  );
}

function serXml(spec: ChartSpec, s: number): string {
  const color = COLORS[s % COLORS.length]!;
  const tx =
    `<c:tx><c:strRef><c:f>Sheet1!$${colLetter(s + 1)}$1</c:f><c:strCache><c:ptCount val="1"/>` +
    `<c:pt idx="0"><c:v>${esc(spec.series[s]!.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`;
  const head = `<c:idx val="${s}"/><c:order val="${s}"/>${tx}`;
  if (spec.kind === "line") {
    return (
      `<c:ser>${head}<c:spPr><a:ln w="28575" cap="rnd">${fill(color)}<a:round/></a:ln></c:spPr>` +
      `<c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${fill(color)}<a:ln w="9525">${fill(color)}</a:ln></c:spPr></c:marker>` +
      `${catXml(spec)}${valXml(spec, s)}<c:smooth val="0"/></c:ser>`
    );
  }
  if (spec.kind === "pie") {
    const dpts = spec.categories
      .map(
        (_, i) =>
          `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${fill(COLORS[i % COLORS.length]!)}<a:ln w="12700">${fill("FFFFFF")}</a:ln></c:spPr></c:dPt>`
      )
      .join("");
    const lbls =
      `<c:dLbls><c:numFmt formatCode="0%" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(900)}` +
      `<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/><c:showLeaderLines val="1"/></c:dLbls>`;
    return `<c:ser>${head}${dpts}${lbls}${catXml(spec)}${valXml(spec, s)}</c:ser>`;
  }
  return (
    `<c:ser>${head}<c:spPr>${fill(color)}</c:spPr><c:invertIfNegative val="0"/>` +
    `${catXml(spec)}${valXml(spec, s)}</c:ser>`
  );
}

const axes = (spec: ChartSpec) =>
  `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>` +
  `<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>` +
  `<c:spPr><a:ln w="9525">${fill("8C867A")}</a:ln></c:spPr>${txPr(900)}<c:crossAx val="222222222"/><c:crosses val="autoZero"/>` +
  `<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
  `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>` +
  `<c:majorGridlines><c:spPr><a:ln w="6350">${fill(GRID)}</a:ln></c:spPr></c:majorGridlines>` +
  `<c:numFmt formatCode="${esc(formatFor(spec.unit, maxAbsOf(spec)))}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>` +
  `<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr(900)}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;

/** The chart part (word/charts/chartN.xml). A pie plots the first series only. */
export function chartXml(spec: ChartSpec): string {
  const used: ChartSpec = spec.kind === "pie" ? { ...spec, series: spec.series.slice(0, 1) } : spec;
  const sers = used.series.map((_, s) => serXml(used, s)).join("");
  let plot: string;
  if (used.kind === "pie") {
    plot = `<c:pieChart><c:varyColors val="1"/>${sers}<c:firstSliceAng val="0"/></c:pieChart>`;
  } else if (used.kind === "line") {
    plot =
      `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/>` +
      `<c:axId val="111111111"/><c:axId val="222222222"/></c:lineChart>${axes(used)}`;
  } else {
    plot =
      `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${sers}<c:gapWidth val="80"/>` +
      `<c:axId val="111111111"/><c:axId val="222222222"/></c:barChart>${axes(used)}`;
  }
  const title = used.title
    ? `<c:title>${richText(used.title, 1200, true)}<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    : `<c:autoTitleDeleted val="1"/>`;
  const legend =
    used.kind === "pie" || used.series.length > 1
      ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${txPr(900)}</c:legend>`
      : "";
  return (
    XML_DECL +
    `<c:chartSpace xmlns:c="${NS.c}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><c:date1904 val="0"/><c:roundedCorners val="0"/>` +
    `<c:chart>${title}<c:plotArea><c:layout/>${plot}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr>` +
    `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>` +
    `<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`
  );
}

export function chartRelsXml(workbookFile: string): string {
  return (
    XML_DECL +
    `<Relationships xmlns="${NS.rels}"><Relationship Id="rId1" Type="${REL.package}" Target="../embeddings/${esc(workbookFile)}"/></Relationships>`
  );
}

/** The embedded workbook: Sheet1 with categories down column A and one series per column after it. */
export function workbookBytes(spec: ChartSpec): Uint8Array {
  const used = spec.kind === "pie" ? spec.series.slice(0, 1) : spec.series;
  const strings: string[] = [];
  const sIdx = (s: string) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const sCell = (ref: string, s: string) => `<c r="${ref}" t="s"><v>${sIdx(s)}</v></c>`;
  const rows: string[] = [];
  rows.push(
    `<row r="1">${used.map((s, i) => sCell(`${colLetter(i + 1)}1`, s.name)).join("")}</row>`
  );
  spec.categories.forEach((cat, r) => {
    const cells = [sCell(`A${r + 2}`, cat)];
    used.forEach((s, i) => {
      const v = s.values[r];
      if (v !== null && v !== undefined)
        cells.push(`<c r="${colLetter(i + 1)}${r + 2}"><v>${v}</v></c>`);
    });
    rows.push(`<row r="${r + 2}">${cells.join("")}</row>`);
  });
  const last = `${colLetter(used.length)}${spec.categories.length + 1}`;
  const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": utf8(
      XML_DECL +
        `<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`
    ),
    "_rels/.rels": utf8(
      XML_DECL +
        `<Relationships xmlns="${NS.rels}"><Relationship Id="rId1" Type="${REL.officeDocument}" Target="xl/workbook.xml"/></Relationships>`
    ),
    "xl/workbook.xml": utf8(
      XML_DECL +
        `<workbook xmlns="${sheetNs}" xmlns:r="${NS.r}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`
    ),
    "xl/_rels/workbook.xml.rels": utf8(
      XML_DECL +
        `<Relationships xmlns="${NS.rels}"><Relationship Id="rId1" Type="${REL.worksheet}" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${REL.sharedStrings}" Target="sharedStrings.xml"/></Relationships>`
    ),
    "xl/worksheets/sheet1.xml": utf8(
      XML_DECL +
        `<worksheet xmlns="${sheetNs}"><dimension ref="A1:${last}"/><sheetData>${rows.join("")}</sheetData></worksheet>`
    ),
    "xl/sharedStrings.xml": utf8(
      XML_DECL +
        `<sst xmlns="${sheetNs}" count="${strings.length}" uniqueCount="${strings.length}">` +
        strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("") +
        `</sst>`
    ),
  };
  return zipSync(files, { level: 6 });
}

/** The inline picture of a chart for a paragraph run. `rid` is the document relationship to the chart part. */
export function chartDrawingXml(rid: string, docPrId: number, name: string, descr: string): string {
  const cx = 5731510; // the text width of an A4 page with 2.54 cm margins
  const cy = 3200400;
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="${esc(name)}" descr="${esc(descr)}"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" r:id="${rid}"/></a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
}
