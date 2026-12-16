---
name: example-cover-meta
description: The deck's first page for a briefing with no single headline figure. Use for an analyst or market briefing whose value is the argument, where the cover's job is the answer in one sentence and the reading route.
when: The deck's first page for a briefing with no single headline figure. Use for an analyst or market briefing whose value is the argument.
words: 60-100
ground: dark left, light right (code's split cover)
---

# Cover with the answer and a metadata grid

What makes it work: the title names the subject and the sentence under it gives the answer, with its figures, so the
cover is not a topic page. With no hero figure, the right half is the reading route: who it is for, what it covers, the
data cut-off and where to start. "Read first" points at the one slide a busy reader should open.

Today the cover is code's (`coverPage`): the writer supplies the sentence and the meta values. The block below is those
inputs.

## Cover

```cover
{
  "kicker": "Market briefing",
  "title": "UK public charging, 2020 to 2030",
  "subtitle": "The public network grew {A1:n6} in 2024 to {A1:n5} charge points, yet plug-in cars took {A1:n8} of new sales: demand still runs ahead of supply, and grid connections, not drivers, now set the pace.",
  "date": "March 2025",
  "source": "Source: Charge Point Census 2025.",
  "meta": [
    { "label": "For", "value": "Strategy and investment teams" },
    { "label": "Covers", "value": "Network, demand, economics, competition, grid, policy" },
    { "label": "Data to", "value": "Year end 2024; census outlook to 2030" },
    { "label": "Read first", "value": "The bottom line on page two" }
  ]
}
```

## Sample facts

<!-- facts: A1 -->

```facts
{
 "sources": [
  {
   "id": "A1",
   "title": "Charge Point Census 2025",
   "publisher": "Charge Point Census 2025",
   "text": "Public charge points in the UK numbered 25,000 in 2020, 29,600 in 2021, 37,100 in 2022, 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024. Rapid and ultra-rapid chargers were 19% of public charge points in 2024. Plug-in cars made up 25% of new car registrations in 2024. In 2030 the census expects 145,000 public charge points."
  }
 ]
}
```
