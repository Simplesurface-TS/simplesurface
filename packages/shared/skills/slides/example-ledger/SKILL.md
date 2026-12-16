---
name: example-ledger
description: A set of separate amounts, each with what it is, read as a list rather than a trend. Use for deals, commitments, a funnel of sites or a budget, where each line is its own fact and a chart would add nothing.
when: A set of separate amounts, each with what it is, read as a list rather than a trend. Use for deals, commitments, a funnel or a budget.
words: 130-180
ground: light
---

# Ledger

What makes it work: each line is an amount and what it is, the amount in the mono face and aligned, so the column reads
like an account. Lines narrow in order (all sites, then road sites, then ready sites, then the first phase), so the list
is also the argument. A dark card beside the ledger says what the last line costs and why it is the right size.

## Label

```label
Our sites
```

## Title

```title
Our estate already holds <em>a first phase that skips the grid queue</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <table class="ss-table">
      <thead>
        <tr><th class="ss-num">Sites</th><th>What they are</th><th>Why it matters</th></tr>
      </thead>
      <tbody>
        <tr><td class="ss-num ss-mono">{A6:n1}</td><td><b>Forecourts we run</b></td><td class="ss-muted">The whole estate, owned or on long leases.</td></tr>
        <tr><td class="ss-num ss-mono">{A6:n2}</td><td><b>On major roads</b></td><td class="ss-muted">Where a bay earned {A2:n12} in 2024.</td></tr>
        <tr><td class="ss-num ss-mono">{A6:n3}</td><td><b>With a large supply today</b></td><td class="ss-muted">Enough for four rapid bays without a new connection.</td></tr>
        <tr class="ss-focus"><td class="ss-num ss-mono">{A6:n4}</td><td><b>In the first phase</b></td><td>Ready sites with the best traffic.</td></tr>
      </tbody>
      <thead>
        <tr><th class="ss-num">Per site</th><th>What it buys</th><th>Why it matters</th></tr>
      </thead>
      <tbody>
        <tr><td class="ss-num ss-mono">{A2:n9}</td><td><b>Grid connection</b></td><td class="ss-muted">Mostly avoided on a site that reuses its supply.</td></tr>
        <tr><td class="ss-num ss-mono">{A2:n10}</td><td><b>Four rapid chargers</b></td><td class="ss-muted">Priced by tender across all first-phase sites.</td></tr>
        <tr><td class="ss-num ss-mono">{A2:n11}</td><td><b>Civil works</b></td><td class="ss-muted">Lowest where the forecourt already has the space.</td></tr>
        <tr class="ss-focus"><td class="ss-num ss-mono">{A2:n8}</td><td><b>A four-bay site</b></td><td>The planning figure behind the phase total.</td></tr>
      </tbody>
    </table>
  </div>
  <div class="ss-col" style="flex:2">
    <div class="ss-card ss-dark">
      <p class="ss-kicker">First phase</p>
      <div class="ss-tile-value">{A6:n5}</div>
      <p class="ss-follow">Reusing a supply means no first-phase site waits the {A5:n1}-day average for a new connection.</p>
      <p class="ss-follow">Sized to prove utilisation on our own sites first. Town-centre sites, at {A2:n13} a bay in 2024, are left out on purpose.</p>
      <p class="ss-kicker">Then</p>
      <p>If the first phase clears break-even, phase two covers the rest of the {A6:n2} major-road sites, each with its own grid date.</p>
    </div>
  </div>
</div>
```

## Sample facts

<!-- facts: A2 A5 A6 -->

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
