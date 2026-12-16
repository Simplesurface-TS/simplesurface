/**
 * Every word a simplesheet build reads or writes (simplesheets phase 1), as Bench keys: the maker's rules for a
 * simplesheet, the Sources sheet's words, what each pre-delivery finding tells the model, and the values review.
 * Code is mechanics only (sheets/checks.ts finds; these say).
 */
import { defineNumber, defineTable, defineText } from "../moe-content/store.js";
import { defineRegexRule } from "../moe-content/rules.js";

/**
 * Raw extraction left in a visible cell: a run of "#" (a Markdown heading the reader kept), the replacement character,
 * an HTML entity or tag, Markdown bold. Mechanical, not language: code, not a Bench rule.
 */
export const JUNK = /#{3,}|�|&(?:amp|lt|gt|quot|nbsp|#\d+);|<\/?[a-z][a-z0-9]*\b[^>]*>|\*\*/i;

/** Words on an input's row saying the analyst gave the figure ("Assumption, from the analyst"); never "not given by". */
export const ANALYST_WORDS =
  /\b(?:assumptions?|figures?|inputs?|values?),? (?:from|given by|by) the analyst\b|\bthe analyst'?s (?:own )?(?:assumption|figure|input)\b/i;
export const analystWords = defineRegexRule("rule:sheets.ANALYST_WORDS", ANALYST_WORDS);

/** An ask that names scenarios: then the model gets one input cell that picks the scenario (the switch). */
const SCENARIO_ASK =
  /\bscenarios?\b|\b(?:low|bear|downside|worst)\s*(?:\/|,|-|and|or)\s*(?:base|mid|central)\b/i;
export const scenarioAsk = defineRegexRule("rule:sheets.SCENARIO_ASK", SCENARIO_ASK);

/**
 * A sentence of Moe's saying a figure is his own ("€5,000 (my default)", "Three inputs are assumptions, so I've set
 * defaults"): what the analyst was told wins over a maker's "source" label (provenance.ts moesOwnWords; walk 18 Nov r3).
 */
const MOES_OWN =
  /\b(?:my|moe'?s)\s+(?:own\s+)?(?:defaults?|assumptions?|estimates?|guess(?:es)?)\b|\bI(?:'ve|\s+have)?\s+(?:assumed|assume|set\s+(?:a\s+)?defaults?)\b|\b(?:is|are)\s+(?:an?\s+)?(?:my\s+)?(?:own\s+)?assumptions?\b|\(\s*(?:an?\s+)?assumption\b/i;
export const moesOwnCue = defineRegexRule("rule:sheets.MOES_OWN", MOES_OWN);

/** An input's column or row heading that names a scenario (Low, Base, High): its value is Moe's unless cited. */
const SCENARIO_WORDS =
  /\b(?:low|base|high|bear|bull|downside|upside|worst|best|central|mid|pessimistic|optimistic|conservative|aggressive)\b/i;
export const scenarioWords = defineRegexRule("rule:sheets.SCENARIO_WORDS", SCENARIO_WORDS);

/**
 * A quote whose tokens are more than this per cent numbers is a run of numbers (a chart's axis, a table's row of
 * labels), not a sentence stating a figure: it proves no input (provenance.ts numberRun; walk 18 Nov r3).
 */
export const numberRunPct = defineNumber("setting:sheets.number_run_pct", 40);

/** The change from one year to the next past which a computed value is asked about (scale_jump). */
export const jumpRatio = defineNumber("setting:sheets.jump_ratio", 10);

/** The Sources sheet's words. Each kind of an input that has no source keeps the word "assumption" (the box reads it). */
export const sourcesWords = defineTable("copy:sheets.SOURCES", {
  id: "Id",
  kind: "Kind",
  input: "Input",
  value: "Value (live)",
  source: "Source",
  where: "Where",
  quote: "Quote",
  kind_source: "Source",
  kind_analyst: "Your assumption",
  kind_assumption: "Moe's assumption",
  none: "The model has no inputs.",
  link: "Link",
  read: "Sources the chat read",
  provenance: "Whose / source",
  page: "page {{n}}",
  kind_switch: "Your scenario switch",
  no_source: "No source found",
  moe_file: "Carried over from Moe's earlier file {{name}}",
  read_moe: "{{title}} (a file Moe made earlier: not a source)",
});

/** The simplesheet rules, after the Excel skill: what the model declares, and how the model is laid out. */
const RULES = `
## This workbook is a simplesheet
The analyst opens it in the app and in Excel, and Moe keeps working in it with them. These rules come on top of the
rules above, and win where they differ.
S1. Inputs: every typed-in number the model uses sits once on the \`Inputs\` sheet: Label | Low | Base | High | Unit
    when the ask names scenarios (one column per scenario), Label | Value | Unit otherwise. No input twice, and no
    input the model does not use.
S2. Declare every input cell in /work/out/inputs.json:
    [{"cell": "'Inputs'!C4", "label": "Annual market growth, base", "basis": "assumption"},
     {"cell": "'Inputs'!B3", "label": "Market size 2024", "basis": "source", "source": "<the source's title>",
      "where": "page 4", "quote": "<the exact words that hold the figure>"}]
    - "source": a figure read in a source. "quote" is copied exactly from it and holds the figure. It stays a source
      when you chose it among several; say why in "where".
    - "analyst": only a figure the analyst wrote in their own messages; "quote" is their exact words. A number in the
      wording of the ask ("a 5-year model") is not a figure they gave.
    - "assumption": your own figure, with no source. Never a figure a source holds.
    - An Inputs cell that points at Facts (\`='Facts'!C3\`) is an input too: declare it "source", with its quote.
    We write the \`Sources\` sheet from it: one row per input, with a live link to its cell, whose it is, its source
    and its quote. Do not write a Sources sheet yourself, and write nothing on Inputs about whose a figure is.
S3. Scenarios: when the ask names scenarios, ONE input cell picks the scenario, "Scenario (1 Low, 2 Base, 3 High)",
    declared with "switch": true. The model is built once; every scenario figure is taken through it
    (\`=INDEX('Inputs'!$B$4:$D$4,'Inputs'!$B$2)\` or CHOOSE). Never one block of the model per scenario.
S4. Periods: years are labels in their own column or header row. A year is never an operand: never multiply or
    divide by a year cell. A series starts from its input (\`='Inputs'!$C$3*(1+C2)\`), then each period is the one
    before times (1 + its growth).
S5. Units: every product has all its factors (revenue = volume x share x price), and a change of unit is a formula
    named in the header ("Revenue (EUR m)").
S6. Cells hold clean words: nothing left from reading a source ("####", Markdown, HTML, "&amp;").
S7. Before the file is handed over you will see the computed values beside the inputs. Make them the right size.
S8. No input is left out (this replaces rule 21 for inputs). A figure the model needs that you cannot find in a source
    (a price, a share) stays an input, with every formula built on it: declare it "assumption" with "where": "No source
    found" (or "analyst" when the analyst gave it). This holds for a figure the request lists as from a source whose
    words you cannot find in /work/in too. left_out.json is only for something that is not an input of the model.
S9. A file Moe made earlier (its head says so) is not a source: a figure taken from it is "assumption", with "where":
    "Carried over from Moe's earlier file".
`;
export const simplesheetRules = defineText("prompt:sheets.RULES", RULES);

/** What the model is told about inputs.json itself. */
export const inputsProblems = defineTable("prompt:sheets.INPUTS_PROBLEMS", {
  none:
    "There is no /work/out/inputs.json. Declare every input cell of the Inputs sheet in it, each with its basis " +
    "(rule S2).",
  bad_cell:
    'inputs.json names "{{cell}}" for {{label}}, which is not one cell on a sheet of the workbook (its sheets: ' +
    "{{sheets}}). Give it as 'Inputs'!B3 (rule S2).",
  bad_basis:
    'inputs.json gives {{label}} ({{cell}}) no basis. Use "source", "analyst" or "assumption" (rule S2).',
});

/** What each pre-delivery finding tells the model (sheets/checks.ts names the kinds and fills the cells). */
export const findingWords = defineTable("prompt:sheets.FINDINGS", {
  year_operand:
    "{{cell}} ({{formula}}) multiplies or divides by {{ref}}, which holds the year {{value}}. A year is a label, " +
    "never an operand: point the formula at the figure it means, the period before or the price (rule S4).{{more}}",
  label_operand:
    '{{cell}} ({{formula}}) multiplies or divides by {{ref}}, which holds the text "{{text}}". Point it at the ' +
    "number it means.{{more}}",
  scale_jump:
    "{{label}} goes from {{before}} in {{from}} to {{after}} in {{to}}, {{ratio}} in one year (we ask about any " +
    "change of more than {{limit}} times). Check its formula and its inputs' units; if it is right, leave it.",
  analyst_unsaid:
    "{{cell}} ({{label}}, {{value}}) is declared the analyst's, but the analyst wrote no such figure in the chat. " +
    'Declare it your assumption ("basis": "assumption"), or give their exact words as its quote.',
  analyst_words:
    '{{other}} says "{{text}}", but {{cell}} ({{label}}) is not declared the analyst\'s. Take those words off: the ' +
    "Sources sheet says whose each input is (rule S2).",
  assumption_in_facts:
    "{{cell}} ({{label}}, {{value}}) is declared your assumption, but the Facts sheet holds the same figure as read " +
    "in a source ({{other}}). Declare it a source with its quote, or point it at Facts.",
  assumption_in_source:
    '{{cell}} ({{label}}, {{value}}) is declared your assumption, but {{source}} says: "{{quote}}". If that is the ' +
    "figure, declare it a source with those words as its quote.",
  source_unquoted:
    '{{cell}} ({{label}}, {{value}}) is declared from a source, but its quote ("{{quote}}") is in no source, or does ' +
    "not hold the figure. Copy the exact words that hold it. If no source holds it, keep the input and every formula " +
    'on it, and declare it "assumption" with "where": "No source found" (rule S8). Never take it out.',
  undeclared_input:
    "{{cell}} ({{label}}, {{value}}) is a typed-in input with no entry in inputs.json. Declare it, or take it out " +
    "if the model does not use it.",
  duplicate_input:
    "{{cell}} and {{other}} are the same input ({{label}}, {{value}}). Keep one and point every formula at it (rule " +
    "S1).",
  junk: '{{cell}} holds "{{text}}", left from reading a source. Write the words clean (rule S6).',
  more: " {{n}} more formulas in that column do the same.",
  fact_choice:
    "{{cell}} ({{label}}, {{value}}) is a figure the chat cites from more than one source ({{sources}}). Declare it " +
    '"source" with the one you used, its title and its exact words as the quote.',
  asked_missing:
    'The request gives {{figure}} ("{{clause}}"), and no cell of the model holds it. If the model needs it (revenue ' +
    'needs its price), put it on Inputs and build on it, declared as the request says, or "assumption" with "where": ' +
    '"No source found" when no source holds it (rule S8). If the model does not use it, leave it.',
  left_out:
    "left_out.json lists {{items}}. In a simplesheet an input the model needs is never left out: put each back on " +
    'Inputs, with the formulas built on it, declared "assumption" with "where": "No source found" (rule S8). Keep in ' +
    "left_out.json only what is not part of the model.",
  no_switch:
    "The ask names scenarios, but no input cell picks the scenario through INDEX or CHOOSE in the model. Add one " +
    '("Scenario (1 Low, 2 Base, 3 High)"), declared with "switch": true, and take each scenario figure through it ' +
    "(rule S3).",
});

/** The values review: one round before delivery, the computed values beside the inputs. */
const REVIEW = `The checks pass. Before the analyst gets the file, read its computed values beside its inputs, as an analyst would, and check that they make sense: each the right size for what it is (a market in units, revenue in its currency and scale), each series moving as its inputs say, each scenario where it should be, every product with all its factors.

## The request
{{request}}

## The inputs (cell | label | value | whose)
{{inputs}}

## The computed lines (sheet!cell | row label | formula | value)
{{outputs}}

If it all makes sense, reply with the one word CONFIRMED and nothing else. If anything is wrong, reply with the complete fixed script in one fenced code block.`;
export const reviewWords = defineText("prompt:sheets.REVIEW", REVIEW);

/**
 * The figures from the chat's sources, as a simplesheet's maker reads them (make_file `figures`, checked at the offer):
 * source figures, declared "source" in inputs.json. Off, the request keeps today's line.
 */
export const figuresWords = defineText(
  "prompt:sheets.FIGURES",
  "Figures from the chat's sources (source figures, never the analyst's). Take each from its source in /work/in onto " +
    "Facts, its Where naming the source and page given here. Its Inputs cell points at Facts and is declared in " +
    'inputs.json as "source", with the source\'s title and the exact words that hold it. One whose words you cannot ' +
    'find in /work/in is still an input: declared "assumption", "where": "No source found" (rule S8). {{figures}}'
);

/** A file Moe made earlier, as the maker reads it in /work/in (its head): material, never a source. */
export const moeFileHead = defineText(
  "prompt:sheets.MOE_FILE",
  "A file Moe made earlier: {{title}}. It is not a source: a figure from it is Moe's assumption, carried over (rule S9)."
);

/** The request's assumptions, as a simplesheet's maker reads them: whose each is, as inputs.json declares it. */
export const assumptionsWords = defineText(
  "prompt:sheets.ASSUMPTIONS",
  'Assumptions for the model, each an input on the Inputs sheet. One the analyst gave is theirs: declare it "analyst", ' +
    'their words as its quote. One that starts "{{mark}}" is Moe\'s own: declare it "assumption". {{assumptions}}'
);
