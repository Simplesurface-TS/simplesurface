---
name: example-dark-turn
description: The one dark page of a light deck, where the argument turns. Use once a deck, for the finding everything else leads to, proved by two or three large figures.
when: The one dark page of a light deck, where the argument turns. Use once a deck, for the finding everything else leads to.
words: 30-60
ground: dark
---

# Dark turn slide

What makes it work: the whole page is dark, so the reader knows this is the slide to remember. The title says the turn in
plain words. Three rows, each a large figure on the left and one sentence on the right that reads on its own (it names what the figure is, never starts mid-sentence), ruled apart; no cards, no chart,
no table. Few words, large type: the figures carry it.

## Label

```label
The turn
```

## Title

```title
The forecourt's future is <em>the shop, not the pump</em>
```

## Body

```html
<div class="ss-row" style="align-items:center">
  <div class="ss-hero-value" style="flex:1;font-size:88px">{A6:n6}</div>
  <p class="ss-lede" style="flex:3"><b>Fuel volumes at our sites fell in 2024.</b> <span class="ss-follow">The pump is shrinking.</span></p>
</div>
<hr class="ss-rule">
<div class="ss-row" style="align-items:center">
  <div class="ss-hero-value" style="flex:1;font-size:88px">{A6:n8}</div>
  <p class="ss-lede" style="flex:3"><b>Share of our gross margin that already comes from the shop.</b></p>
</div>
<hr class="ss-rule">
<div class="ss-row" style="align-items:center">
  <div class="ss-hero-value" style="flex:1;font-size:64px">{A3:n4}</div>
  <p class="ss-lede" style="flex:3"><b>Extra shop spend a visit when a driver charges.</b> <span class="ss-follow">Charging keeps them there.</span></p>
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
