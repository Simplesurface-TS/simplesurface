---
name: block-donut
description: Donut of one whole split into 2-5 parts at one point in time, each part 5% or more, adding to 100% or a stated total. Use for a simple share split; anything else goes to a ranked bar.
metadata:
  level: "block"
  block: "donut"
  version: "1.0"
---

# Donut: one whole, few parts

## When it earns the slide

The claim is that one part dominates, or that a few parts make up the whole, and there are at most 5 parts.

## Data

- Parts of one whole: same measure, same period. They must sum to 100% or to a stated total within 1%; code
  checks.
- 2-5 parts, each at least 5%. Keep the section's own "Other" part; never make one up to close a gap.
- Part labels of at most 4 words.

## Focus

The part the headline names. Code puts its share in the centre.

## Headlines that work

- "Scooters make up {n6} of electric two-wheeler sales; motorcycles remain a niche"
- "Bulk buyers take {n4} of cement volume"
- "Private hospitals account for {n2} of MRI scans"

## Takeaways that work

Why the largest part leads, what sits in "Other", and whether the split is shifting (only if the section says
so).

## Don't

- More than 5 parts, parts under 5%, or parts that do not add up: bar_ranked.
- Two periods: never two donuts; use stacked with percent.
- Parts of different wholes (share of sales next to share of users).

## Example

{"type":"donut","title":"Electric two-wheeler sales by type, FY25","parts":[{"label":"Scooters","value":{"ref":"n6"}},{"label":"Motorcycles","value":{"ref":"n7"}}],"focus":"Scooters"}
