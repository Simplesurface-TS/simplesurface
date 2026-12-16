---
name: example-bluf
description: The bottom line up front, on page two. Use when the reader must get the whole argument in one page before the proof: what is changing, what is true, what holds us back, and the ask.
when: The bottom line up front, on page two. Use when the reader must get the whole argument in one page before the proof.
words: 140-190
ground: light
---

# Bottom line up front

What makes it work: the title is the recommendation itself. Three columns give the argument's three legs under mono
kickers (what is changing, what is true, what holds us back), each a bold claim with its figure and one line of why. A
dark band across the foot states the ask in one sentence, so the decision is the last thing the eye lands on. Nothing
here is proved yet; each column points at the slide that proves it.

## Label

```label
Bottom line
```

## Title

```title
Build charging on <em>forecourts that are ready now</em>; let the grid set the pace
```

## Body

```html
<div class="ss-grid-3">
  <div class="ss-col">
    <p class="ss-kicker">What is changing</p>
    <div class="ss-tile-value">{A7:n2}</div>
    <p class="ss-muted">zero-emission share of new car sales required in 2030</p>
    <h3>Drivers are arriving faster than chargers.</h3>
    <p>Plug-in cars were {A1:n8} of new sales in 2024, and the mandate rises every year to 2035. <span class="ss-follow">The public network grew {A1:n6} last year and still trails demand.</span></p>
  </div>
  <div class="ss-col">
    <p class="ss-kicker">What is true</p>
    <div class="ss-tile-value">{A2:n4}</div>
    <p class="ss-muted">rapid-charger utilisation in 2024, past break-even</p>
    <h3>A rapid bay now pays its way.</h3>
    <p>A site breaks even at about {A2:n5}, and a driver who charges spends {A3:n4} more in the shop. <span class="ss-follow">Our fuel volumes fell {A6:n6} in the same year.</span></p>
  </div>
  <div class="ss-col">
    <p class="ss-kicker">What holds us back</p>
    <div class="ss-tile-value">{A5:n1}<span class="ss-unit">days</span></div>
    <p class="ss-muted">average wait for a new grid connection in 2024</p>
    <h3>The grid queue, not the customer.</h3>
    <p>The wait was {A5:n2} days in 2021 and keeps growing. <span class="ss-follow">Sites that reuse an existing supply skip most of that wait, and {A6:n3} of our forecourts already have one.</span></p>
  </div>
</div>
<div class="ss-strip">
  <div class="ss-card ss-dark">
    <p class="ss-kicker">The ask</p>
    <p class="ss-lede"><b>Approve a first phase of {A6:n4} ready sites for {A6:n5}.</b> <span class="ss-follow">Phase two returns to this board with a year of utilisation data and a firm grid date for each site.</span></p>
  </div>
</div>
```

## Sample facts

<!-- facts: A1 A2 A3 A5 A6 A7 -->

```facts
{
 "sources": [
  {
   "id": "A1",
   "title": "Charge Point Census 2025",
   "publisher": "Charge Point Census 2025",
   "text": "Public charge points in the UK numbered 25,000 in 2020, 29,600 in 2021, 37,100 in 2022, 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024. Rapid and ultra-rapid chargers were 19% of public charge points in 2024. Plug-in cars made up 25% of new car registrations in 2024. In 2030 the census expects 145,000 public charge points."
  },
  {
   "id": "A2",
   "title": "Rapid Charging Economics Review",
   "publisher": "Rapid Charging Economics Review",
   "text": "Average utilisation of rapid chargers was 7% in 2021, 9% in 2022, 11% in 2023 and 14% in 2024. A rapid site breaks even at about 12% utilisation. The average price at a rapid charger was GBP 0.79 per kWh in 2024, against GBP 0.25 per kWh for charging at home. A four-bay rapid site costs GBP 480,000 to build: the grid connection GBP 170,000, the chargers GBP 220,000 and civil works GBP 90,000. Sites on major roads earned GBP 61,000 a bay in 2024; town-centre sites earned GBP 23,000 a bay."
  },
  {
   "id": "A3",
   "title": "Fleet and Driver Survey 2025",
   "publisher": "Fleet and Driver Survey 2025",
   "text": "Of EV drivers without a home charger, 64% said a rapid charger on their regular route decides where they stop. Drivers stay an average of 26.5 minutes at a rapid charger, and 58% buy food or drink while they wait. Shop spend rises by GBP 6.40 a visit when a driver charges. Van fleets plan to electrify 40% of their vehicles by 2028."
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
  },
  {
   "id": "A7",
   "title": "ZEV mandate",
   "publisher": "ZEV mandate",
   "text": "The ZEV mandate sets the zero-emission share of new car sales at 28% in 2025, rising to 80% in 2030 and 100% in 2035. The Rapid Charging Fund offers grants of up to GBP 950 million for sites where grid upgrades are uneconomic."
  }
 ]
}
```
