/**
 * An .xlsx package as its parts, read and written at the byte level. Nothing here re-saves a workbook through a
 * spreadsheet library: a part that is not changed goes back byte for byte, so whatever the engine cannot hold (charts,
 * data validation, notes, pivots) survives untouched.
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

/** Every part of the package, in the zip's own order ([Content_Types].xml stays first). */
export type Parts = Map<string, Uint8Array>;

/** The most a package may hold unpacked: a workbook past it is not unpacked at all (a zip bomb costs nothing). */
const MAX_UNPACKED = 300 * 1024 * 1024;

/** The parts, unpacked; throws for a package over MAX_UNPACKED (sizes read from the zip's directory first). */
export function readParts(bytes: Uint8Array): Parts {
  let total = 0;
  unzipSync(bytes, {
    filter: (f) => {
      total += f.originalSize;
      return false;
    },
  });
  if (total > MAX_UNPACKED) throw new Error(`the workbook unpacks to over ${MAX_UNPACKED} bytes`);
  const files = unzipSync(bytes);
  return new Map(Object.entries(files));
}

export function writeParts(parts: Parts): Uint8Array {
  const out: Zippable = {};
  for (const [name, data] of parts) out[name] = [data, { level: 6 }];
  return zipSync(out);
}

export const text = (parts: Parts, name: string): string | null => {
  const b = parts.get(name);
  return b ? strFromU8(b) : null;
};
export const setText = (parts: Parts, name: string, xml: string) => parts.set(name, strToU8(xml));

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    return ENTITIES[e] ?? m;
  });
export const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One compiled pattern per attribute name: attr runs once or more per cell, and compiling each time costs seconds. */
const attrRe = new Map<string, RegExp>();
export const attr = (tag: string, name: string): string | undefined => {
  let re = attrRe.get(name);
  if (!re) {
    re = new RegExp(`(?:^|\\s)${name.replace(/[:]/g, "\\:")}="([^"]*)"`);
    attrRe.set(name, re);
  }
  return re.exec(tag)?.[1];
};

/** A part's target, resolved against the folder of the part that names it ("worksheets/sheet1.xml" from xl/). */
function resolveTarget(target: string, base = "xl"): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base ? base.split("/") : [];
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export type SheetRef = { name: string; part: string; rid: string; sheetId: number };

/** The workbook's worksheets in tab order: name, part path, relationship id and sheetId. Chart sheets are left out. */
export function sheetsOf(parts: Parts): SheetRef[] {
  const wb = text(parts, "xl/workbook.xml");
  const rels = text(parts, "xl/_rels/workbook.xml.rels") ?? "";
  if (!wb) return [];
  const byId = new Map<string, { type: string; target: string }>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    if (id) byId.set(id, { type: attr(m[0], "Type") ?? "", target: attr(m[0], "Target") ?? "" });
  }
  const out: SheetRef[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const rid = /\s[A-Za-z0-9_]+:id="([^"]*)"/.exec(m[0])?.[1];
    const rel = rid ? byId.get(rid) : undefined;
    if (!rid || !rel || !/\/worksheet$/.test(rel.type)) continue;
    out.push({
      name: unescapeXml(attr(m[0], "name") ?? ""),
      part: resolveTarget(rel.target),
      rid,
      sheetId: Number(attr(m[0], "sheetId") ?? 0),
    });
  }
  return out;
}

/** 28 → "AB". */
export function colLetters(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * Every `<c>` element of a sheet's XML: its attributes and inner XML (undefined for a self-closing `<c .../>`). The
 * pattern stops a self-closing cell at its own `/>`, so it never runs on into the next cell.
 */
export const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
