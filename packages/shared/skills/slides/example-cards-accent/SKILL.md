---
name: example-cards-accent
description: Three or four parallel parts of one answer, one of which matters most. Use for "where the value is", "four levers" or "what each segment needs", when the parts are peers but one is the turn of the argument.
when: Three or four parallel parts of one answer, one of which matters most. Use when the parts are peers but one is the turn of the argument.
words: 150-200
ground: light
---

# Four cards, one dark

What makes it work: four cards with the same parts in the same order (a mono kicker, a bold head with its figure, two or
three lines of why), so they read as one set. One card is dark: the part the title is about. Each card holds a figure,
so no card is a hollow box. A strip under the cards says what the set adds up to.

## Label

```label
Where the money is
```

## Title

```title
A charging stop earns four ways, and <em>the shop is the one rivals lack</em>
```

## Body

```html
<div class="ss-grid-4">
  <div class="ss-card">
    <p class="ss-kicker">Energy margin</p>
    <h3>{A2:n6} a charge</h3>
    <p class="ss-follow">Against {A2:n7} at home, with bays busy {A2:n4} of the time in 2024. The margin is real but competed away first as operators fight on price.</p>
    <p class="ss-kicker">For us</p>
    <p>Price to fill the bays, not to maximise the margin.</p>
  </div>
  <div class="ss-card ss-dark">
    <p class="ss-kicker">Shop uplift</p>
    <h3>{A3:n4} more a visit</h3>
    <p class="ss-follow">{A3:n3} of drivers buy food or drink during a {A3:n2}-minute stop. A pure charging operator has no shop to sell from.</p>
    <p class="ss-kicker">For us</p>
    <p>Our edge: every stop is a shop visit.</p>
  </div>
  <div class="ss-card">
    <p class="ss-kicker">Fleet contracts</p>
    <h3>{A3:n5} of vans by 2028</h3>
    <p class="ss-follow">Van fleets plan to go electric fast and buy charging by contract, which steadies a site's daytime load.</p>
    <p class="ss-kicker">For us</p>
    <p>Sign one regional fleet with the first sites.</p>
  </div>
  <div class="ss-card">
    <p class="ss-kicker">Site value</p>
    <h3>{A2:n12} a bay</h3>
    <p class="ss-follow">What a major-road bay earned in 2024, against {A2:n13} in a town centre. Location sets the ceiling.</p>
    <p class="ss-kicker">For us</p>
    <p>Start on major roads, where the ceiling is high.</p>
  </div>
</div>
<div class="ss-strip">
  <p class="ss-kicker">What it adds up to</p>
  <p class="ss-lede"><b>We should compete on the stop, not the kilowatt-hour.</b> <span class="ss-follow">Price the charge to fill the bays and earn the margin in the shop, where the dedicated operators cannot follow.</span></p>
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
