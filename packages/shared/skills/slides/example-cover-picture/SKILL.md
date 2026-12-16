---
name: example-cover-picture
description: The deck's first page with a picture behind the title. Use for a briefing about a place, a product or an asset the reader should picture (a site, a fleet, a plant), when one calm illustration sets the scene better than a figure.
when: The deck's first page with a picture behind the title. Use for a briefing about a place, a product or an asset the reader should picture.
words: 60-100
ground: dark left with a picture under it, light right (code's split cover)
---

# Cover with a picture

What makes it work: the dark left half carries the kicker, the title and the one sentence that states the answer, laid
over a calm picture of the thing the deck is about; code darkens the picture so the words read. The right half keeps the
meta rows a reader looks for. The picture sets the scene; the sentence still names its figures, so the cover says what
the deck proves. A picture of figures, a chart, a real person or a real company's logo is never asked for.

Today the cover is code's (`coverPage`): the writer supplies the sentence and the meta values, and the plan asks for
the picture in one line (`cover_picture`). The block below is those inputs.

## Cover

```cover
{
  "kicker": "Board pre-read",
  "title": "Rapid charging on our forecourts",
  "subtitle": "Our Leeds site can host eight rapid bays on its existing {A7:n1} of spare capacity: we ask the board to fund it as the first phase.",
  "picture": "A quiet forecourt at dusk with rapid chargers under a canopy, flat illustration, muted blues and greens",
  "date": "March 2025",
  "source": "Source: Forecourt portfolio review.",
  "meta": [
    { "label": "For", "value": "The board" },
    { "label": "Decision", "value": "Fund the first phase" },
    { "label": "Data to", "value": "Year end 2024" }
  ]
}
```

## Sample facts

<!-- facts: A7 -->

```facts
{
 "sources": [
  {
   "id": "A7",
   "title": "Forecourt portfolio review",
   "publisher": "Forecourt portfolio review",
   "text": "The Leeds forecourt's grid connection has 1.2 MW of spare capacity. About 18,000 vehicles pass the site each day, the most of any site in the portfolio."
  }
 ]
}
```
