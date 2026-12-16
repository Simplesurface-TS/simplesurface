---
name: block-line
description: Line chart of 1-4 series over 5 or more ordered periods, up to 40 points. Use for trends and turning points in prices, rates or indices; not for fewer than 5 periods.
metadata:
  level: "block"
  block: "line"
  version: "1.0"
---

# Line: the trend and its turns

## When it earns the slide

The claim is about direction over many periods: a trend, a peak, a turn, a gap opening between series.

## Data

- Every period the section gives, oldest first, with the same labels for every series.
- 1-4 series of one measure. Code draws series that sit far apart as small multiples.
- Forecast points stay in the same series; mark their labels with F.
- If a table holds it, write "from_table": "t1".

## Focus

The series the headline is about. With one series, leave it empty.

## Headlines that work

- "Lithium carbonate fell from {n3} in 2022 to {n9} in 2024"
- "Hot-rolled coil prices are back to their 2020 level"
- "UK and EU wholesale power prices have moved together since 2023"

## Takeaways that work

What caused the turn, how far the latest point is from the peak or the average (as refs), and whose forecast
the dotted part is.

## Don't

- Fewer than 5 periods: column.
- Shares of a whole over time: stacked.
- Two measures on two axes: make two slides.

## Example

{"type":"line","title":"Lithium carbonate price, monthly","from_table":"t1","focus":"China spot"}
