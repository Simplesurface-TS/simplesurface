---
name: example-hero-number
description: One figure carries the slide on its own, with what it means beside it. Use when a single number (a size, a total, a level) is the point and the facts hold no series to chart beside it.
when: One figure carries the slide on its own, with what it means beside it. Use when a single number is the point and the facts hold no series to chart beside it.
words: 70-110
ground: light
---

# Hero number slide

What makes it work: the number fills the left of the page at display size, in a light card with an accent rule, and its
label carries the scope and the year, so the figure reads on its own. On the right, three panels say why it matters, who
it reaches and what follows, each one bold clause, with a figure where the facts give one; a strip under both says what
the number means. There is no chart: with no series to show, a chart would be a single bar, so the number is drawn as a
number.

## Label

```label
Shop sales
```

## Title

```title
The shop is already <em>a business in its own right</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-card ss-accent ss-hero" style="flex:3">
    <p class="ss-kicker">Shop sales, 2024</p>
    <div class="ss-hero-value">{A6:n7}</div>
    <p class="ss-hero-label">Across our {A6:n1} forecourts: {A6:n8} of gross margin, earned in a year when fuel volumes at the same sites fell {A6:n6}.</p>
  </div>
  <div class="ss-col" style="flex:2;justify-content:center;gap:24px">
    <div class="ss-panel">
      <p class="ss-kicker">Why it matters</p>
      <p><b>Charging feeds the shop.</b> <span class="ss-follow">A driver who charges spends {A3:n4} more a visit than one who only buys fuel.</span></p>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Who stops</p>
      <p><b>{A3:n3} of drivers buy food or drink</b> <span class="ss-follow">while they wait at a rapid charger.</span></p>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">What follows</p>
      <p><b>Plan bays around the shop.</b> <span class="ss-follow">Put them where the shop is strongest, not only where the grid is ready, and size the shop for drivers who stay.</span></p>
    </div>
  </div>
</div>
<div class="ss-strip">
  <p><b>The shop is the business charging grows.</b> <span class="ss-follow">The bays are how drivers reach it.</span></p>
</div>
```

## Sample facts

<!-- facts: A3 A6 -->

```facts
{
 "sources": [
  {
   "id": "A3",
   "title": "Fleet and Driver Survey 2025",
   "publisher": "Fleet and Driver Survey 2025",
   "text": "Of EV drivers without a home charger, 64% said a rapid charger on their regular route decides where they stop. Drivers stay an average of 26.5 minutes at a rapid charger, and 58% buy food or drink while they wait. Shop spend rises by GBP 6.40 a visit when a driver charges. Van fleets plan to electrify 40% of their vehicles by 2028."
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
