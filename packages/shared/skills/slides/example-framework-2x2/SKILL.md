---
name: example-framework-2x2
description: A words-first framework: two questions that sort the options into four boxes, each with its action. Use when the point is a way of deciding (where to play, what to do with each segment), not a measured result.
when: A words-first framework: two questions that sort the options into four boxes, each with its action. Use when the point is a way of deciding, not a measured result.
words: 140-190
ground: light
---

# Two-by-two framework

What makes it work: the two axes are questions a reader can answer for any case (is the traffic there; is the supply
there), set as mono labels along the top and the side. Each box names its action in bold, then says which sites fall in
it and why, with a figure where the facts give one. The one box the deck acts on is dark. No chart: the grid is the
exhibit.

## Label

```label
Where to build
```

## Title

```title
Two questions sort every site, and <em>one box gets built first</em>
```

## Body

```html
<div style="display:grid;grid-template-columns:1fr 3fr 3fr;gap:14px;flex:1">
  <div></div>
  <p class="ss-kicker">Supply ready today</p>
  <p class="ss-kicker">Needs a new connection</p>
  <p class="ss-kicker">Major road</p>
  <div class="ss-card ss-dark">
    <h3>Build now</h3>
    <p class="ss-follow">Traffic and power are both there. A bay here earned {A2:n12} in 2024, and the site opens in about {A5:n4} days. This is the first phase.</p>
  </div>
  <div class="ss-card ss-accent">
    <h3>Queue now, build later</h3>
    <p class="ss-follow">Worth the wait, but the average wait is {A5:n1} days. Apply for the connection this year so the site is ready for phase two.</p>
  </div>
  <p class="ss-kicker">Town centre</p>
  <div class="ss-card">
    <h3>Pilot slow charging</h3>
    <p class="ss-follow">The power is there but the traffic is not: a rapid bay earned {A2:n13}. Slower chargers for shoppers and residents cost less to fit.</p>
  </div>
  <div class="ss-card">
    <h3>Leave for now</h3>
    <p class="ss-follow">Low earnings and a long wait. Revisit only if a partner pays for the connection or a grant covers it.</p>
  </div>
</div>
<p class="ss-note">Every site is placed by its own traffic count and supply survey, not by the averages shown here.</p>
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
