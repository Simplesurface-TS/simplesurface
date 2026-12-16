---
name: example-hero-exhibit
description: One figure carries the slide and a series proves it. Use when a single number is the point (a size, a total, a level) and the facts hold four or more comparable periods to chart beside it.
when: One figure carries the slide and a series proves it. Use when a single number is the point and the facts hold four or more comparable periods to chart beside it.
words: 120-170
ground: light
---

# Hero number with an exhibit

What makes it work: the hero takes a third of the width and is a light card with an accent rule, not a dark slab, so the
chart beside it stays the thing the eye reads second. The hero's label carries the qualifiers (the year, the scope). Under
the chart, three short notes give pace, mix and outlook, each with its own figure, so the right side is full without
padding. A caveat sits under the hero in a panel, where a reader looks after the number.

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
<div class="ss-row">
  <div class="ss-col" style="flex:1">
    <div class="ss-card ss-accent ss-hero">
      <p class="ss-kicker">Public charge points, end of 2024</p>
      <div class="ss-hero-value" style="font-size:88px">{A1:n5}<span class="ss-unit">points</span></div>
      <p class="ss-hero-label">Up <b>{A1:n6}</b> in 2024 alone, the fastest year on record; rapid and ultra-rapid units are {A1:n7} of the network.</p>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Read with care</p>
      <p class="ss-note">The census counts public connectors only. Depot and home chargers sit outside it, so the series understates the charging a driver can reach; it is the right base for a public network, not for the whole market.</p>
    </div>
  </div>
  <div class="ss-col" style="flex:2">
    <div data-chart="c1" style="height:280px"></div>
    <div class="ss-grid-3">
      <div>
        <p class="ss-kicker">Pace</p>
        <p><b>{cagr A1:n1 A1:n5} a year</b> <span class="ss-follow">compound growth since 2020, and every year added more points than the one before.</span></p>
      </div>
      <div>
        <p class="ss-kicker">Demand</p>
        <p><b>{A1:n8} of new cars</b> <span class="ss-follow">were plug-in in 2024, so the fleet that needs public charging grows faster than the network.</span></p>
      </div>
      <div>
        <p class="ss-kicker">Outlook</p>
        <p><b>{A1:n9} in 2030</b> <span class="ss-follow">in the census's central view: {cagr A1:n5 A1:n9} a year, slower than today but on a far bigger base.</span></p>
      </div>
    </div>
  </div>
</div>
```

## Charts

```charts
[
  {
    "id": "c1",
    "w": 752,
    "h": 280,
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
