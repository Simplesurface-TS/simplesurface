---
name: example-two-column
description: A verdict split two ways, as two numbered lists side by side. Use for approve now and hold, for and against, or what we will and will not do, when each side has two to four items with their reasons.
when: A verdict split two ways, as two numbered lists side by side. Use for approve now and hold, for and against, or what we will and will not do, each side with two to four items.
words: 110-160
ground: light
---

# Two-column contrast slide

What makes it work: the page is split down the middle, each side headed by a kicker that names it ("Approve now",
"Hold"), and each item is numbered by code with a short heading and one line of reason with its figure. The two lists
have the same shape, so the reader compares them row by row. A strip under both says what moves an item from one side to
the other.

## Label

```label
The split
```

## Title

```title
Build where the supply is ready, <em>hold where it is not</em>
```

## Body

```html
<div class="ss-grid-2">
  <div class="ss-col">
    <p class="ss-kicker">Approve now</p>
    <ol class="ss-points">
      <li><h3>Phase one sites</h3><p>{A6:n4} sites that already have a supply large enough for four bays, for {A6:n5} in all.</p></li>
      <li><h3>Major-road bays first</h3><p>They earned {A2:n12} a bay in 2024, the best return of any site type in the review.</p></li>
      <li><h3>Price at the market rate</h3><p>{A2:n6} at a rapid charger in 2024, the rate drivers already pay.</p></li>
      <li><h3>A grant bid</h3><p>For sites where the grid upgrade alone does not pay.</p></li>
    </ol>
  </div>
  <div class="ss-col">
    <p class="ss-kicker">Hold</p>
    <ol class="ss-points">
      <li><h3>Town-centre sites</h3><p>They earned {A2:n13} a bay in 2024, too little to repay the cost of a new build.</p></li>
      <li><h3>Sites waiting on the grid</h3><p>A new grid connection alone costs {A2:n9} a site, before any charger is bought.</p></li>
      <li><h3>Phase two</h3><p>Until phase one sites run above {A2:n5} utilisation.</p></li>
      <li><h3>Depot charging</h3><p>Until a van fleet signs on a phase one site.</p></li>
    </ol>
  </div>
</div>
<div class="ss-strip">
  <p><b>What moves a site across:</b> <span class="ss-follow">a firm grid date and a year above break-even at the sites like it.</span></p>
</div>
```

## Sample facts

<!-- facts: A2 A6 -->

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
   "id": "A6",
   "title": "Forecourt portfolio review",
   "publisher": "Forecourt portfolio review",
   "primary": true,
   "text": "The company runs 410 forecourts, of which 160 sit on major roads and 118 already have a supply large enough for four rapid bays. The first phase would equip 110 sites for GBP 52.8 million. Fuel volumes at the company's sites fell 6% in 2024. Shop sales were GBP 310 million in 2024, 38% of gross margin."
  }
 ]
}
```
