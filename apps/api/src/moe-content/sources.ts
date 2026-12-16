/**
 * F2 (18 Nov): the word lists a web source's clean title and publisher are captured with (packages/shared/src/
 * source-label.ts), as Bench rules. The defaults are shared (SOURCE_WORDS_DEFAULT, the HTML deck's display-time lists of
 * 17 Nov); db/moe-sources.ts reads `sourceWords()` when it stores a batch of sources.
 *
 * - rule:sources.GENERIC_TITLE: a title part that names no document ("Search for All Records", "Home").
 * - rule:sources.LEAD_LABEL: a label before a document's name ("[PDF] ", "Review Article ").
 * - rule:sources.BOILERPLATE: text that opens a page's boilerplate, not a title (one pattern a line).
 * - rule:sources.SECOND_LANGUAGE_WORDS: a second language's small words (a title given in two languages).
 * - rule:sources.SECOND_LEVEL_LABELS: labels under a country code that are not a site's own name ("gov" in gov.uk).
 */
import { SOURCE_WORDS_DEFAULT, type SourceWords } from "@simplesurface/shared";
import { definePatternsRule, defineRegexRule, defineWordsRule } from "./rules.js";

const genericTitle = defineRegexRule(
  "rule:sources.GENERIC_TITLE",
  SOURCE_WORDS_DEFAULT.genericTitle
);
const leadLabel = defineRegexRule("rule:sources.LEAD_LABEL", SOURCE_WORDS_DEFAULT.leadLabel);
const boilerplate = definePatternsRule(
  "rule:sources.BOILERPLATE",
  SOURCE_WORDS_DEFAULT.boilerplate
);
const secondLanguage = defineWordsRule(
  "rule:sources.SECOND_LANGUAGE_WORDS",
  SOURCE_WORDS_DEFAULT.secondLanguage
);
const secondLevel = defineWordsRule(
  "rule:sources.SECOND_LEVEL_LABELS",
  SOURCE_WORDS_DEFAULT.secondLevel
);

/** The source word lists now in force (the request's drafts, its pinned version, else today's). */
export function sourceWords(): SourceWords {
  return {
    genericTitle: genericTitle(),
    leadLabel: leadLabel(),
    boilerplate: boilerplate(),
    secondLanguage: secondLanguage(),
    secondLevel: secondLevel(),
  };
}
