---
name: example-statement
description: One point said at display size, with up to three short supports under it. Use when the slide's whole job is a single claim the reader must carry away (the thesis, a decision's resolution, a section's turn) and no chart or table would say it better.
when: One point said at display size, with up to three short supports under it. Use when the slide's job is a single claim the reader must carry away, and no chart or table would say it better.
words: 90-130
ground: light
---

# Statement slide

What makes it work: the page holds one sentence, set large on the left, that says the point a reader should repeat;
nothing competes with it. Beside it, three short supports, numbered by code, each a heading and one line with its
figure, so the claim is proved on the page without turning into a list of findings. No chart, no table, no cards: the
words carry it, so they are few.

## Label

```label
The point
```

## Title

```title
Charging makes the forecourt <em>a place drivers stay</em>
```

## Body

```html
<div class="ss-row" style="align-items:center">
  <div class="ss-col" style="flex:3">
    <p class="ss-kicker">In one line</p>
    <p class="ss-lede"><b>The pump is shrinking and the shop is not: shop sales already earn {A6:n8} of our gross margin, and a driver who charges stays long enough to spend more.</b></p>
  </div>
  <ol class="ss-points ss-points-lg" style="flex:2;gap:32px">
    <li><h3>Drivers choose their stop by the charger</h3><p>{A3:n1} of drivers without a home charger pick where to stop by the rapid charger on their regular route, so a site with bays wins the visit.</p></li>
    <li><h3>A driver who charges spends more</h3><p>Shop spend rises by {A3:n4} a visit when a driver charges, and {A3:n3} of drivers buy food or drink while they wait for the car.</p></li>
    <li><h3>Fuel alone is a shrinking base</h3><p>Fuel volumes at our sites fell {A6:n6} in 2024, so every year the pump brings fewer drivers to the shop than the year before.</p></li>
  </ol>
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
