// The fixed parts of the .docx package: styles, list definitions, settings, footer, document properties.
// Element order inside each part follows the OOXML schema (Word is strict about it; LibreOffice is not).
import { NS, XML_DECL, esc } from "./docx-xml.js";

export const FONT = "Calibri";
const MONO = "Consolas";
const INK = "2B2620";
const MUTED = "6B6558";
const LINK = "0563C1";
/** The cream of the app's paper, used for the table header row. */
export const HEADER_FILL = "F1E9DA";
export const BORDER = "BDB5A5";

const rFonts = (f: string) =>
  `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="Yu Gothic" w:cs="${f}"/>`;

interface ParaStyle {
  id: string;
  name: string;
  basedOn?: string;
  next?: string;
  ppr?: string;
  rpr?: string;
  outline?: number;
}

const para = (s: ParaStyle) =>
  `<w:style w:type="paragraph" w:styleId="${s.id}"><w:name w:val="${s.name}"/>` +
  (s.basedOn ? `<w:basedOn w:val="${s.basedOn}"/>` : "") +
  (s.next ? `<w:next w:val="${s.next}"/>` : "") +
  `<w:uiPriority w:val="${s.outline !== undefined || s.id === "Title" ? 9 : 34}"/><w:qFormat/>` +
  (s.ppr || s.outline !== undefined
    ? `<w:pPr>${s.ppr ?? ""}${s.outline !== undefined ? `<w:outlineLvl w:val="${s.outline}"/>` : ""}</w:pPr>`
    : "") +
  (s.rpr ? `<w:rPr>${s.rpr}</w:rPr>` : "") +
  `</w:style>`;

const heading = (n: number, size: number, before: number, after: number) =>
  para({
    id: `Heading${n}`,
    name: `heading ${n}`,
    basedOn: "Normal",
    next: "Normal",
    outline: n - 1,
    ppr: `<w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/>`,
    rpr: `<w:b/><w:bCs/><w:color w:val="${INK}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
  });

export function stylesXml(): string {
  return (
    XML_DECL +
    `<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr>${rFonts(FONT)}<w:sz w:val="22"/><w:szCs w:val="22"/>` +
    `<w:lang w:val="en-US" w:eastAsia="ja-JP" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>` +
    `<w:rPr><w:color w:val="${INK}"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>` +
    `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>` +
    `<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    para({
      id: "Title",
      name: "Title",
      basedOn: "Normal",
      next: "Normal",
      ppr: `<w:keepNext/><w:spacing w:before="0" w:after="240" w:line="240" w:lineRule="auto"/><w:contextualSpacing/>`,
      rpr: `<w:b/><w:bCs/><w:color w:val="${INK}"/><w:sz w:val="52"/><w:szCs w:val="52"/>`,
    }) +
    heading(1, 36, 360, 120) +
    heading(2, 30, 320, 100) +
    heading(3, 26, 240, 80) +
    heading(4, 24, 200, 60) +
    para({
      id: "ListParagraph",
      name: "List Paragraph",
      basedOn: "Normal",
      ppr: `<w:spacing w:after="60"/>`,
    }) +
    para({
      id: "Quote",
      name: "Quote",
      basedOn: "Normal",
      next: "Normal",
      ppr: `<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="D9822B"/></w:pBdr><w:ind w:left="360"/>`,
      rpr: `<w:i/><w:iCs/><w:color w:val="${MUTED}"/>`,
    }) +
    para({
      id: "Code",
      name: "Code",
      basedOn: "Normal",
      ppr: `<w:shd w:val="clear" w:color="auto" w:fill="F4F1EA"/><w:spacing w:after="0" w:line="260" w:lineRule="auto"/>`,
      rpr: `${rFonts(MONO)}<w:sz w:val="20"/><w:szCs w:val="20"/>`,
    }) +
    para({
      id: "TableText",
      name: "Table Text",
      basedOn: "Normal",
      ppr: `<w:spacing w:before="40" w:after="40" w:line="252" w:lineRule="auto"/>`,
      rpr: `<w:sz w:val="20"/><w:szCs w:val="20"/>`,
    }) +
    para({
      id: "Caption",
      name: "caption",
      basedOn: "Normal",
      next: "Normal",
      ppr: `<w:spacing w:before="40" w:after="200"/>`,
      rpr: `<w:color w:val="${MUTED}"/><w:sz w:val="18"/><w:szCs w:val="18"/>`,
    }) +
    para({
      id: "Footer",
      name: "footer",
      basedOn: "Normal",
      ppr: `<w:spacing w:after="0"/><w:jc w:val="center"/>`,
      rpr: `<w:color w:val="${MUTED}"/><w:sz w:val="18"/><w:szCs w:val="18"/>`,
    }) +
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>` +
    `<w:rPr><w:color w:val="${LINK}"/><w:u w:val="single"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="Citation"><w:name w:val="Citation"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/>` +
    `<w:rPr><w:color w:val="${LINK}"/><w:vertAlign w:val="superscript"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="InlineCode"><w:name w:val="Inline Code"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/>` +
    `<w:rPr>${rFonts(MONO)}<w:sz w:val="20"/><w:szCs w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F4F1EA"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:styleId="ReportTable"><w:name w:val="Report Table"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="59"/>` +
    `<w:tblPr><w:tblBorders>` +
    ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="${BORDER}"/>`)
      .join("") +
    `</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `</w:styles>`
  );
}

/** Level 0 of a bullet list is a solid dot; deeper levels alternate. */
const BULLETS = ["•", "–", "▪"];
const NUM_FORMATS = ["decimal", "lowerLetter", "lowerRoman"];

/** abstractNum 0 = bullets, abstractNum 1 = numbers. `lists` are the numbered lists (numId 2…) with their start. */
export function numberingXml(lists: { numId: number; ilvl: number; start: number }[]): string {
  const lvls = (kind: "bullet" | "number") =>
    Array.from({ length: 9 }, (_, i) => {
      const left = 720 + i * 360;
      const fmt = kind === "bullet" ? "bullet" : NUM_FORMATS[i % 3]!;
      const text = kind === "bullet" ? BULLETS[i % 3]! : `%${i + 1}.`;
      return (
        `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
        `<w:pPr><w:ind w:left="${left}" w:hanging="360"/></w:pPr></w:lvl>`
      );
    }).join("");
  return (
    XML_DECL +
    `<w:numbering xmlns:w="${NS.w}">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls("bullet")}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls("number")}</w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` +
    lists
      .map(
        (l) =>
          `<w:num w:numId="${l.numId}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${l.ilvl}"><w:startOverride w:val="${l.start}"/></w:lvlOverride></w:num>`
      )
      .join("") +
    `</w:numbering>`
  );
}

export const settingsXml = () =>
  XML_DECL +
  `<w:settings xmlns:w="${NS.w}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>` +
  `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

export const footerXml = () =>
  XML_DECL +
  `<w:ftr xmlns:w="${NS.w}" xmlns:r="${NS.r}"><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>` +
  `<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`;

export const coreXml = (title: string, now: Date) =>
  XML_DECL +
  `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" ` +
  `xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
  `<dc:title>${esc(title)}</dc:title><dc:creator>simplesurface</dc:creator>` +
  `<dcterms:created xsi:type="dcterms:W3CDTF">${now.toISOString().replace(/\.\d+Z$/, "Z")}</dcterms:created>` +
  `<dcterms:modified xsi:type="dcterms:W3CDTF">${now.toISOString().replace(/\.\d+Z$/, "Z")}</dcterms:modified></cp:coreProperties>`;

export const appXml = () =>
  XML_DECL +
  `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>simplesurface</Application></Properties>`;
