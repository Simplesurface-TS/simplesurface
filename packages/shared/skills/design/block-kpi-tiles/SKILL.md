---
name: block-kpi-tiles
description: 2-6 headline figures as tiles, each with a label and an optional change. Use for a few distinct key facts that together prove the claim, or beside a chart; chart two or more values of one measure instead.
metadata:
  level: "block"
  block: "kpi_tiles"
  version: "1.0"
---

# KPI tiles: the figures to remember

## When it earns the slide

A few distinct figures together prove the claim (size, growth, share, a count), or a chart beside them in
`two` needs its key figures.

## Data

- 2-6 tiles. Each holds exactly one figure: a ref, or a calc such as {"calc":"growth","of":["n1","n2"]}.
- A range cannot be a tile: write it in a takeaway as {n3}-{n4}.
- Label: what, where and when, at most 6 words with 4 tiles, 12 with 3 ("Europe, yearly growth 2026-2031").
  When the figure is a fall, the label says so ("Real fall in day rates").
- "delta": only when the section gives the earlier value of the same measure.
- Room: a long figure ("USD 106.08 billion") fits 2 tiles beside takeaways, 4 across the full width; a
  short one ("5.72%") fits 4 beside takeaways.
- Tiles may mix measures, but each must serve the headline. Order them as they should be read, the
  headline's figure first.

## Focus

None: tiles carry equal weight.

## Headlines that work

- "India added a record {n3} of solar capacity in FY25"
- "Cement plants run at {n5} of capacity while demand grows {n8} a year"
- "Hospital beds reach {n2}, still short of the WHO norm"

## Takeaways that work

The cause behind the lead figure, the comparison the tiles cannot show, and a caveat on sources.

## Don't

- 2 or more values of one measure over time or across items: chart them. Two values are a chart too.
- A tile that does not bear on the headline.

## Example

{"type":"kpi_tiles","tiles":[{"value":{"ref":"n3"},"label":"Solar added, FY25"},{"value":{"calc":"growth","of":["n2","n3"]},"label":"Growth on FY24"}]}
