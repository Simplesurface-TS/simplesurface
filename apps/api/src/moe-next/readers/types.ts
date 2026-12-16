// The contract every file reader keeps. A reader turns one file into plain passages Moe can quote; the turn registers
// the file as a citable source (F1, F2…) and each passage as one of its quotable parts (F1.1, F1.2…). Readers never
// call a model and never throw on a bad file: they say, in plain words, that it could not be read.

/** Which reader handles a file. "text" is plain text and markdown, read by the foundation itself. */
export type FileKind = "pdf" | "word" | "slides" | "data" | "simpledoc" | "simpleslides" | "text";

export type FileReading =
  | {
      ok: true;
      /** In reading order. Each at most PASSAGE_CHARS, and each starts with where it sits in the file when the file
       *  has places ("Page 3:", "Slide 4: Market size", "Sheet Revenue, rows 1–40:"), so a citation can be found. */
      passages: string[];
      /** One plain line Moe is shown beside the file when not everything was read, e.g. "Read pages 1–30 of 212." */
      note?: string;
    }
  | {
      ok: false;
      /** Plain words Moe repeats to the user, e.g. "This PDF is a scan with no text in it." Never a stack trace. */
      reason: string;
    };

/** One file's bytes as stored, with the name the user gave it. */
export type FileInput = {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  /** Read up to this many passages (a PDF is otherwise read in full, up to PDF_STORED_CHARS). PDF only. */
  maxPassages?: number;
  /** Keep at most this many characters of text instead of PDF_STORED_CHARS. PDF only (tests, a smaller cap). */
  maxChars?: number;
  /** Stops the read between steps when aborted (PDF only): a read nobody is waiting for stops parsing. */
  signal?: AbortSignal;
};

export type FileReader = (file: FileInput) => Promise<FileReading>;

/** Longest single passage. Matches the size of a web page passage, so the checker treats both alike. */
export const PASSAGE_CHARS = 1_200;
/** Most passages one file contributes to a turn. A reader stops here and says what it left out in `note`. */
export const MAX_PASSAGES_PER_FILE = 40;
/** The passages a file shows the model in a turn's prompt (the rest of a long PDF is kept for `pages` and the record). */
export const PROMPT_PASSAGES_PER_FILE = MAX_PASSAGES_PER_FILE;
/**
 * The most text kept of one PDF: a PDF is read to its last page and every page's passages are stored, up to this many
 * characters (about 1,000 dense pages). A file longer than that says so in its note ("Read pages 1–N of M").
 */
export const PDF_STORED_CHARS = 2_500_000;
