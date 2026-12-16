---
name: block-matrix-2x2
description: Four named quadrants on two named axes, each with up to 4 short items, or a four-box SWOT. Use only when the section itself places the items, such as a leverage category or high likelihood and high impact.
metadata:
  level: "block"
  block: "matrix_2x2"
  version: "1.0"
---

# 2x2 matrix: stated positions

## When it earns the slide

The section classifies items on two dimensions (Kraljic, likelihood by impact) or gives a SWOT.

## Data

- "x" and "y": a title plus low and high end labels. Omit both for SWOT.
- "quadrants": 4, in the order top-left, top-right, bottom-left, bottom-right. Each has a title of at most 4
  words and up to 4 items of at most 6 words.
- Place an item only where the section puts it. No stated placement, no matrix.
- Leave a quadrant empty rather than fill it.

## Focus

The quadrant (0-3) the headline is about.

## Headlines that work

- "Steel and packaging are leverage categories; only chips are strategic"
- "Port congestion and power cuts are both likely and severe"
- "The brand's strengths are all in distribution, its threats in pricing"

## Takeaways that work

What the focus quadrant asks the reader to do, and the item closest to moving quadrant.

## Don't

- Invented positions or 0-100 scores.
- Items with figures on both axes: scatter.
- One dimension only: points.

## Example

{"type":"matrix_2x2","title":"Categories by supply risk and spend","x":{"title":"Spend","low":"Low","high":"High"},"y":{"title":"Supply risk","low":"Low","high":"High"},"quadrants":[{"title":"Bottleneck","items":["Chips"]},{"title":"Strategic","items":[]},{"title":"Routine","items":["Stationery"]},{"title":"Leverage","items":["Steel","Packaging"]}],"focus":3}
