/**
 * Citation numbering and markers for a finished answer, shared by "Copy" (moe-copy.ts) and "Put on canvas"
 * (moe-canvas.ts), and the name an answer goes by (`reportTitle`). Release #73 removed "Create simple.doc" under
 * answers, and with it the answer-to-simple.doc writer that lived here: Moe files answers into the report itself.
 *
 * The numbers come from `buildResponseSourceMap`, the same map the inline `[N]` markers and the source strip under
 * the message use, so a footnote in the report is the number the analyst saw on screen. As with "Copy answer", a
 * cited source that never loaded is left out of the list rather than renumbering what is above it.
 *
 * A claim the checker could not fully support keeps its chip's label here as a dagger after the footnote — "[3]†" —
 * with one line under Sources saying what the dagger means. The prose is never rewritten: the analyst sees exactly
 * what Moe wrote, and exactly which of it to check.
 *
 * Each number in a marker is a link to the source's own url (2026-09-18, CEO), as is each entry's title under
 * Sources. The url is the real one, so the footnote still resolves from Word or a mail; inside the app a click on it
 * opens the Source reader instead (see `simpledoc/source-links.ts`).
 */
import type { MoeCitationLabel } from "@simplesurface/shared";
import type { SessionSource } from "@/lib/sources-api";
import type { MessageSegment } from "@/components/workspace/moe-prompt";
import { buildResponseSourceMap } from "@/components/workspace/moe-response-sources";

/** The label a cite segment carries, or the live one the chat holds for it while the run is still on screen. */
export type LabelFor = (toolUseId: string) => MoeCitationLabel | undefined;

/** The longest a title may be before it is cut — a report's name, not its first paragraph. */
const TITLE_CHARS = 120;

export const DAGGER = "†";
export const DAGGER_NOTE = `${DAGGER} The cited source does not fully support this claim — check it before relying on it.`;

/* ── Numbering, shared with the clipboard ──────────────────── */

/** A cite segment — the only kind of segment that carries source ids. */
export type CiteSegment = Extract<MessageSegment, { type: "cite" }>;

/**
 * source id → the number the analyst sees, for one answer. The clipboard (`moe-copy.ts`) and the report both take
 * their numbers from here, so `[3]` means the same source in the chat, in the copy and in the document.
 */
export function citeNumbering(segments: MessageSegment[]): Map<string, number> {
  return buildResponseSourceMap(
    segments.filter((s): s is CiteSegment => s.type === "cite").map((c) => c.sourceIds)
  );
}

/** This cite's numbers, deduped and ascending. Empty when none of its sources resolved to a number. */
export function citeMarkNumbers(segment: CiteSegment, numbers: Map<string, number>): number[] {
  return [...new Set(segment.sourceIds)]
    .map((id) => numbers.get(id))
    .filter((n): n is number => n !== undefined)
    .sort((a, b) => a - b);
}

/** True when the checker could not fully support this claim — the dagger case. */
export function citeIsUnsupported(segment: CiteSegment, labelFor?: LabelFor): boolean {
  const label = segment.label ?? labelFor?.(segment.toolUseId);
  return label === "partial" || label === "inferred";
}

/* ── Markers, shared with the clipboard ────────────────────── */

/**
 * display number → the url its marker links to. Only the cited sources that loaded and carry a url are in here: a
 * number with nothing behind it stays plain text, because a link to nowhere is worse than a number.
 */
export function citeMarkUrls(
  numbers: Map<string, number>,
  sources: SessionSource[]
): Map<number, string> {
  const byId = new Map(sources.map((s) => [s.source_id, s]));
  const urls = new Map<number, string>();
  for (const [id, n] of numbers) {
    const url = byId.get(id)?.url.trim();
    if (url) urls.set(n, url);
  }
  return urls;
}

/** A url as a markdown link destination. The angle-bracket form keeps a url with brackets or spaces in it intact. */
function markdownUrl(url: string): string {
  return `<${url.replace(/[<>\s]/g, (c) => encodeURIComponent(c))}>`;
}

/**
 * One marker — `[1, 3]` with each number linked to its own source, so a group opens two different sources rather
 * than whichever one a bundled link chose. The brackets and the comma are punctuation and stay outside the links;
 * they are escaped so the markdown parser reads them as text next to the links they wrap. A marker with nothing to
 * link to is the bare `[1, 3]` it has always been — that is also the plain-text clipboard flavour, which passes an
 * empty map.
 */
export function citeMarkMarkdown(marks: number[], urls: Map<number, string>): string {
  let linked = false;
  const parts = marks.map((n) => {
    const url = urls.get(n);
    if (!url) return String(n);
    linked = true;
    return `[${n}](${markdownUrl(url)})`;
  });
  const inner = parts.join(", ");
  return linked ? `\\[${inner}\\]` : `[${inner}]`;
}

/** Plain text of a markdown heading's words: no emphasis marks, link syntax or closing #s. */
function plainHeading(raw: string): string {
  return raw
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+#+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first heading the answer itself wrote (outside code fences), or null when it wrote none. */
export function firstAnswerHeading(segments: MessageSegment[]): string | null {
  let fenced = false;
  for (const segment of segments) {
    if (segment.type !== "text") continue;
    for (const line of segment.text.split(/\r?\n/)) {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        continue;
      }
      if (fenced) continue;
      const m = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
      const heading = m ? plainHeading(m[1]!) : "";
      if (heading) return heading;
    }
  }
  return null;
}

/** At most `max` characters, ending on a whole word, with nothing added: a stored title never carries an ellipsis. */
function wholeWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?…-]+$/, "");
}

/** A question as a name: its first sentence when there is one, else its opening words; never an ellipsis. */
function questionTitle(question: string): string {
  const one = question
    .replace(/\s+/g, " ")
    .replace(/[.…]{2,}/g, ".")
    .trim();
  if (!one) return "Report";
  const firstSentence = one.split(/(?<=[.!?])\s+/)[0]!.trim();
  const base = firstSentence.length >= 12 ? firstSentence : one;
  return wholeWords(base, TITLE_CHARS).replace(/[.,;:]+$/, "") || "Report";
}

/**
 * The name of a report: the answer's own first heading when it has one, else the question that was asked, cleanly
 * shortened. Any further shortening is the screen's job (CSS truncation) — the stored title is never cut with "…"
 * or "..", which the analyst would then have to delete by hand (2026-10-06).
 */
export function reportTitle(question: string, segments: MessageSegment[] = []): string {
  const heading = firstAnswerHeading(segments);
  if (heading) return wholeWords(heading, TITLE_CHARS);
  return questionTitle(question);
}
