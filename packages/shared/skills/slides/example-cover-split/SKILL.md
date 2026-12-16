---
name: example-cover-split
description: The deck's first page when one figure frames the whole decision. Use for a board, committee or ministerial deck whose ask has a headline number (the capital requested, the gap to close).
when: The deck's first page when one figure frames the whole decision. Use for a board, committee or ministerial deck whose ask has a headline number.
words: 60-100
ground: dark left, light right (code's split cover)
---

# Split cover with a hero figure

What makes it work: the dark left half carries the kicker, the deck's title and one sentence that states the answer,
not the topic. The light right half carries the one figure the reader is asked to approve, then the meta rows a board
secretary looks for (who it is for, the decision, the data cut-off, the sources). The sentence names its figures, so the
cover already says what the deck proves.

Today the cover is code's (`coverPage`): the writer supplies the sentence, the hero ref and its label, and the meta
values. The block below is those inputs.

## Cover

```cover
{
  "kicker": "Board pre-read · Decision required",
  "title": "Rapid charging on our forecourts",
  "subtitle": "Utilisation passed break-even in 2024 at {A2:n4}, and {A6:n3} of our sites can connect without joining the grid queue: we ask the board to fund a first phase and gate the rest on its results.",
  "hero": { "ref": "A6:n5", "label": "Capital asked for the first phase, on sites that already have the supply" },
  "date": "March 2025",
  "source": "Sources: Rapid Charging Economics Review; Forecourt portfolio review.",
  "meta": [
    { "label": "For", "value": "The board" },
    { "label": "Decision", "value": "Approve phase one; hold phase two" },
    { "label": "Data to", "value": "Year end 2024" },
    { "label": "Sources", "value": "Seven, each named on its slide" },
    { "label": "Read first", "value": "The decision on page eleven" }
  ]
}
```

## Sample facts

<!-- facts: A2 A6 -->

```facts
{
 "sources": [
  {
   "id": "A2",
   "title": "Rapid Charging Economics Review",
   "publisher": "Rapid Charging Economics Review",
   "text": "Average utilisation of rapid chargers was 7% in 2021, 9% in 2022, 11% in 2023 and 14% in 2024. A rapid site breaks even at about 12% utilisation. The average price at a rapid charger was GBP 0.79 per kWh in 2024, against GBP 0.25 per kWh for charging at home. A four-bay rapid site costs GBP 480,000 to build: the grid connection GBP 170,000, the chargers GBP 220,000 and civil works GBP 90,000. Sites on major roads earned GBP 61,000 a bay in 2024; town-centre sites earned GBP 23,000 a bay."
  },
  {
   "id": "A6",
   "title": "Forecourt portfolio review",
   "publisher": "Forecourt portfolio review",
   "primary": true,
   "text": "The company runs 410 forecourts, of which 160 sit on major roads and 118 already have a supply large enough for four rapid bays. The first phase would equip 110 sites for GBP 52.8 million. Fuel volumes at the company's sites fell 6% in 2024. Shop sales were GBP 310 million in 2024, 38% of gross margin."
  }
 ]
}
```
