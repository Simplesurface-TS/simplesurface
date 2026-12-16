/**
 * What the composer's "@" menu can point at besides files: this chat's finished answers, by a short title. A pick
 * inserts a plain phrase and Moe resolves it itself, so the client numbers nothing.
 */

interface AnswerLike {
  role: string;
  content: string;
  isError?: boolean;
  updateCard?: unknown;
}

const TITLE_MAX = 60;

const plain = (line: string) =>
  line
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The answer's first heading, else its first line cut to 60 characters. */
export function answerTitle(content: string): string {
  const heading = /^\s{0,3}#{1,6}\s+(.+)$/m.exec(content);
  if (heading) return plain(heading[1]!);
  const first = content.split("\n").map(plain).find(Boolean) ?? "";
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX - 1).trimEnd()}…` : first;
}

/** Titles of the finished answers, newest first. The answer still streaming is not finished. */
export function answerTitles(messages: readonly AnswerLike[], streaming: boolean): string[] {
  const out: string[] = [];
  messages.forEach((m, i) => {
    if (m.role !== "assistant" || m.isError || m.updateCard) return;
    if (streaming && i === messages.length - 1) return;
    const title = answerTitle(m.content);
    if (title) out.push(title);
  });
  return out.reverse();
}

/** The text with `phrase` put in at the caret (the end when there is none), spaced from its neighbours. */
export function insertPhrase(
  text: string,
  caret: { start: number; end: number } | null,
  phrase: string
): { text: string; caret: number } {
  const start = Math.min(caret?.start ?? text.length, text.length);
  const end = Math.min(caret?.end ?? text.length, text.length);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const tail = after && /^\s/.test(after) ? "" : " ";
  const inserted = `${lead}${phrase}${tail}`;
  return {
    text: `${before}${inserted}${after}`,
    caret: before.length + lead.length + phrase.length + tail.length,
  };
}
