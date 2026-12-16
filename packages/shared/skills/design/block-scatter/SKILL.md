---
name: block-scatter
description: Scatter of 4-12 items placed by two measures, with an optional third as bubble size, such as share against growth by segment. Use when the relationship or the position is the claim.
metadata:
  level: "block"
  block: "scatter"
  version: "1.0"
---

# Scatter: where items sit on two measures

## When it earns the slide

The claim is a relationship or a position: big segments grow slowly, or one item sits apart from the rest.

## Data

- 4-12 items, each with an "x" and a "y" ref. Every x is the same measure, every y the same measure, one
  period.
- Optional "size": a third measure, the same for all items.
- Axis titles of at most 5 words ("Share of sales, 2024"); point labels of at most 3 words.
- Only figures the section gives for each item. Never estimate a position or turn a rank into a score.

## Focus

The one item the headline names.

## Headlines that work

- "Premium hatchbacks are small but grow fastest, at {n12} a year"
- "Only SUVs combine a large share with growth above the market"
- "Generics grow slowly; biologics grow fast from a small base"

## Takeaways that work

The item that breaks the pattern, what the axes hide (period, scope), and the item to watch.

## Don't

- One measure per item: bar_ranked.
- Fewer than 4 items: table or kpi_tiles.
- Made-up 0-100 scores.

## Example

{"type":"scatter","title":"Car segments: share and growth","x_title":"Share of sales, FY25","y_title":"Growth, FY25","items":[{"label":"SUV","x":{"ref":"n2"},"y":{"ref":"n7"}}],"focus":"SUV"}
