// Free-form (CEO ruling 2026-09-27): numbers the sources do not give are not written in the section;
// they are counted. The loop asks the writer to list each missing figure under a last
// "### Not found" heading (services/research-loop/loop.py NOT_FOUND_HEADING). This cuts that block
// off and, for a writer that does not comply, also drops
//   - table rows whose value cells all read "Not given in sources" / "n/a" / "—" (a table left with
//     no data rows goes too),
//   - sentences that say the sources do not give something ("The sources do not give ...",
//     "... not given in the sources", "No figure is available ..."),
//   - a ### heading left with nothing under it,
// each dropped row or sentence counting as one not-found item (the row's label, or the sentence).
// It runs on the loop's reply before extraction, so nothing dropped is graded or shown.
//
// A sentence that carries a citation is kept even when it matches: it states a sourced figure, and
// dropping it would drop that figure too.
import { sentencesOf, splitCells } from "../probe0/cut.js";
import { definePatternsRule, defineRegexRule } from "../moe-content/rules.js";

type NotFoundCut = {
  /** The section without its "### Not found" block and without the lines that say so. */
  markdown: string;
  /** One line per figure the section asked for and the sources did not give. */
  notFound: string[];
};

// deep-research (L3): the heading, the "missing" cell and the "not given" sentences are rule keys, so a bench edit to
// the section writer's words (skill:wf/deep-research/section-writer) is matched here by a bench edit too.
const notFoundHeading = defineRegexRule(
  "rule:check.notfound.HEADING",
  /^[ \t]{0,3}#{2,6}[ \t]+[*_]*not found[*_]*[ \t]*:?[ \t]*$/i
);
const HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+\S/;
const LIST_ITEM = /^[ \t]*(?:[-*+•]|\d{1,3}[.)])[ \t]+(.*\S)[ \t]*$/;
const TABLE_LINE = /^[ \t]*\|/;
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/;

/** A table cell that says its value is missing. */
const notGivenCell = defineRegexRule(
  "rule:check.notfound.NOT_GIVEN_CELL",
  /^(?:not (?:given|available|reported|stated|provided|disclosed|specified|found)(?: in (?:the )?(?:sources?|context))?|n\/?a|—|–|-|none|no data|unknown)$/i
);

/** A sentence that says the sources do not give something. */
const notGivenSentence = definePatternsRule("rule:check.notfound.NOT_GIVEN", [
  /\b(?:sources?|context)\s+(?:do|does|did)\s*(?:not|n['’]t)\s+(?:give|provide|report|state|include|contain|offer|specify|mention|list|disclose|cover|break\s+down|have|show)\b/i,
  /\bnot\s+(?:given|provided|reported|stated|specified|disclosed|available|found|covered|included)\s+in\s+(?:the\s+|any\s+|these\s+)?(?:\w+\s+)?(?:sources?|context)\b/i,
  /\bno\s+(?:\w+\s+){0,2}(?:figures?|data|numbers?|estimates?|values?|breakdowns?)\b[^.]{0,80}?\b(?:is|are|was|were)\s+(?:available|given|provided|reported)\b/i,
  /\b(?:is|are|remains?)\s+(?:limited|unavailable|not available|scarce)\s+in\s+the\s+(?:sources|context)\b/i,
  /\b(?:could|can)\s*(?:not|n['’]t)\s+be\s+(?:found|sourced)\b/i,
  /\bnone of the sources\b/i,
]);

/** A markdown link, a numbered reference or a passage id ("[S3.2]"): the sentence cites a source. */
const CITED = /\]\(|\[\^?\d{1,3}\]|\[\s*[SFCI]\d+(?:\.\d+)?\s*[\],;]/;

const saysNotGiven = (text: string) =>
  !CITED.test(text) && notGivenSentence().some((re) => re.test(text));

/** Words only: links reduced to their text, emphasis marks and a closing full stop dropped. */
function plainItem(text: string): string {
  return text
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.;:]+$/, "")
    .trim();
}

const plainCell = (cell: string) => plainItem(cell).replace(/\.$/, "");

export function cutNotFound(md: string): NotFoundCut {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const items: string[] = [];
  let changed = false;

  // 1. The writer's own list: the last "### Not found" heading and the bullet lines under it.
  let at = -1;
  const heading = notFoundHeading();
  const cell = notGivenCell();
  lines.forEach((l, i) => {
    if (heading.test(l)) at = i;
  });
  if (at >= 0) {
    let end = at + 1;
    for (; end < lines.length; end++) {
      const l = lines[end]!;
      if (!l.trim()) continue;
      const m = LIST_ITEM.exec(l);
      if (!m) break;
      const item = plainItem(m[1]!);
      if (item && !/^(?:none|n\/?a|nothing)$/i.test(item)) items.push(item);
    }
    lines.splice(at, end - at);
    changed = true;
  }
  const listed = items.length;

  // 2. What a writer that did not comply wrote instead: "Not given" rows and sentences.
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (TABLE_LINE.test(line) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      let end = i + 2;
      while (end < lines.length && TABLE_LINE.test(lines[end]!)) end++;
      const header = splitCells(line).map(plainCell);
      const isValueCol = (c: number) => c > 0 && !/^sources?$/i.test(header[c] ?? "");
      const rows = lines.slice(i + 2, end);
      const kept = rows.filter((row) => {
        const cells = splitCells(row);
        const values = cells.map(plainCell).filter((_, c) => isValueCol(c));
        const missing = values.some(Boolean) && values.every((v) => !v || cell.test(v));
        if (missing) items.push(plainItem(cells[0] ?? "") || "A table row");
        return !missing;
      });
      if (kept.length < rows.length) changed = true;
      // A table left with no data rows goes (its heading goes below, once nothing is under it).
      if (kept.length || !rows.length) out.push(line, lines[i + 1]!, ...kept);
      i = end;
      continue;
    }
    if (!line.trim() || HEADING.test(line) || TABLE_LINE.test(line)) {
      out.push(line);
      i += 1;
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      if (saysNotGiven(item[1]!)) {
        items.push(plainItem(item[1]!));
        changed = true;
      } else out.push(line);
      i += 1;
      continue;
    }
    // A paragraph: its lines up to the next blank line, heading, table or list item.
    let end = i + 1;
    while (
      end < lines.length &&
      lines[end]!.trim() &&
      !HEADING.test(lines[end]!) &&
      !TABLE_LINE.test(lines[end]!) &&
      !LIST_ITEM.test(lines[end]!)
    )
      end++;
    const para = lines.slice(i, end);
    const sentences = sentencesOf(para.join("\n"));
    const keep = sentences.filter((s) => {
      if (!saysNotGiven(s)) return true;
      items.push(plainItem(s));
      return false;
    });
    if (keep.length < sentences.length) {
      changed = true;
      if (keep.length) out.push(keep.join(" "));
    } else out.push(...para);
    i = end;
  }

  if (!changed) return { markdown: md, notFound: items };

  // 3. A ### heading with nothing left under it goes (read bottom up, so a heading whose only
  //    content was an emptied sub-heading goes too). The section's own ## heading stays.
  const kept: string[] = [];
  let next: { level: number } | "content" | null = null; // null: the end of the section
  for (let i = out.length - 1; i >= 0; i--) {
    const line = out[i]!;
    if (!line.trim()) {
      kept.push(line);
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      const level = h[1]!.length;
      if (level >= 3 && (next === null || (next !== "content" && next.level <= level))) continue;
      next = { level };
    } else next = "content";
    kept.push(line);
  }
  kept.reverse();

  const markdown = kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+$/, "");
  return {
    markdown: md.endsWith("\n") ? `${markdown}\n` : markdown,
    notFound: count(items, listed),
  };
}

/** One item per missing figure. `items` starts with the writer's own list (`listed` of them); a
 *  row or sentence dropped after it that restates a listed item is the same figure, not another
 *  (a writer that lists "Market value in USD, 2024" and still writes "The market value in USD
 *  for 2024 is not provided in the sources" has one figure missing). */
function count(items: string[], listed: number): string[] {
  const words = (x: string) =>
    ` ${x
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()} `;
  const own = items.slice(0, listed).map(words);
  const out: string[] = [];
  const seen = new Set<string>();
  items.forEach((x, i) => {
    const w = words(x);
    const restates = i >= listed && own.some((v) => w.includes(v) || v.includes(w));
    if (!restates && !seen.has(w)) out.push(x);
    seen.add(w);
  });
  return out;
}
