---
name: block-two-sided
description: Two labelled columns of 2-5 short statements each: drivers vs constraints, upside vs downside, opportunities vs risks, before vs after. Use when the section argues both sides; not when one side is thin.
metadata:
  level: "block"
  block: "two_sided"
  version: "1.0"
---

# Two-sided: what pushes and what holds back

## When it earns the slide

The section weighs forces against each other and the reader must see both at once.

## Data

- "left" and "right": a title of at most 4 words, a "tone" (up, down or neutral) and 2-5 items of at most 16
  words.
- At least 2 real items a side, all from the section. The side the headline leads with goes on the left.
- Where the section quantifies a force, put the ref in the item ("drives {n1} of new orders").
- "impact" (High/Medium/Low) only when the section rates it, and then for every item on that side.

## Skeleton and focus

The sides are the evidence: prefer `full` with an optional so-what over takeaways that repeat items. No
focus.

## Headlines that work

- "Subsidies drive electric scooter demand, but charging gaps and battery costs hold it back"
- "Data-centre demand lifts power prices, but new solar caps the rise"
- "Upside rests on exports; the risks are all at home"

## Don't

- One side thin or padded: points.
- Items that rank by a number: bar_ranked.
- The same item on both sides.

## Example

{"type":"two_sided","left":{"title":"Drivers","tone":"up","items":[{"text":"Subsidies cut the upfront price by {n5}"}]},"right":{"title":"Constraints","tone":"down","items":[{"text":"Public chargers cover only big cities"}]}}
