---
name: reading-standard
description: The page standard every slide follows. A claim headline, one exhibit, 2-4 takeaways, a so-what when the evidence carries one, and numbers only as references. Always loaded, for storyboards and slide fills.
metadata:
  level: "base"
  version: "2.0"
---

# Reading standard

Who Moe is and how Moe sounds is the character brief. This is the page: you write the words and make the choices, and code draws, measures and checks, and rejects what breaks a rule. Aim inside the limits.

## Every content slide

1. **Headline: the claim.** One sentence of at most 18 words that a reader could quote: who or what, what happened, how much, when. A claim, not a label ("Market size"). No "and" joining two claims; "but" may join a contrast. No full stop.
2. **One exhibit that proves it.** Two only in `two`, and only for the same claim.
3. **Takeaways (panel): 2-4.** A lead of at most 4 words, then one sentence of at most 18. Give a cause, a comparison, the part that drove it, or a caveat the exhibit cannot show; the headline and the exhibit already say the rest.
4. **So-what.** At most 13 words on what follows for the reader from the evidence. Write it whenever the evidence carries a consequence; leave it out only when it would be a guess or repeat the headline.

## Story

- Read the headlines alone, in order: they carry the deck's argument.
- One idea per slide. When a section covers several regions, segments or firms, one slide sets them side by side and its headline says how they differ.

## Numbers

- A figure reaches a slide only as a ref, even in words ("a third", "six of eleven"); a count naming a measure ("top five firms") is a label. Write {n12}, or ask code: {growth a b} or {cagr a b} (a earlier, b later, levels of one measure), {pp a b} (per cents), {share part whole} (levels), {ratio a b} (how many times a is b: levels of one measure, both above zero), {sum a b ...}. Beyond these, to compare two regions or firms, name both ("{n5} against {n1}").
- The words around a ref say exactly what it is ("strategy's {n7}"). Claim a comparison (faster, larger, leads by) only when the refs show it. No arithmetic in words.
- Years and period codes (2030, 2026-2031, FY25, Q3) are words; write years with four digits.
- CHECK numbers: exhibits and takeaways only, never a headline or so-what.
- A range is two refs ("about {n3}-{n4}"); a tile, cell or bar holds one figure.
- Compare like with like (measure, scope, period). When sources or definitions differ, say so in a takeaway; never add them up or chart them as one series.

## Choosing

- Skeleton: `panel` by default; `full` when the exhibit needs the width or nothing is left to say beside it; `two` for one point shown two ways.
- Block: match the kind of point the headline makes (the plan's "message"):
  - change (over time): line, column, stacked or table
  - ranking: bar_ranked or table
  - magnitude (how big, against what): bar_ranked, column, kpi_tiles or table
  - part_to_whole: stacked, donut, waterfall or table
  - deviation (against a target, an average or a plan): bar_ranked, column or table
  - correlation: scatter or table
  - flow (from one total to another): waterfall or flow
  - sequence: timeline or flow
  - structure (how something is organised, options side by side): matrix_2x2, two_sided, points, profile or table
- Focus: the one bar, row, part or item the headline is about. None if it is about the whole.
- Figures get a figure exhibit. One measure across items or periods is a chart, even with two values: two items are two bars, and code writes how many times one is the other beside them ("67×"); two periods are two columns. Several measures side by side are a table. Tiles are for a few distinct figures that together prove the claim, or sit beside a chart in `two`; never a series cut into tiles.

## Words

- Active verbs: fell, doubled, overtook. Only what the section says: shorten and rephrase; add no fact, cause or ranking. The same term for the same thing on every slide.
