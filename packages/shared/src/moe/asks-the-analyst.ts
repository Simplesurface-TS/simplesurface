/**
 * Does Moe's message ask the analyst something, rather than answer? (Joshua, 14 Oct.) Moe asks first on a big ask;
 * such a message has nothing for the claim check to check. Code only, no model. It no longer decides the chips under
 * an answer: Moe writes those itself (22 Oct, apps/api moe-next/chips.ts).
 *
 * True when the text holds no citation tag in any form ("[S1.1]", "[C1; F2]", "【S3】", "(S3.1)", "[S11–S13]") and at
 * least one sentence or line ends with "?". A researched answer that closes on a question still cites, so it is not
 * one.
 */

/** The start of a citation tag in any form the answers use (apps/api cite.ts): a bracket, then S, F, C or I and a digit. */
const CITATION = /[[【(]\s*[SFCI]\d/;

/** A "?" that ends a sentence or a line: then a space, the end, or closing quotes, brackets or emphasis first. */
const ENDS_IN_QUESTION = /\?["'”’)\]*_]*(?:\s|$)/;

export function asksTheAnalyst(markdown: string): boolean {
  const text = markdown ?? "";
  return !CITATION.test(text) && ENDS_IN_QUESTION.test(text);
}
