---
name: example-closer
description: The last content page: the bottom line restated with its proof, and what happens next. Use to close any deck, so the reader leaves with the answer and the next steps, not a summary of findings.
when: The last content page: the bottom line restated with its proof, and what happens next. Use to close any deck.
words: 120-170
ground: light
---

# Closer: bottom line and next steps

What makes it work: the left side restates the deck's answer in one large sentence, then the three figures that carry
it, one per line. The right side is a dark card of next steps, numbered by code, each with an owner and a date in the
mono face. The reader leaves with what we believe and what happens on Monday, not a recap of every slide.

## Label

```label
Bottom line
```

## Title

```title
Build where the supply is ready, and <em>let evidence release the rest</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <p class="ss-lede"><b>Charging turns our forecourts from places drivers fill up into places they stop, and the first phase can start without waiting for the grid.</b></p>
    <hr class="ss-rule">
    <p class="ss-lede"><b>{A2:n4} utilisation in 2024</b> <span class="ss-follow">clears the {A2:n5} break-even for an average rapid site.</span></p>
    <hr class="ss-rule">
    <p class="ss-lede"><b>{A6:n3} of our forecourts</b> <span class="ss-follow">already have the supply for four rapid bays, so the first phase skips the queue.</span></p>
    <hr class="ss-rule">
    <p class="ss-lede"><b>{A3:n4} more a visit</b> <span class="ss-follow">in the shop when a driver charges: the margin rivals cannot match.</span></p>
  </div>
  <div class="ss-col" style="flex:2">
    <div class="ss-card ss-dark">
      <p class="ss-kicker">Next ninety days</p>
      <ol class="ss-points">
        <li><b>Sign charger and civil contracts</b> for the first {A6:n4} sites.<br><span class="ss-mono ss-muted">Property · end of quarter</span></li>
        <li><b>Apply for connections</b> on the major-road sites in phase two.<br><span class="ss-mono ss-muted">Engineering · this month</span></li>
        <li><b>Agree the board's gate report:</b> utilisation, shop uplift and grid dates per site.<br><span class="ss-mono ss-muted">Finance · next board</span></li>
      </ol>
      <hr class="ss-rule">
      <p class="ss-kicker">Decision today</p>
      <p class="ss-lede"><b>Approve phase one: {A6:n4} sites for {A6:n5}.</b></p>
    </div>
  </div>
</div>
```

## Sample facts

<!-- facts: A2 A3 A6 -->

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
