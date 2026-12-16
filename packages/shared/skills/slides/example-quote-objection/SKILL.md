---
name: example-quote-objection
description: The objections a reader will raise, each answered with evidence. Use before a recommendation when the audience has a known doubt, or for any slide built on quoted lines (a customer's words, a script, a policy line) and why they matter.
when: The objections a reader will raise, each answered with evidence. Use before a recommendation when the audience has a known doubt, or for quoted lines and why they matter.
words: 140-190
ground: light
---

# Objections and answers

What makes it work: the objection is set in the reader's own words, bold and in quotation marks, so the slide meets the
doubt head on. The answer sits beside it on the same line, starting with a bold verdict and then the figure that settles
it. Three rows, ruled apart, no cards: the slide reads as a conversation, not a list of benefits.

## Label

```label
Objections
```

## Title

```title
Four objections we expect, and <em>what the evidence says</em>
```

## Body

```html
<div class="ss-row">
  <h3 style="flex:2">“Most drivers charge at home.”</h3>
  <p style="flex:3"><b>True, and beside the point.</b> <span class="ss-follow">Our customers are the drivers who cannot: {A3:n1} of them say a rapid charger on their route decides where they stop. They pay {A2:n6} for a rapid charge against {A2:n7} at home because they have no choice.</span></p>
</div>
<hr class="ss-rule">
<div class="ss-row">
  <h3 style="flex:2">“The big operators will out-spend us.”</h3>
  <p style="flex:3"><b>They will out-spend us, not out-site us.</b> <span class="ss-follow">Five operators have committed {A4:n1}, much of it to lease the roadside land we already hold. Forecourt and supermarket owners hold {A4:n8} of the best sites.</span></p>
</div>
<hr class="ss-rule">
<div class="ss-row">
  <h3 style="flex:2">“Chargers sit idle most of the day.”</h3>
  <p style="flex:3"><b>They did; they no longer do.</b> <span class="ss-follow">Utilisation rose from {A2:n1} in 2021 to {A2:n4} in 2024, past the {A2:n5} at which a site breaks even, and the network is still short of demand.</span></p>
</div>
<hr class="ss-rule">
<div class="ss-row">
  <h3 style="flex:2">“The grid makes this a project for later.”</h3>
  <p style="flex:3"><b>Not on the sites we would start with.</b> <span class="ss-follow">A new connection took {A5:n1} days on average in 2024, but a site that reuses its supply connects in about {A5:n4}, and {A6:n3} of our forecourts have one.</span></p>
</div>
<div class="ss-strip">
  <p class="ss-note">Each answer is proved on its own slide: demand on page five, competition on page seven, utilisation on page six.</p>
</div>
```

## Sample facts

<!-- facts: A2 A3 A4 A5 A6 -->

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
   "id": "A4",
   "title": "Operator Investment Tracker",
   "publisher": "Operator Investment Tracker",
   "text": "Five operators have committed GBP 2.9 billion to UK rapid charging to 2030: Northline GBP 1.0 billion, Voltway GBP 650 million, Hubcharge GBP 500 million, RouteEnergy GBP 450 million and Parkcell GBP 300 million. The top three run 52% of rapid bays. Supermarket and forecourt owners hold 31% of the best roadside sites."
  },
  {
   "id": "A5",
   "title": "Grid Connections Study",
   "publisher": "Grid Connections Study",
   "text": "The average wait for a grid connection at a new rapid site was 430 days in 2024, against 250 in 2021. In the worst regions the wait was 940 days. Sites that reuse an existing supply connect in about 120 days. Connection costs rose 22% between 2022 and 2024."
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
