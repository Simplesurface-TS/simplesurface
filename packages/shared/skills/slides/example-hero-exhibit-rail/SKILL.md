---
name: example-hero-exhibit-rail
description: One figure carries the slide and a series proves it, on a page whose Style stands its hero in a rail. A Style's own example for its hero pages (forms.hero.example); no deck type's planner offers it.
when: One figure carries the slide and a series proves it, on a page whose Style stands the hero and a takeaway line in a rail beside the body. Use when a single number is the point and the facts hold four or more comparable periods to chart under it.
words: 60-100
ground: light
---

# Hero number with an exhibit, in a rail

What makes it work: the body leads with the hero and one takeaway line, and the Style stands both in its rail, so the
figure reads first, at the rail's own size, with the scope and year in its label. The chart then has the whole column
to itself, at full width, where a series reads best; three short notes under it give pace, mix and outlook, each with
its own figure. Nothing shares a row with the chart, so nothing is squeezed into a third of the column. When the facts
hold no series to chart, the hero, the takeaway and the notes carry the slide and the chart is left out.

## Label

```label
Network growth
```

## Title

```title
Public charging has <em>nearly tripled since 2020</em> and is still accelerating
```

## Body

```html
<div class="ss-hero">
  <p class="ss-kicker">Public charge points, end of 2024</p>
  <div class="ss-hero-value">{A1:n5}<span class="ss-unit">points</span></div>
  <p class="ss-hero-label">Up <b>{A1:n6}</b> in 2024 alone.</p>
</div>
<p class="ss-takeaway">Each year since 2020 added more than the last.</p>
<div data-chart="c1" style="height:340px"></div>
<div class="ss-grid-3">
  <div>
    <p class="ss-kicker">Pace</p>
    <p><b>{cagr A1:n1 A1:n5} a year</b> <span class="ss-follow">compound growth since 2020.</span></p>
  </div>
  <div>
    <p class="ss-kicker">Mix</p>
    <p><b>{A1:n7} rapid or ultra-rapid</b> <span class="ss-follow">of public charge points in 2024.</span></p>
  </div>
  <div>
    <p class="ss-kicker">Outlook</p>
    <p><b>{A1:n9} in 2030</b> <span class="ss-follow">as the census expects: {cagr A1:n5 A1:n9} a year, slower than today.</span></p>
  </div>
</div>
```

## Charts

```charts
[
  {
    "id": "c1",
    "w": 840,
    "h": 340,
    "type": "line",
    "title": "Public charge points, number at year end",
    "series": [
      {
        "name": "Public charge points",
        "points": [
          { "label": "2020", "value": { "ref": "A1:n1" } },
          { "label": "2021", "value": { "ref": "A1:n2" } },
          { "label": "2022", "value": { "ref": "A1:n3" } },
          { "label": "2023", "value": { "ref": "A1:n4" } },
          { "label": "2024", "value": { "ref": "A1:n5" } }
        ]
      }
    ],
    "focus": "2024"
  }
]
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
