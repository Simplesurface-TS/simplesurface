---
name: block-column
description: Column chart of one measure over time or across a few groups, 2-12 points and up to 3 series, with optional forecast tint and growth labels. Use for market size and growth, not rankings or shares.
metadata:
  level: "block"
  block: "column"
  version: "1.0"
---

# Column: size and growth over time

## When it earns the slide

The claim is about how a quantity moved (grew, fell, doubled, slowed) and the periods are the story.

## Data

- Every period the section gives, oldest first, up to 12. Never skip years to smooth a trend.
- Actuals and forecasts go in one series. Mark forecast labels with F ("2031F") and set "forecast_from" to the
  first one.
- A 2nd or 3rd series only when the claim compares them, in the same unit. When scopes differ, the series name
  says so ("Europe, all consulting").
- If a table holds the whole series, write "from_table": "t1" instead of listing points.

## Growth labels

- "cagr": the claim is the long-run rate (4+ periods).
- "yoy": the claim is a speed-up or a slowdown.
- Two periods: "yoy" when the change between them is the point.
- None: the claim is the level itself.

## Focus

The latest actual period, or the forecast end if the headline is about the forecast. With 2-3 series: the
series the headline is about.

## Headlines that work

- "Electric two-wheeler sales grew {cagr n1 n5} a year to {n5} units in FY25"
- "Growth halved to {growth n4 n5} in FY25 as the subsidy fell"
- "Forecasts put 2030 sales at {n9}, up {cagr n5 n9} a year"

## Takeaways that work

The cause of the change, the part that drove it, and one caveat (a one-off, a low base, who made the
forecast, a scope difference).

## Don't

- A single point: no chart.
- No natural order, or labels over 16 characters: use bar_ranked.

## Example

{"type":"column","title":"Electric two-wheeler sales","from_table":"t1","focus":"FY25","growth":"yoy","forecast_from":"FY26F"}
