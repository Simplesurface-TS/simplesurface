import { strFromU8, unzipSync } from "fflate";
import { readDeck, type DeckSlide } from "../moe-next/deck.js";

export type ParsedPptx = {
  slides: DeckSlide[];
  title: string;
  layoutCount: number;
  masterCount: number;
  canvas: { width: number; height: number } | null;
};

export function canvasFromPptx(bytes: Uint8Array): { width: number; height: number } | null {
  const files = unzipSync(bytes);
  const pres = files["ppt/presentation.xml"] ? strFromU8(files["ppt/presentation.xml"]) : "";
  const sldSz = /<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/i.exec(pres);
  if (!sldSz) return null;
  // EMUs → points (914400 EMU = 1 inch; Classic uses 960×540 pt for 16:9).
  const wIn = Number(sldSz[1]) / 914400;
  const hIn = Number(sldSz[2]) / 914400;
  return { width: Math.round(wIn * 72), height: Math.round(hIn * 72) };
}

export function countsFromPptx(bytes: Uint8Array): { layouts: number; masters: number } {
  const files = unzipSync(bytes);
  let layouts = 0;
  let masters = 0;
  for (const k of Object.keys(files)) {
    if (/ppt\/slideLayouts\/slideLayout\d+\.xml$/i.test(k)) layouts++;
    if (/ppt\/slideMasters\/slideMaster\d+\.xml$/i.test(k)) masters++;
  }
  return { layouts, masters };
}

/** Build a haystack for capability matching from a read slide. */
export function slideHaystack(s: DeckSlide): string {
  const parts = [
    s.title,
    ...s.texts.slice(0, 4),
    ...s.tables.slice(0, 2).map((t) => t.map((r) => r.join(" ")).join(" ")),
    ...s.charts.map((c) => `${c.type} ${c.title}`),
  ];
  return parts.join("\n").slice(0, 4000);
}

export function parsePptx(bytes: Uint8Array, filename: string): ParsedPptx {
  const slides = readDeck(bytes);
  if (!slides.length) throw new Error("pptx_no_slides");
  const { layouts, masters } = countsFromPptx(bytes);
  const canvas = canvasFromPptx(bytes);
  const base = filename
    .replace(/\.pptx$/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  const first = slides[0]?.title?.trim() || "";
  // Slide 1 title is often logo/chrome ("simplesurface"); prefer the file name then.
  const title =
    first && first.length >= 8 && !/^(simplesurface|logo|confidential)$/i.test(first)
      ? first
      : base || first || "Uploaded deck";
  return {
    slides,
    title,
    layoutCount: layouts,
    masterCount: masters,
    canvas,
  };
}
