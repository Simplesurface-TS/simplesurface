---
name: example-kpi-band
description: Three or four headline measures read together, then what they mean. Use when the point is a set of measures of one business (unit economics, a scorecard of rates) rather than one figure or a trend.
when: Three or four headline measures read together, then what they mean. Use when the point is a set of measures of one business rather than one figure or a trend.
words: 130-180
ground: light
---

# KPI band and reading

What makes it work: the four measures sit in one dark band, so they read as one system, not four cards; each has a mono
kicker, the value large, and one line that says what it counts. The band is the slide's one dark element. Under it, two
columns say what the measures mean together and what they do not show, so the reader gets a judgement, not a dashboard.

## Label

```label
Unit economics
```

## Title

```title
A rapid bay now <em>pays its way</em>, and the shop gains on every stop
```

## Body

```html
<div class="ss-card ss-dark">
  <div class="ss-grid-4">
    <div class="ss-col">
      <p class="ss-kicker">Utilisation, 2024</p>
      <div class="ss-tile-value">{A2:n4}</div>
      <p class="ss-tile-label">of hours in use, against {A2:n5} to break even</p>
    </div>
    <div class="ss-col">
      <p class="ss-kicker">Route choice</p>
      <div class="ss-tile-value">{A3:n1}</div>
      <p class="ss-tile-label">of drivers without a home charger pick their stop by its charger</p>
    </div>
    <div class="ss-col">
      <p class="ss-kicker">Time on site</p>
      <div class="ss-tile-value">{A3:n2}<span class="ss-unit">min</span></div>
      <p class="ss-tile-label">average stay per charge</p>
    </div>
    <div class="ss-col">
      <p class="ss-kicker">Shop uplift</p>
      <div class="ss-tile-value">{A3:n4}</div>
      <p class="ss-tile-label">more spent per visit when a driver charges</p>
    </div>
  </div>
</div>
<div class="ss-grid-2">
  <div class="ss-col">
    <p class="ss-kicker">What they mean together</p>
    <p><b>Each stop earns twice.</b> <span class="ss-follow">The charge now covers its costs on an average site, and the half hour a driver waits is a half hour in our shop: {A3:n3} of drivers buy food or drink while they charge. Fuel never gave us that dwell time, and it is the time we sell into.</span></p>
  </div>
  <div class="ss-col">
    <p class="ss-kicker">What they do not show</p>
    <p><b>Averages hide the spread.</b> <span class="ss-follow">A bay on a major road earned {A2:n12} in 2024 against {A2:n13} in a town centre, so site choice matters more than any of these four numbers. Price holds only for drivers with no home charger: {A2:n6} at a rapid charger against {A2:n7} at home.</span></p>
  </div>
</div>
<div class="ss-strip">
  <p class="ss-lede"><b>The case is the stop, not the kilowatt-hour.</b> <span class="ss-follow">Judge each site on charge and shop together.</span></p>
</div>
```

## Sample facts

<!-- facts: A2 A3 -->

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
   "id": "A3",
   "title": "Fleet and Driver Survey 2025",
   "publisher": "Fleet and Driver Survey 2025",
   "text": "Of EV drivers without a home charger, 64% said a rapid charger on their regular route decides where they stop. Drivers stay an average of 26.5 minutes at a rapid charger, and 58% buy food or drink while they wait. Shop spend rises by GBP 6.40 a visit when a driver charges. Van fleets plan to electrify 40% of their vehicles by 2028."
  }
 ]
}
```
