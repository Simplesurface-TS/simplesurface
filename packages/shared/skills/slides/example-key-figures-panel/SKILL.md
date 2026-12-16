---
name: example-key-figures-panel
description: One headline measure and three that support it, on a page whose Style stands the lead figure in a side panel. A Style's own example for its key-figure pages (forms.key_figures.example); no deck type's planner offers it.
when: One headline measure leads and three more measures of the same business support it, on a page whose Style stands the lead figure in a full-height side panel. Use when the point is a set of measures read together, one of them first.
words: 90-140
ground: light
---

# Key figures, the lead one in a side panel

What makes it work: the body leads with the one measure the title rests on, and the Style stands it in its side panel,
large, with one line that says what it counts. Beside it, three supporting measures sit in a row of ruled tiles, each
with a mono kicker, the value and one line, the first marked as the one that matters most. Under them, two short
columns say what the measures mean together and what they leave out, and one line closes on the judgement, so the reader
gets a verdict, not a dashboard.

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
<div class="ss-hero">
  <p class="ss-kicker">Utilisation, 2024</p>
  <div class="ss-hero-value">{A2:n4}</div>
  <p class="ss-hero-label">of hours a rapid charger was in use, past the {A2:n5} a site needs to break even.</p>
</div>
<div class="ss-grid-3">
  <div class="ss-tile ss-accent">
    <p class="ss-kicker">Route choice</p>
    <div class="ss-tile-value">{A3:n1}</div>
    <p class="ss-tile-label">of drivers without a home charger pick their stop by its charger</p>
  </div>
  <div class="ss-tile">
    <p class="ss-kicker">Time on site</p>
    <div class="ss-tile-value">{A3:n2}<span class="ss-unit">min</span></div>
    <p class="ss-tile-label">average stay per charge</p>
  </div>
  <div class="ss-tile">
    <p class="ss-kicker">Shop uplift</p>
    <div class="ss-tile-value">{A3:n4}</div>
    <p class="ss-tile-label">more spent per visit when a driver charges</p>
  </div>
</div>
<div class="ss-grid-2">
  <div class="ss-col">
    <p class="ss-kicker">What they mean together</p>
    <p><b>Each stop earns twice.</b> <span class="ss-follow">The charge covers its costs, and {A3:n3} of drivers buy food or drink while they wait.</span></p>
  </div>
  <div class="ss-col">
    <p class="ss-kicker">What they do not show</p>
    <p><b>Averages hide the spread.</b> <span class="ss-follow">A major-road bay earned {A2:n12} in 2024, a town-centre bay {A2:n13}, so site choice matters more than any one of these measures.</span></p>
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
