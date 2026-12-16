---
name: example-chart-side-claims
description: A ranked chart on the left and three claims it supports on the right. Use when the exhibit is a ranking (players, segments, regions) and the reader needs the two or three things it tells us, each with its own proof.
when: A ranked chart on the left and three claims it supports on the right. Use when the exhibit is a ranking and the reader needs the things it tells us.
words: 100-150
ground: light
---

# Ranked chart with side claims

What makes it work: the ranked bars carry the evidence, with the leader in colour and the rest grey; code writes each
value. The right third is three short claims, each a bold sentence and one line of proof, ruled apart, so the chart is
read for a purpose. The middle claim is the one the title makes, so it gets the accent.

## Label

```label
Competition
```

## Title

```title
Five operators have committed billions, and <em>one leads by a distance</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <div data-chart="c1" style="height:350px"></div>
    <p class="ss-note">Commitments to UK rapid charging to 2030, as announced. {A4:n1} across the five, as the tracker states. Plans past 2030 are not included.</p>
  </div>
  <div class="ss-col" style="flex:2">
    <p class="ss-kicker">What the ranking tells us</p>
    <div>
      <h3>The market is consolidating.</h3>
      <p class="ss-follow">The top three operators already run {A4:n7} of rapid bays.</p>
    </div>
    <hr class="ss-rule">
    <div>
      <h3 class="ss-key">Northline sets the pace.</h3>
      <p class="ss-follow">Its {A4:n2} is a third of all five commitments, and it is buying roadside leases first.</p>
    </div>
    <hr class="ss-rule">
    <div>
      <h3>Land, not money, is scarce.</h3>
      <p class="ss-follow">Supermarket and forecourt owners hold {A4:n8} of the best roadside sites, which the operators must lease from someone.</p>
    </div>
  </div>
</div>
<div class="ss-strip">
  <p class="ss-lede"><b>We hold what they are paying for.</b> <span class="ss-follow">The race is for roadside land, and our forecourts are already on it.</span></p>
</div>
```

## Charts

```charts
[
  {
    "id": "c1",
    "w": 680,
    "h": 350,
    "type": "bar_ranked",
    "title": "Committed to UK rapid charging to 2030",
    "items": [
      { "label": "Northline", "value": { "ref": "A4:n2" } },
      { "label": "Voltway", "value": { "ref": "A4:n3" } },
      { "label": "Hubcharge", "value": { "ref": "A4:n4" } },
      { "label": "RouteEnergy", "value": { "ref": "A4:n5" } },
      { "label": "Parkcell", "value": { "ref": "A4:n6" } }
    ],
    "focus": "Northline"
  }
]
```

## Sample facts

<!-- facts: A4 -->

```facts
{
 "sources": [
  {
   "id": "A4",
   "title": "Operator Investment Tracker",
   "publisher": "Operator Investment Tracker",
   "text": "Five operators have committed GBP 2.9 billion to UK rapid charging to 2030: Northline GBP 1.0 billion, Voltway GBP 650 million, Hubcharge GBP 500 million, RouteEnergy GBP 450 million and Parkcell GBP 300 million. The top three run 52% of rapid bays. Supermarket and forecourt owners hold 31% of the best roadside sites."
  }
 ]
}
```
