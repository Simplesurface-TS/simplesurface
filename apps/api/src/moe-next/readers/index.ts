// Picks the reader for a stored file. One table, so adding a format is one line here plus its reader.
import { readData } from "./data.js";
import { toPassages } from "./passages.js";
import { readPdf } from "./pdf.js";
import { readSimpleSlides } from "./simpleslides.js";
import { readSlides } from "./slides.js";
import type { FileKind as SharedFileKind } from "@simplesurface/shared";
import { MAX_PASSAGES_PER_FILE, type FileKind, type FileReader } from "./types.js";
import { readWord } from "./word.js";

export * from "./types.js";
export { toPassages } from "./passages.js";
export { readSimpleDoc } from "./simpledoc.js";

const readText: FileReader = async ({ bytes }) => {
  const all = toPassages(new TextDecoder().decode(bytes), undefined, MAX_PASSAGES_PER_FILE + 1);
  if (!all.length) return { ok: false, reason: "The file is empty." };
  if (all.length <= MAX_PASSAGES_PER_FILE) return { ok: true, passages: all };
  return {
    ok: true,
    passages: all.slice(0, MAX_PASSAGES_PER_FILE),
    note: "Read the first part of the file only; it is too long to read in full.",
  };
};

const READERS: Record<Exclude<FileKind, "simpledoc">, FileReader> = {
  pdf: readPdf,
  word: readWord,
  slides: readSlides,
  simpleslides: readSimpleSlides,
  data: readData,
  text: readText,
};

// Which kind of file this is lives in @simplesurface/shared, so the web (paperclip, @-menu) and the API agree.
export { fileKind } from "@simplesurface/shared";

// The shared FileKind and this contract's FileKind must stay the same set of kinds.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _sameKinds: Same<FileKind, SharedFileKind> = true;
void _sameKinds;

/** The reader for a kind other than simpledoc (a simple.doc has no bytes; use readSimpleDoc). */
export const readerFor = (kind: Exclude<FileKind, "simpledoc">): FileReader => READERS[kind];
