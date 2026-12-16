---
name: example-options-recommended
description: Two to four options side by side with one recommended. Use when the reader must choose between courses of action and each has a cost, a trade-off and a verdict.
when: Two to four options side by side with one recommended. Use when the reader must choose between courses of action and each has a cost, a trade-off and a verdict.
words: 160-220
ground: light
---

# Options, one recommended

What makes it work: every option card has the same four parts in the same order (what it is, its cost, its trade-off,
a verdict), so the eye compares across. The recommended option is the only dark card, so the choice is visible before a
word is read. Costs are figures where the facts give them and plain words where they do not ("Not costed"), never a
blank. The strip under the cards states the ask in one sentence.

## Label

```label
Options
```

## Title

```title
Three ways to enter; <em>building on ready sites first</em> carries the least risk
```

## Body

```html
<div class="ss-grid-3">
  <div class="ss-card">
    <p class="ss-kicker">Option A · Lease</p>
    <h3>Lease forecourt space to an operator</h3>
    <p class="ss-follow">An operator builds and runs it; we take rent.</p>
    <p class="ss-kicker">Cost</p>
    <p><b>None up front</b></p>
    <p class="ss-kicker">First chargers live</p>
    <p><b>On the operator's timetable</b></p>
    <p class="ss-kicker">Trade-off</p>
    <p class="ss-follow">Rent is small beside a bay earning {A2:n12} a year on a major road, and the operator owns the customer.</p>
    <p><span class="ss-chip">Not recommended</span></p>
  </div>
  <div class="ss-card ss-dark">
    <p class="ss-kicker">Option B · Phased build</p>
    <h3>Equip the {A6:n4} sites with supply</h3>
    <p class="ss-follow">Each reuses its connection: no grid queue.</p>
    <p class="ss-kicker">Cost</p>
    <p><b>{A6:n5}</b> for the first phase</p>
    <p class="ss-kicker">First chargers live</p>
    <p><b>About {A5:n4} days</b> from approval</p>
    <p class="ss-kicker">Trade-off</p>
    <p class="ss-follow">Capital at risk if utilisation stalls; a second phase waits on the first one's results.</p>
    <p><span class="ss-chip ss-good">Recommended</span></p>
  </div>
  <div class="ss-card">
    <p class="ss-kicker">Option C · Full network</p>
    <h3>Build on all {A6:n2} major-road sites now</h3>
    <p class="ss-follow">Takes the best sites before rivals do.</p>
    <p class="ss-kicker">Cost</p>
    <p><b>Not costed</b></p>
    <p class="ss-kicker">First chargers live</p>
    <p><b>{A5:n1} days</b> on average</p>
    <p class="ss-kicker">Trade-off</p>
    <p class="ss-follow">Most sites need a new connection, and the wait runs to {A5:n3} days in the worst regions.</p>
    <p><span class="ss-chip">Not now</span></p>
  </div>
</div>
<div class="ss-strip">
  <p class="ss-lede"><b>The ask today: approve option B and its {A6:n5}.</b> <span class="ss-follow">Option C returns only if phase one clears break-even.</span></p>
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
