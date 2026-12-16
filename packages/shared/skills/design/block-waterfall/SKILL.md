---
name: block-waterfall
description: Bridge from a start value to an end value through 2-8 signed steps, such as a cost build-up or what moved a figure between two years. Use only when the steps add up to the end.
metadata:
  level: "block"
  block: "waterfall"
  version: "1.0"
---

# Waterfall: what builds or bridges a total

## When it earns the slide

The claim is how a total is made up (raw material, energy, labour, margin) or what moved a figure from one
year to the next.

## Data

- "start": the opening value or the first cost layer. "steps": 2-8, each with "direction" up or down.
  "end": the closing value, when the section gives it.
- Read each sign from the sentence ("fell by", "added"): the numbers list holds magnitudes only.
- One measure throughout. Start plus steps must equal the end within 1%; code checks and notes a mismatch.
- Step labels of at most 4 words.

## Focus

None: the bridge is the point. Name the biggest step in the headline instead.

## Headlines that work

- "Energy added {n6} a tonne, most of the rise in steel costs since 2021"
- "Raw material makes up {share n3 n1} of the cost of cement"
- "Price cuts wiped out the volume gain in FY25"

## Takeaways that work

The largest step and its cause, the step most likely to move next, and what the section leaves out.

## Don't

- Steps that do not add up, or a missing step: table.
- Parts with no build-up or bridge: donut or bar_ranked.
- Guessing a sign the section does not state.

## Example

{"type":"waterfall","title":"Cost of a tonne of cement","start":{"label":"Raw material","value":{"ref":"n3"}},"steps":[{"label":"Energy","value":{"ref":"n4"},"direction":"up"},{"label":"Freight","value":{"ref":"n5"},"direction":"up"}],"end":{"label":"Total cost","value":{"ref":"n1"}}}
