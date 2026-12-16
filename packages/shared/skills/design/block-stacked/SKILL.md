---
name: block-stacked
description: Stacked columns showing the parts of a total across 2-10 periods or groups, 2-6 parts each; percent mode shows a mix shift. Use when the split changes over time; not for one period.
metadata:
  level: "block"
  block: "stacked"
  version: "1.0"
---

# Stacked: how the mix changes

## When it earns the slide

The claim is about composition moving: one part gaining share, or the total growing on the back of one part.

## Data

- "labels": the periods or groups, oldest first. "series": one per part, 2-6, each with one value per label.
- Every value is the same measure. The parts must make the total the section gives; keep its own "Other"
  part, never invent one.
- "percent": true when the claim is the mix (share gained); false when it is the size of each part.
- If a table holds it, write "from_table": "t1".

## Focus

The one part (series) the headline is about.

## Headlines that work

- "Online rose to {n9} of UK takeaway sales by 2024"
- "SUVs drove the growth, gaining {pp n3 n8} of share since FY20"
- "Exports now carry the rise in steel output"

## Takeaways that work

What drove the part that gained, which part lost share, and a caveat (a definition change, a missing part).

## Don't

- One period only: donut or bar_ranked.
- Parts that do not add up to the total: table.
- More than 6 parts: use a table, or the section's own broader groups.
- A growth rate stacked as if it were a part.

## Example

{"type":"stacked","title":"UK takeaway sales by channel","from_table":"t2","percent":true,"focus":"Online"}
