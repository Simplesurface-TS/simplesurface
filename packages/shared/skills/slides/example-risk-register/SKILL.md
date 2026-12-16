---
name: example-risk-register
description: The risks to the recommendation, each with the trigger to watch, what follows, and a severity. Use near the end of a decision deck, after the proof and before the ask.
when: The risks to the recommendation, each with the trigger to watch, what follows, and a severity. Use near the end of a decision deck.
words: 170-220
ground: light
---

# Risk register

What makes it work: every risk names a trigger we can observe and a consequence we can price; "could materially affect"
never appears. One table, read left to right: the risk, then "if this happens, this follows", then a severity chip. The
figures sit in the trigger, where a reader checks them. A one-line standing rule closes the slide.

## Label

```label
Risks
```

## Title

```title
Five ways this goes wrong, <em>each with a trigger we can watch</em>
```

## Body

```html
<table class="ss-table">
  <thead>
    <tr><th>Risk</th><th>If this happens, this follows</th><th>What we watch</th><th>Severity</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><b>Utilisation stalls</b><br><span class="ss-muted">Demand</span></td>
      <td>If phase one sites stay below the {A2:n5} break-even for two quarters, <b>phase two does not proceed</b> and the sites run as a shop footfall play.</td>
      <td class="ss-mono ss-muted" style="font-size:13px">Utilisation per site, monthly</td>
      <td><span class="ss-chip ss-bad">High</span></td>
    </tr>
    <tr>
      <td><b>Price war</b><br><span class="ss-muted">Competition</span></td>
      <td>If operators with {A4:n1} committed cut prices below {A2:n6}, <b>energy margin thins</b> and the case rests on the shop uplift.</td>
      <td class="ss-mono ss-muted" style="font-size:13px">Rivals’ prices on our roads</td>
      <td><span class="ss-chip ss-watch">Medium</span></td>
    </tr>
    <tr>
      <td><b>Grid delay</b><br><span class="ss-muted">Delivery</span></td>
      <td>If phase two sites face waits like the worst regions' {A5:n3} days, <b>capital sits idle</b>; no phase two site is funded without a firm date.</td>
      <td class="ss-mono ss-muted" style="font-size:13px">Quoted dates per site</td>
      <td><span class="ss-chip ss-bad">High</span></td>
    </tr>
    <tr>
      <td><b>Policy shift</b><br><span class="ss-muted">Regulation</span></td>
      <td>If the mandate's {A7:n2} share for 2030 is softened, <b>demand arrives later</b>; phase one still clears break-even on today's traffic.</td>
      <td class="ss-mono ss-muted" style="font-size:13px">Mandate reviews</td>
      <td><span class="ss-chip ss-watch">Medium</span></td>
    </tr>
    <tr>
      <td><b>Fuel falls faster</b><br><span class="ss-muted">Core business</span></td>
      <td>If fuel volumes keep falling faster than the {A6:n6} of 2024, <b>forecourt traffic thins</b> before charging replaces it.</td>
      <td class="ss-mono ss-muted" style="font-size:13px">Fuel litres per site</td>
      <td><span class="ss-chip ss-watch">Medium</span></td>
    </tr>
  </tbody>
</table>
<div class="ss-strip">
  <p class="ss-note"><b>Standing rule:</b> each trigger is reported to the board quarterly from the first site's opening, with the figure beside its threshold.</p>
</div>
```

## Sample facts

<!-- facts: A2 A4 A5 A6 A7 -->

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
  },
  {
   "id": "A7",
   "title": "ZEV mandate",
   "publisher": "ZEV mandate",
   "text": "The ZEV mandate sets the zero-emission share of new car sales at 28% in 2025, rising to 80% in 2030 and 100% in 2035. The Rapid Charging Fund offers grants of up to GBP 950 million for sites where grid upgrades are uneconomic."
  }
 ]
}
```
