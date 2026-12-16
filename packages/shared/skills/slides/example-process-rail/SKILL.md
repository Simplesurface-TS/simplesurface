---
name: example-process-rail
description: Steps, stages or a timeline in order, with the one stage that decides the outcome marked. Use for a process, a value chain, a build sequence or a plan by quarter, when where things fail matters more than the steps themselves.
when: Steps, stages or a timeline in order, with the one stage that decides the outcome marked. Use for a process, a value chain, a build sequence or a plan by quarter.
words: 150-200
ground: light
---

# Process rail with the bottleneck marked

What makes it work: five stages read left to right on one rail, each with the same three parts (stage, what happens,
how long), so the one that breaks the pattern stands out. The bottleneck is the only dark box. The figures sit on the
stage they belong to, not in a separate chart. Under the rail, two short panels say why the bottleneck decides the plan
and what we do about it, so the slide ends on an action, not a diagram.

## Label

```label
Path to a live site
```

## Title

```title
Of five stages to open a site, <em>the grid connection takes longest</em>
```

## Body

```html
<div style="display:grid;grid-template-columns:repeat(5, minmax(0, 1fr));gap:14px">
  <div class="ss-card">
    <p class="ss-kicker">Site</p>
    <h3>Choose and secure</h3>
    <p class="ss-muted" style="font-size:14px">Traffic counts, lease or freehold check, planning view.</p>
    <p class="ss-mono ss-muted" style="font-size:12px;text-transform:uppercase">Weeks · property team</p>
  </div>
  <div class="ss-card">
    <p class="ss-kicker">Design</p>
    <h3>Layout and load</h3>
    <p class="ss-muted" style="font-size:14px">Bay layout, power needed, an application to the network operator.</p>
    <p class="ss-mono ss-muted" style="font-size:12px;text-transform:uppercase">Weeks · engineering</p>
  </div>
  <div class="ss-card ss-dark">
    <p class="ss-kicker">Grid</p>
    <h3>Wait for the connection</h3>
    <p class="ss-muted" style="font-size:14px">{A5:n1} days on average in 2024, up from {A5:n2} in 2021; up to {A5:n3} in the worst regions.</p>
    <p class="ss-mono" style="font-size:12px;text-transform:uppercase">Bottleneck · network operator</p>
  </div>
  <div class="ss-card">
    <p class="ss-kicker">Build</p>
    <h3>Civil works and chargers</h3>
    <p class="ss-muted" style="font-size:14px">Chargers {A2:n10} and civil works {A2:n11} for a four-bay site.</p>
    <p class="ss-mono ss-muted" style="font-size:12px;text-transform:uppercase">Months · contractor</p>
  </div>
  <div class="ss-card">
    <p class="ss-kicker">Open</p>
    <h3>Commission and list</h3>
    <p class="ss-muted" style="font-size:14px">Testing, payment set-up and listing on the main charging apps.</p>
    <p class="ss-mono ss-muted" style="font-size:12px;text-transform:uppercase">Weeks · operations</p>
  </div>
</div>
<div class="ss-grid-3">
  <div class="ss-panel">
    <p class="ss-kicker">Why it decides the plan</p>
    <p>The connection is also the largest single cost: {A2:n9} of a {A2:n8} site, and it rose {A5:n5} between 2022 and 2024. <span class="ss-follow">A site that waits two years earns nothing while its capital sits idle, and the queue is getting longer, not shorter.</span></p>
  </div>
  <div class="ss-panel">
    <p class="ss-kicker">How we shorten it</p>
    <p>Start where a large supply already exists. <span class="ss-follow">A site that reuses its connection opens in about {A5:n4} days, and {A6:n3} of our forecourts have one today: enough for the whole first phase.</span></p>
  </div>
  <div class="ss-panel">
    <p class="ss-kicker">What we still need</p>
    <p>A firm date from each network operator. <span class="ss-follow">The averages hide wide regional spread, so every second-phase site needs its own quote and date before it enters the plan or the budget.</span></p>
  </div>
</div>
```

## Sample facts

<!-- facts: A2 A5 A6 -->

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
