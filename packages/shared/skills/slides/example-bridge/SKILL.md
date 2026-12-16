---
name: example-bridge
description: A total built up (or broken down) from its parts, with the part that matters marked. Use for a cost build-up, a margin bridge or a change from one year to the next, when the parts sum to a stated total.
when: A total built up or broken down from its parts, with the part that matters marked. Use for a cost build-up, a margin bridge or a year-on-year change.
words: 60-110
ground: light
---

# Bridge: a total from its parts

What makes it work: a waterfall drawn by code from figures that sum to the source's own total, so the bridge checks
itself. Beside it, one note per step says what drives that part and whether we can change it; the step the title names
gets the dark card. The share in the title is calculated by code from the two figures, never typed.

## Label

```label
Site cost
```

## Title

```title
The grid connection is <em>over a third of what a site costs</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <div data-chart="c1" style="height:440px"></div>
  </div>
  <div class="ss-col" style="flex:2">
    <div>
      <div class="ss-card ss-dark">
        <p class="ss-kicker">Grid connection · {share A2:n9 A2:n8}</p>
        <p><b>{A2:n9}, and rising:</b> <span class="ss-follow">up {A5:n5} between 2022 and 2024. Reusing a supply avoids most of it.</span></p>
      </div>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Chargers</p>
      <p><b>{A2:n10}</b> <span class="ss-follow">for four rapid units, priced by tender.</span></p>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Civil works</p>
      <p><b>{A2:n11}</b> <span class="ss-follow">for groundworks, canopy and bays.</span></p>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Against what a bay earns</p>
      <p><b>{A2:n12} a bay</b> <span class="ss-follow">on a major road in 2024, so the build pays back fastest where the connection is cheap.</span></p>
    </div>
  </div>
</div>
```

## Charts

```charts
[
  {
    "id": "c1",
    "w": 680,
    "h": 440,
    "type": "waterfall",
    "title": "Cost to build a four-bay rapid site",
    "start": { "label": "Grid connection", "value": { "ref": "A2:n9" } },
    "steps": [
      { "label": "Chargers", "value": { "ref": "A2:n10" }, "direction": "up" },
      { "label": "Civil works", "value": { "ref": "A2:n11" }, "direction": "up" }
    ],
    "end": { "label": "Four-bay site", "value": { "ref": "A2:n8" } }
  }
]
```

## Sample facts

<!-- facts: A2 A5 -->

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
   "id": "A5",
   "title": "Grid Connections Study",
   "publisher": "Grid Connections Study",
   "text": "The average wait for a grid connection at a new rapid site was 430 days in 2024, against 250 in 2021. In the worst regions the wait was 940 days. Sites that reuse an existing supply connect in about 120 days. Connection costs rose 22% between 2022 and 2024."
  }
 ]
}
```
