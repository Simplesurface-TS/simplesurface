---
name: example-section-divider
description: A quiet page that opens a section of a long deck. It names the section and the one finding it proves, then lists what the next slides cover. Use only for a section opener.
when: A quiet page that opens a section of a long deck: the section's name, the one finding it proves, and what the next slides cover. Use only for a section opener.
words: 20-40
ground: light
---

# Section divider slide

What makes it work: the label names the section and the title states its one finding, so the opener tells the reader
what the next slides prove before they prove it. The body is quiet: the finding again as one large sentence with at most
one figure, a rule, then the section's slides as short numbered headings, so the reader sees the path ahead. No chart, no
table, no cards: the slides after it carry the proof.

## Label

```label
The shop
```

## Title

```title
The shop, <em>not the pump</em>, earns the margin
```

## Body

```html
<div class="ss-row" style="align-items:center">
  <div class="ss-hero-value" style="flex:1">{A6:n8}</div>
  <p class="ss-lede" style="flex:2"><b>Shop sales' share of our gross margin in 2024.</b> <span class="ss-follow">The pump's share shrinks each year.</span></p>
</div>
<hr class="ss-rule">
<div class="ss-row" style="align-items:center">
  <p class="ss-kicker" style="flex:1">Margin</p>
  <h3 style="flex:2">Where the margin comes from</h3>
</div>
<hr class="ss-rule">
<div class="ss-row" style="align-items:center">
  <p class="ss-kicker" style="flex:1">Spend</p>
  <h3 style="flex:2">What a charging driver spends</h3>
</div>
<hr class="ss-rule">
<div class="ss-row" style="align-items:center">
  <p class="ss-kicker" style="flex:1">Sites</p>
  <h3 style="flex:2">Which sites can host the bays</h3>
</div>
```

## Sample facts

<!-- facts: A6 -->

```facts
{
 "sources": [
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
