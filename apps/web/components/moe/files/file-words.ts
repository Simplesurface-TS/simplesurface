/**
 * Release #73 — the words the chat uses for files Moe offers and makes. Plain, literally true, money in US cents and
 * dollars (contract §0). The wording is the approved mock-ups' (moe-lead-flow.html, slides-flow.html) and the
 * contract's §2.
 */
import type { FileFormat, OfferQuestion } from "@simplesurface/shared";

interface FormatWords {
  /** "slides": what the bench's offer row calls the file. */
  kind: string;
  /** What the offered file is, before the document's title: "XLSX of the simpledoc's figures (<title>)". */
  of: string;
  /** "Make slides" on the nudge and the offer. */
  make: string;
  /** What the file is called in a sentence ("a DOCX file"), e.g. on the rewind line. */
  thing: string;
  /** The stopped line: the analyst pressed Stop. A simpleslides deck has its own (card-words STOPPED_WORDS). */
  stopped: string;
  /** The failed line: it ended on its own. Not the stopped line. */
  failed: string;
}

const WORDS: Record<FileFormat, FormatWords> = {
  pptx: {
    kind: "slides",
    of: "Slides of the simpledoc",
    make: "Make slides",
    thing: "slides",
    stopped: "The slides stopped before they finished.",
    failed: "The slides didn't finish.",
  },
  docx: {
    kind: "DOCX file",
    of: "DOCX file of the simpledoc",
    make: "Make the DOCX file",
    thing: "a DOCX file",
    stopped: "The DOCX file stopped before it finished.",
    failed: "The DOCX file didn't finish.",
  },
  xlsx: {
    kind: "spreadsheet",
    of: "XLSX workbook from the chat",
    make: "Make the spreadsheet",
    thing: "a spreadsheet",
    stopped: "The spreadsheet stopped before it finished.",
    failed: "The spreadsheet didn't finish.",
  },
};

export function fileWords(format: FileFormat): FormatWords {
  return WORDS[format];
}

/** "Report title.pptx" → "Report title". */
export function titleFromFileName(name: string | null): string {
  if (!name) return "Your file";
  return name.replace(/\.(pptx|docx|xlsx)$/i, "");
}

/** The alternatives sentence under "DOCX or XLSX instead": which formats, and the link text for each. */
export function alternativesLabel(base: FileFormat): string {
  const others = (["pptx", "docx", "xlsx"] as const).filter((f) => f !== base);
  const name = (f: FileFormat) => (f === "pptx" ? "Slides" : f === "docx" ? "DOCX" : "XLSX");
  return `${others.map(name).join(" or ")} instead`;
}

/**
 * The plain line for an offer question with one option (no choice to make), or null for a real choice. The reader is
 * written here from the question's id, never from its stored label: an offer keeps its questions as they were when it
 * was made, so a deck offered before the reader became a line still holds "Who reads it", and both read "For <reader>".
 * Any other one-option question reads "<label>: <option>". The card and the bench row both use this line.
 */
export function offerQuestionLine(q: OfferQuestion): string | null {
  if (q.options.length !== 1) return null;
  const only = q.options[0];
  return q.id === "reader" ? `For ${only}` : `${q.label}: ${only}`;
}
