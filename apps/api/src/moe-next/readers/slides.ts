// Reads a PowerPoint (.pptx) into passages Moe can quote: one or more per slide, each starting "Slide 4: Market size:".
// The slide reading itself (order, titles, text boxes, tables, the numbers behind charts) is deck.ts; this file adds the
// passage shape, markdown tables, speaker notes and the cap.
import { strFromU8, unzipSync } from "fflate";
import {
  chartText,
  paragraphs,
  readDeck,
  relTargets,
  resolvePath,
  type DeckSlide,
} from "../deck.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS, type FileReader } from "./types.js";

const CANT_OPEN =
  "Moe couldn't open this PPTX file. The file may be damaged, or it may not be a .pptx file.";
const OLD_FORMAT =
  "This looks like an older slides (.ppt) file, or one protected by a password. Moe can read .pptx files: save it as .pptx and attach it again.";
const NO_TEXT = "This PPTX file has no text Moe can read (its slides may be pictures).";
const NO_SLIDES = "Moe couldn't find any slides in this file. Is it a PPTX file?";

/** Cuts text into pieces of at most `room` characters, at a line break, " | ", "; " or space where it can, so a
 *  number is not cut in half. */
function splitLong(text: string, room: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > room) {
    const head = rest.slice(0, room);
    let cut = -1;
    for (const sep of ["\n", " | ", "; ", " "]) {
      const at = head.lastIndexOf(sep);
      if (at > room / 2) {
        cut = at + (sep === " | " || sep === "; " ? sep.trimEnd().length : sep.length);
        break;
      }
    }
    if (cut < 0) cut = room;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

const cell = (s: string) => s.replace(/\|/g, "\\|");

/** A table as markdown, split into pieces of at most `room` characters. The header row is repeated in every piece
 *  so a piece can be quoted on its own. */
function tableBlocks(table: string[][], room: number): string[] {
  const rows = table.filter((r) => r.some((c) => c));
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (!rows.length || !cols) return [];
  const line = (r: string[]) =>
    `| ${Array.from({ length: cols }, (_, i) => cell(r[i] ?? "")).join(" | ")} |`;
  const head = `${line(rows[0])}\n| ${Array(cols).fill("---").join(" | ")} |`;
  const repeat = head.length <= room / 2;
  const out: string[] = [];
  let cur = head;
  for (const r of rows.slice(1)) {
    const l = line(r).slice(0, room - (repeat ? head.length : 0) - 1);
    if (cur.length + 1 + l.length > room) {
      out.push(cur);
      cur = repeat ? head : "";
    }
    cur = cur ? `${cur}\n${l}` : l;
  }
  out.push(cur);
  return out.flatMap((t) => (t.length > room ? splitLong(t, room) : [t]));
}

/** The words of each slide's speaker notes, by slide file path. Empty when the file has none or they can't be read. */
function readNotes(bytes: Uint8Array, slides: DeckSlide[]): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const files = unzipSync(bytes, {
      filter: (f) =>
        /^ppt\/slides\/_rels\/[^/]+\.rels$/.test(f.name) ||
        /^ppt\/notesSlides\/[^/]+\.xml$/.test(f.name),
    });
    for (const s of slides) {
      const rels = files[s.path.replace(/slides\/([^/]+)$/, "slides/_rels/$1.rels")];
      if (!rels) continue;
      const rel = [...relTargets(strFromU8(rels)).values()].find((r) =>
        r.type.endsWith("/notesSlide")
      );
      const xml = rel && files[resolvePath(s.path, rel.target)];
      if (!xml) continue;
      const lines: string[] = [];
      for (const sp of strFromU8(xml).matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
        const ph = /<p:ph [^>]*type="(\w+)"/.exec(sp[1])?.[1];
        if (ph && ["sldImg", "sldNum", "hdr", "dt", "ftr"].includes(ph)) continue;
        lines.push(...paragraphs(sp[1]));
      }
      if (lines.length) out.set(s.path, lines.join("\n"));
    }
  } catch {
    // Notes are a bonus; the slides themselves were already read.
  }
  return out;
}

/** One slide as passages, each at most PASSAGE_CHARS and each starting with where it sits ("Slide 4: Market size:"). */
function slideToPassages(s: DeckSlide, notes: string | undefined): string[] {
  const title = s.title.replace(/\s+/g, " ").trim().slice(0, 80);
  const label = title ? `Slide ${s.n}: ${title}` : `Slide ${s.n}`;
  const room = PASSAGE_CHARS - label.length - 2;
  // The label already names the title; a slide whose first text line is the title doesn't repeat it.
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  const texts = [...s.texts];
  if (title && texts.length) {
    const [first, ...rest] = texts[0].split("\n");
    if (norm(first) === norm(s.title)) {
      const remaining = rest.join("\n").trim();
      if (remaining) texts[0] = remaining;
      else texts.shift();
    }
  }
  const pieces = [
    ...texts.flatMap((t) => splitLong(t, room)),
    ...s.tables.flatMap((t) => tableBlocks(t, room)),
    ...s.charts.flatMap((c) => splitLong(chartText(c), room)),
    ...(notes ? splitLong(`Notes: ${notes}`, room) : []),
  ];
  // Pack pieces into as few passages as fit, so a short slide is one passage.
  const bodies: string[] = [];
  for (const p of pieces) {
    const last = bodies.length - 1;
    if (last >= 0 && bodies[last].length + 2 + p.length <= room) bodies[last] += `\n\n${p}`;
    else bodies.push(p);
  }
  if (!bodies.length) return title ? [label] : [];
  return bodies.map((b) => `${label}: ${b}`);
}

export const readSlides: FileReader = async ({ bytes }) => {
  let slides: DeckSlide[];
  try {
    slides = readDeck(bytes);
  } catch {
    const oldOffice =
      bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
    return { ok: false, reason: oldOffice ? OLD_FORMAT : CANT_OPEN };
  }
  if (!slides.length) return { ok: false, reason: NO_SLIDES };

  const notes = readNotes(bytes, slides);
  const passages: string[] = [];
  let lastSlide = 0;
  let partial = false;
  for (const s of slides) {
    const mine = slideToPassages(s, notes.get(s.path));
    if (!mine.length) {
      if (!partial) lastSlide = s.n;
      continue;
    }
    if (passages.length + mine.length > MAX_PASSAGES_PER_FILE) {
      if (!passages.length) {
        // A single slide larger than the whole cap: keep the start of it.
        passages.push(...mine.slice(0, MAX_PASSAGES_PER_FILE));
        lastSlide = s.n;
        partial = true;
      }
      break;
    }
    passages.push(...mine);
    lastSlide = s.n;
  }
  if (!passages.length) return { ok: false, reason: NO_TEXT };

  const total = slides.length;
  if (partial)
    return { ok: true, passages, note: `Read the first part of slide ${lastSlide} of ${total}.` };
  if (lastSlide < total)
    return {
      ok: true,
      passages,
      note:
        lastSlide === 1 ? `Read slide 1 of ${total}.` : `Read slides 1–${lastSlide} of ${total}.`,
    };
  return { ok: true, passages };
};
