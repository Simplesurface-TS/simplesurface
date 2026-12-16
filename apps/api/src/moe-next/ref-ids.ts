/**
 * Internal reference ids: what code mints for Moe to cite and point with (a source "S3", a file passage "F1.8", a
 * calculation "C2", a picture "I1", a canvas block "B4", a deck's new fact "E1"), and the fact ids the chat voice is
 * shown ("f2"). The analyst never reads one: the voice's lines and the offer's card take them out here, the one rule.
 */
/**
 * Internal reference ids the analyst never reads: a fact the voice was shown ("f2", "(f2,f15)"), a source or
 * citation tag ("[S3]", "(S4, B1)"), a document link ("document://abc"). A group in brackets goes whole, with the
 * space before it; a bare fact id ("f12") goes alone. Bare capitals ("S3", "B2") read as words too ("Amazon S3"): one
 * goes only when the moment was given it as an id (stripBareIds).
 */
export const REF_ID = String.raw`(?:[fFsSbBcCiIE]\d+(?:\.\d+)?)`;
const REF_GROUP = new RegExp(
  String.raw`\s*[(\[【]\s*${REF_ID}(?:\s*[,;]\s*${REF_ID})*\s*[)\]】]`,
  "g"
);
const REF_LINK = /\s*\bdocument:\/\/\S*/gi;
const REF_FACT = /\s*\bf\d+\b/g;

/** Words after which a bare source id stood for a page ("Reading S6 quarterly report"): the id becomes "the". */
const TAKES_THE =
  /(?:^|\s)(?:[A-Za-z]+ing|read|reads|check|checks|open|opens|in|from|of|on|at|using|per|via|into|through)\s+$/i;
const DETERMINER = /(?:^|\s)(?:the|a|an|this|that|its|their)\s+$/i;

/**
 * Bare ids the voice was given as ids (`ids`: a round's call arguments, "S6"), taken out of a line: a run of them
 * ("S6 and S7", "S6, S7") goes whole. Where one stood for its page ("Reading S6 quarterly report") it becomes "the";
 * where nothing follows it ("figures from S6.") it becomes "the source". Only these ids: "Amazon S3" in a line whose
 * round named no S3 stays.
 */
function stripBareIds(text: string, ids: readonly string[]): string {
  const known = [...new Set(ids.filter((id) => REF_ID_ONLY.test(id)))];
  if (!known.length) return text;
  const one = `(?:${known.map((id) => id.replace(/\./g, "\\.")).join("|")})`;
  const run = new RegExp(String.raw`\b${one}(?:\s*(?:,|and|&|or)\s*${one})*\b(?![.\-]\w)`, "g");
  return text.replace(run, (m, at: number, all: string) => {
    const before = all.slice(0, at);
    const after = all.slice(at + m.length);
    const many = /[,&]|\b(?:and|or)\b/.test(m);
    if (DETERMINER.test(before)) return "";
    // A word follows: the id stood for its page before that word ("S6 quarterly report").
    if (/^\s+[a-z]/.test(after) && !/^\s+(?:to|for|and|or|with|then|now|again)\b/.test(after))
      return TAKES_THE.test(before) ? "the" : "";
    return TAKES_THE.test(before) ? (many ? "the sources" : "the source") : "";
  });
}
export const REF_ID_ONLY = new RegExp(String.raw`^${REF_ID}$`);

/**
 * A line without internal reference ids (see REF_ID); the one place it is done, for every voice moment. `ids`: bare
 * ids the moment was given (a round's call arguments), taken out wherever they stand (stripBareIds).
 */
export function stripRefIds(text: string, ids: readonly string[] = []): string {
  return stripBareIds(text.replace(REF_GROUP, ""), ids)
    .replace(REF_LINK, "")
    .replace(REF_FACT, "")
    .replace(/\s+([,.;:!?…])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}
