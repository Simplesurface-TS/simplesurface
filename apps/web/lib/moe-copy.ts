/**
 * A finished answer on the clipboard, in the two flavours a paste target can ask for.
 *
 * "Copy answer" used to write the rendered prose node's text, so everything that made the answer readable was lost
 * on the way out: pasted into a simple.doc it was flat paragraphs — no lists, no bold, "[1] [2]" as plain text —
 * and pasted into Word the URLs were not links (2026-09-18, D15). The answer is markdown to begin with, so this
 * rebuilds it from the SEGMENTS instead of from the DOM: `text/html` for an editor that understands structure, and
 * the markdown itself as `text/plain` for anything that doesn't.
 *
 * The numbers are `citeNumbering`'s — the same map the on-screen `[N]` chips and the report's footnotes use — so a
 * marker in the paste is the number the analyst saw. A cited source that never loaded keeps its number and is left
 * out of the Sources list rather than renumbering what is above it.
 *
 * In the HTML flavour each number is itself a link to its source (2026-09-18, CEO), so a pasted answer is navigable
 * wherever it lands. The plain-text flavour keeps the bare `[1, 3]`: it has nowhere to put a href.
 *
 * One thing is deliberately NOT a transcription of the screen: a marker group the chat renders AHEAD of a sentence
 * (the chip lands at a paragraph boundary) used to copy as a line of its own — a stray " [1] [3]" above the
 * paragraph it belongs to. Here it is attached to the sentence it introduces. A marker group under a table or a
 * list keeps its own line, where gluing it onto the last row would break the block.
 */
import type { SessionSource } from "@/lib/sources-api";
import type { MessageSegment } from "@/components/workspace/moe-prompt";
import { sanitizeChatMarkdown } from "@/lib/html-to-markdown";
import { escapeHtml, withTableBorders, writeRichClipboard } from "@/lib/rich-clipboard";
import {
  DAGGER,
  DAGGER_NOTE,
  citeIsUnsupported,
  citeMarkMarkdown,
  citeMarkNumbers,
  citeMarkUrls,
  citeNumbering,
  type LabelFor,
} from "@/lib/moe-report";

export interface AnswerCopyInput {
  segments: MessageSegment[];
  sources: SessionSource[];
  labelFor?: LabelFor;
}

/** One line of the Sources list: the number the prose cites, and the source it points at. */
interface CopySource {
  n: number;
  title: string;
  url: string;
}

const SOURCES_HEADING = "Sources";

/**
 * A line that opens a block (heading, list item, table row, quote) rather than prose. Pending markers skip past
 * these: a marker belongs to a sentence, and putting one inside a heading or a table row reads as a mistake.
 */
function isBlockLine(line: string): boolean {
  return /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|```|<)/.test(line);
}

/**
 * Attach a marker group to the first prose sentence at or after `text`, returning null when this text has no such
 * sentence (the markers stay pending for the next segment).
 */
function attachMarks(text: string, marks: string): string | null {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || isBlockLine(line)) continue;
    // End of the first sentence — after the closing quote/bracket if there is one. No sentence end on the line
    // (a fragment, a label) → the marker goes at the end of it.
    const end = /[.!?]["')\]]?(?=\s|$)/.exec(line);
    const at = end ? end.index + end[0].length : line.length;
    lines[i] = `${line.slice(0, at)} ${marks}${line.slice(at)}`;
    return lines.join("\n");
  }
  return null;
}

/**
 * The answer as markdown: the prose the analyst read, with `[n]` markers where the chips are. Both clipboard
 * flavours run this one pass off the same numbering, so the HTML and the plain text can never disagree about which
 * source a number is. They differ in one thing only: `linkMarks` makes each number a link to its source, which the
 * HTML flavour wants and the plain-text one has no way to carry.
 */
function copyProse(
  input: AnswerCopyInput,
  opts: { linkMarks: boolean }
): {
  prose: string;
  numbers: Map<string, number>;
  daggers: number;
} {
  const numbers = citeNumbering(input.segments);
  const urls = opts.linkMarks ? citeMarkUrls(numbers, input.sources) : new Map<number, string>();
  const firstTextIndex = input.segments.findIndex((s) => s.type === "text");

  let body = "";
  let daggers = 0;
  /** Markers the renderer showed ahead of a sentence, waiting for that sentence to arrive. */
  let pending = "";
  for (let i = 0; i < input.segments.length; i++) {
    const segment = input.segments[i]!;
    if (segment.type === "text") {
      // The same display sanitizer the chat bubble runs (raw HTML → markdown, leaked directive lead-in stripped),
      // so the paste carries what was on screen and never a literal tag.
      const text = sanitizeChatMarkdown(segment.text, { isMessageHead: i === firstTextIndex });
      if (pending) {
        const attached = attachMarks(text, pending);
        if (attached !== null) {
          pending = "";
          body += attached;
          continue;
        }
      }
      body += text;
      continue;
    }
    const marks = citeMarkNumbers(segment, numbers);
    if (!marks.length) continue;
    const dagger = citeIsUnsupported(segment, input.labelFor) ? DAGGER : "";
    if (dagger) daggers += 1;
    const mark = `${citeMarkMarkdown(marks, urls)}${dagger}`;
    // A paragraph boundary (or the very start) means the chip renders ahead of what comes next — hold it for that
    // sentence. After a single newline the chip sits under a table or a list, where it keeps its own line.
    if (body === "" || body.endsWith("\n\n")) {
      pending = pending ? `${pending} ${mark}` : mark;
      continue;
    }
    body += `${body.endsWith("\n") ? "" : " "}${mark}`;
  }
  // Markers with no sentence left to join (the answer ends on them) still belong in the copy.
  if (pending) body += `${body.endsWith("\n") || body === "" ? "" : " "}${pending}`;

  return { prose: body.replace(/[ \t]+$/gm, "").trim(), numbers, daggers };
}

/** The cited sources that loaded, in the order their numbers appear in the prose. */
function copySources(numbers: Map<string, number>, sources: SessionSource[]): CopySource[] {
  const byId = new Map(sources.map((s) => [s.source_id, s]));
  return [...numbers.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id, n]) => {
      const source = byId.get(id);
      return source ? { n, title: source.title.trim() || source.url, url: source.url } : null;
    })
    .filter((entry): entry is CopySource => entry !== null);
}

/**
 * The `text/plain` flavour: the answer's own markdown, with the Sources list spelled out as `[n] Title — url` (the
 * shape "Copy answer" has always appended) so a plain-text paste still carries the audit trail.
 */
export function answerCopyText(input: AnswerCopyInput): string {
  const { prose, numbers, daggers } = copyProse(input, { linkMarks: false });
  const sources = copySources(numbers, input.sources);
  if (!sources.length) return prose;
  const lines = sources.map((s) => `[${s.n}] ${s.title} — ${s.url}`);
  const note = daggers ? `\n\n${DAGGER_NOTE}` : "";
  return `${prose}\n\n${SOURCES_HEADING}:\n${lines.join("\n")}${note}`;
}

/**
 * The Sources list as an ordered list of links. Written by hand rather than through markdown because the numbers
 * must be the ones the prose cites: a source that never loaded leaves a gap, and an `<ol>` would silently renumber
 * around it — `value` keeps each entry on its own number.
 */
function sourcesHtml(sources: CopySource[]): string {
  const items = sources
    .map((s, i) => {
      const value = s.n === i + 1 ? "" : ` value="${s.n}"`;
      return `<li${value}><a href="${escapeHtml(s.url)}">${escapeHtml(s.title)}</a></li>`;
    })
    .join("");
  return `<h2>${SOURCES_HEADING}</h2><ol>${items}</ol>`;
}

/**
 * The `text/html` flavour: the answer's markdown rendered to HTML, plus the Sources list. `marked` is the repo's
 * existing markdown→HTML path (the OnlyOffice editor's insert-markdown uses it) and is imported on demand so the
 * chat bundle only pays for it when someone copies.
 */
export async function answerCopyHtml(input: AnswerCopyInput): Promise<string> {
  const { prose, numbers, daggers } = copyProse(input, { linkMarks: true });
  const { marked } = await import("marked");
  const body = await Promise.resolve(marked.parse(prose));
  const sources = copySources(numbers, input.sources);
  const note = daggers ? `<p>${escapeHtml(DAGGER_NOTE)}</p>` : "";
  // Tables get visible cell borders: a bare `<table>` pastes into Word / Docs / OnlyOffice as borderless, run-on text.
  return `${withTableBorders(body)}${sources.length ? sourcesHtml(sources) : ""}${note}`;
}

/**
 * Put the answer on the clipboard in both flavours at once, so the paste target picks the one it understands: our
 * own simple.doc editor and Word take the HTML, a terminal or a plain-text field takes the markdown.
 *
 * `ClipboardItem` is unavailable in some browsers (and in jsdom) — there the plain flavour goes out on its own
 * rather than nothing at all. Returns false when there was nothing to copy; a failing clipboard throws, and the
 * caller says so.
 */
export async function copyAnswerToClipboard(input: AnswerCopyInput): Promise<boolean> {
  const text = answerCopyText(input);
  if (!text.trim()) return false;
  await writeRichClipboard({ text, html: () => answerCopyHtml(input) });
  return true;
}
