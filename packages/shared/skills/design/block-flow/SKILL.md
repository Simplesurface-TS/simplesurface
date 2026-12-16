---
name: block-flow
description: 3-6 stages in a real order, such as a value chain, a process or a route, each a name of up to 4 words and a line of up to 16. Use only when the section describes that sequence.
metadata:
  level: "block"
  block: "flow"
  version: "1.0"
---

# Flow: stages in order

## When it earns the slide

The claim is about where value, cost or time sits along a chain the section describes: raw material to
customer, order to delivery.

## Data

- 3-6 stages in the section's order. "name" of at most 4 words, "text" of at most 16.
- "value": a ref per stage only when the section gives the same measure for every stage (cost, margin, days).
- The chain is the section's, not a textbook one. Add no stage it does not name.

## Focus

None. Name the stage that matters in the headline.

## Headlines that work

- "Refiners, not miners, keep most of the margin in the copper chain"
- "Freight adds {n6} a tonne between the plant and the site"
- "Approvals, not construction, take most of a solar project's lead time"

## Takeaways that work

Where value is made or lost, the bottleneck, and the stage most likely to change.

## Don't

- A list with no real order: points.
- Stage values of different measures.
- Stages the section does not name.

## Example

{"type":"flow","title":"Cement from quarry to site","stages":[{"name":"Quarrying","text":"Limestone mined next to the plant"},{"name":"Clinker","text":"Kilns burn the mix; most energy is used here"},{"name":"Distribution","text":"Road freight to dealers and sites","value":{"ref":"n6"}}]}
