---
name: block-bar-ranked
description: Horizontal bars ranking one measure across 2-12 items at one point in time, biggest first, Others last. Use for shares, segments, regions or companies; not for periods in time order.
metadata:
  level: "block"
  block: "bar_ranked"
  version: "1.0"
---

# Ranked bar: who or what is biggest

## When it earns the slide

The claim is an order: which item leads, by how much, or where one item sits among its peers.

## Data

- One measure, one period, one scope for every bar. Growth rates can be ranked when they cover the same
  period.
- 2-12 items; labels of at most 6 words, as the section names them. Code sorts and puts "Others" last.
- Two items are a chart too. When both are above zero and one is at least 1.5 times the other, code writes how many times beside the bars ("67×"); don't repeat that figure as a tile or a takeaway.
- Keep the section's own "Others" item. Never invent one to close a whole.
- If a table holds the items, write "from_table": "t1".

## Focus

The item the headline names: usually the leader, or the one that moved or stands apart.

## Headlines that work

- "Ola leads electric scooter sales with {n4} of the FY25 market"
- "The top three brands hold {sum n2 n3 n4} of UK sales"
- "Maharashtra alone accounts for {n3} of new EV registrations"
- "US private AI investment was {ratio n1 n2} China's in 2025"

## Takeaways that work

The gap between the leader and the runner-up, why the leader leads (as the section says), and a caveat on
the panel, scope or period.

## Don't

- Items in time order: use column.
- One whole in 5 or fewer parts, each 5% or more, where the whole is the point: donut.
- Different measures, periods or scopes on one axis: split them, or use a table.
- A single item: no chart.

## Example

{"type":"bar_ranked","title":"Electric scooter share by brand, FY25","from_table":"t1","focus":"Ola Electric"}
