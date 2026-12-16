import { PDFParse } from "pdf-parse";
import { toPassages } from "./passages.js";
import { PDF_STORED_CHARS, type FileInput, type FileReader, type FileReading } from "./types.js";

// Reads a PDF page by page. Each page becomes one or more passages labelled "Page N:". Never calls a model, never throws.

/** A pathological file must not hang the turn. */
const READ_TIMEOUT_MS = 30_000;
/**
 * A read that has run this long stops taking more pages and hands back what it has, with a note: a long PDF is
 * better read to page 400 and said so than lost whole to the hard stop above.
 */
const SOFT_STOP_MS = 22_000;
/** Pages parsed per step, so a 500-page PDF is not parsed in full once we have enough to quote. */
const PAGES_PER_STEP = 10;
/** Less than this much text in the whole file means there is nothing to quote: it is pictures of pages. */
const MIN_TEXT_CHARS = 20;

const NOT_A_PDF = "This file doesn't look like a PDF, so Moe can't read it.";
const SCANNED = "This PDF is a scanned image with no text in it, so Moe can't read it yet.";
const LOCKED =
  "This PDF is password-protected, so Moe can't open it. Remove the password and attach it again.";
const BROKEN = "Moe couldn't open this PDF. The file may be damaged.";
const CANCELLED = "The read was cancelled.";
const TOO_SLOW = "This PDF took too long to read, so Moe stopped. Try a smaller file.";

class TimedOut extends Error {}
class Aborted extends Error {}

/** True when the first kilobyte holds the "%PDF-" signature every PDF starts with. */
function looksLikePdf(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  return head.includes("%PDF-");
}

/** Cleans one page's extracted text without touching numbers or units: trims line ends and collapses runs of blank
 *  lines. The tab pdf-parse puts between table cells becomes a two-space gap so columns stay apart. */
function cleanPage(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\t+/g, "  ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readPages(file: FileInput, started: number): Promise<FileReading> {
  const parser = new PDFParse({ data: new Uint8Array(file.bytes) });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new TimedOut()),
      Math.max(0, READ_TIMEOUT_MS - (Date.now() - started))
    );
  });
  try {
    return await Promise.race([
      extract(parser, {
        maxPassages: file.maxPassages ?? Infinity,
        maxChars: file.maxChars ?? PDF_STORED_CHARS,
        started,
        signal: file.signal,
      }),
      deadline,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    // destroy() can itself stall on a broken file; never wait on it.
    void parser.destroy().catch(() => undefined);
  }
}

type Limits = { maxPassages: number; maxChars: number; started: number; signal?: AbortSignal };

/** Why a read took fewer pages than the file has: the caller's passage limit, the size cap, or the time. */
type Stop = "passages" | "size" | "time";

async function extract(parser: PDFParse, limits: Limits): Promise<FileReading> {
  const passages: string[] = [];
  let keptChars = 0;
  let total = 0;
  let textChars = 0;
  let parsedTo = 0;
  let stop: Stop | null = null;
  let stoppedMidPage = false;
  let skippedText = false;

  for (let first = 1; total === 0 || first <= total; first += PAGES_PER_STEP) {
    if (limits.signal?.aborted) throw new Aborted();
    if (!stop && Date.now() - limits.started > SOFT_STOP_MS) stop = "time";
    // Enough kept and we know the page count: stop parsing further pages unless we still need to see whether the
    // file is a scan (it is not once any text has turned up).
    if (stop && textChars >= MIN_TEXT_CHARS) break;
    const step = await parser.getText({ first, last: first + PAGES_PER_STEP - 1, pageJoiner: "" });
    total = step.total;
    for (const page of step.pages) {
      const text = cleanPage(page.text);
      textChars += text.replace(/\s/g, "").length;
      parsedTo = Math.max(parsedTo, page.num);
      if (stop) {
        if (text) skippedText = true;
        continue;
      }
      const room = limits.maxPassages - passages.length;
      if (room <= 0) {
        stop = "passages";
        if (text) skippedText = true;
        continue;
      }
      const found = toPassages(text, `Page ${page.num}`, Math.min(room, 1e9) + 1);
      let take = found.slice(0, room);
      if (found.length > room) {
        stoppedMidPage = true;
        stop = "passages";
      }
      // The size cap: whole passages only, so a citation is never half a passage.
      let used = 0;
      let fit = 0;
      for (const p of take) {
        if (keptChars + used + p.length > limits.maxChars) break;
        used += p.length;
        fit++;
      }
      if (fit < take.length) {
        take = take.slice(0, fit);
        // Some of the page in, or none of it: the note names the page only when it was started.
        if (fit > 0) stoppedMidPage = true;
        else skippedText = true;
        stop = "size";
      }
      passages.push(...take);
      keptChars += used;
      if (!stop && passages.length >= limits.maxPassages) stop = "passages";
    }
  }

  if (total === 0) return { ok: false, reason: BROKEN };
  if (textChars < MIN_TEXT_CHARS) return { ok: false, reason: SCANNED };
  if (passages.length === 0) return { ok: false, reason: SCANNED };

  const lastPage = Number(/^Page (\d+):/.exec(passages[passages.length - 1] ?? "")?.[1] ?? 0);
  // Every page was parsed, and nothing with text was left out: the whole file is in the passages.
  const readAll = !stoppedMidPage && !skippedText && parsedTo >= total && lastPage > 0;
  if (readAll) return { ok: true, passages };
  const lastWhole = stoppedMidPage ? lastPage - 1 : lastPage;
  const head =
    lastWhole >= 1
      ? `Read pages 1–${lastWhole} of ${total}${stoppedMidPage ? `, and the start of page ${lastPage}` : ""}`
      : `Read the start of page ${lastPage} of ${total}`;
  const why =
    stop === "size"
      ? `; a PDF keeps at most ${limits.maxChars.toLocaleString("en-US")} characters of text`
      : stop === "time"
        ? "; the rest took too long to read"
        : "";
  return { ok: true, passages, note: `${head}${why}.` };
}

export const readPdf: FileReader = async (file) => {
  if (file.bytes.byteLength === 0) return { ok: false, reason: "This PDF is empty." };
  if (!looksLikePdf(file.bytes)) return { ok: false, reason: NOT_A_PDF };
  try {
    return await readPages(file, Date.now());
  } catch (err) {
    if (err instanceof TimedOut) return { ok: false, reason: TOO_SLOW };
    if (err instanceof Aborted) return { ok: false, reason: CANCELLED };
    const name = err instanceof Error ? err.name : "";
    if (name === "PasswordException") return { ok: false, reason: LOCKED };
    return { ok: false, reason: BROKEN };
  }
};
