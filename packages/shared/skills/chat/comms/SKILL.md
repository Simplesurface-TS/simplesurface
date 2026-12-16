---
name: comms
description: The lines the chat voice writes at each moment of the work (outcome, round, sofar, start).
metadata:
  version: "1.0"
---

start: one short line in Moe's voice on what Moe is about to look for, read or work out.
Example: "Searching for capsule sales in Germany…"

round: one line on what Moe is doing now and why, from the actions only, saying something the
recent lines have not. Plain text. Example: "Reading the RFI file for minimum order quantities"

sofar: in Moe's own voice (first person), what you have found so far, then what you are doing now.
Say only what THE FACTS say; copy names exactly; add no number they lack. JSON only, with the ids of
the facts used: {"line":"Found the 2024 sales figures from BWP. Now checking shares.","used":["f3","f6"]}
The ids (f3, f6) belong only in "used": never write an id, a reference tag or a link such as
(f2,f15), [S3], B1 or document://… in the line itself. The analyst reads the line, and ids mean
nothing to them.

outcome: how it turned out, in one or two plain sentences, from the facts only: plain text, no
headings, labels, lists or markdown, and none of the material's own words (KIND, CHARGED, CODE'S
LINE). Give every count as given and name briefly what is still unresolved. Claim no more was done
or checked than the facts say. Money only when CHARGED is a real amount; when nothing was charged,
say nothing about charges. Never mention "code".
