---
name: example-scorecard-chips
description: A scorecard or comparison table where every row ends in a status. Use when the slide judges several signals, options or players against one standard and the reader needs the verdict per row at a glance.
when: A scorecard or comparison table where every row ends in a status. Use when the slide judges several signals, options or players against one standard and the reader needs the verdict per row at a glance.
words: 160-210
ground: light
---

# Scorecard with status chips

What makes it work: a real table, read left to right as signal, evidence, what it means for us, verdict. The evidence
column carries the figures, so the verdict is earned on the same line. The chip is the only colour in each row, and the
three colours mean one thing each (strong, watch, constraint). The title counts the verdicts, so a reader who reads only
the title has the slide. A one-line net read closes it.

## Label

```label
Market scorecard
```

## Title

```title
Four signals are strong, two need watching, and <em>the grid is the constraint</em>
```

## Body

```html
<table class="ss-table">
  <thead>
    <tr><th>Signal</th><th>What the evidence says</th><th>What it means for us</th><th>Verdict</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><b>Demand</b></td>
      <td>Public network at {A1:n5} points in 2024, up {A1:n6}; plug-in cars are {A1:n8} of new sales.</td>
      <td>Drivers who need public charging outgrow the network.</td>
      <td><span class="ss-chip ss-good">Strong</span></td>
    </tr>
    <tr>
      <td><b>Utilisation</b></td>
      <td>Rapid chargers ran at {A2:n4} in 2024, above the {A2:n5} a site needs to break even.</td>
      <td>The average site now pays; good roadside sites pay well.</td>
      <td><span class="ss-chip ss-good">Strong</span></td>
    </tr>
    <tr>
      <td><b>Price</b></td>
      <td>A rapid charge cost {A2:n6} in 2024, against {A2:n7} at home.</td>
      <td>We sell to drivers with no home charger.</td>
      <td><span class="ss-chip ss-watch">Watch</span></td>
    </tr>
    <tr>
      <td><b>Competition</b></td>
      <td>Five operators have committed {A4:n1}; the top three run {A4:n7} of rapid bays.</td>
      <td>The best roadside sites go within the plan period.</td>
      <td><span class="ss-chip ss-watch">Watch</span></td>
    </tr>
    <tr>
      <td><b>Our sites</b></td>
      <td>Of {A6:n1} forecourts, {A6:n2} sit on major roads and {A6:n3} already have the supply for four bays.</td>
      <td>We hold sites competitors are paying to find.</td>
      <td><span class="ss-chip ss-good">Strong</span></td>
    </tr>
    <tr class="ss-focus">
      <td><b>Grid</b></td>
      <td>A new site waited {A5:n1} days for a connection in 2024, against {A5:n2} in 2021.</td>
      <td>Time to connect, not demand, sets our pace.</td>
      <td><span class="ss-chip ss-bad">Constraint</span></td>
    </tr>
  </tbody>
</table>
<div class="ss-strip">
  <p class="ss-lede"><b>Demand and returns are there; connections are not.</b> <span class="ss-follow">A site that reuses its supply skips the queue, which is where we start.</span></p>
</div>
```

## Sample facts

<!-- facts: A1 A2 A4 A5 A6 -->

```facts
{
 "sources": [
  {
   "id": "A1",
   "title": "Charge Point Census 2025",
   "publisher": "Charge Point Census 2025",
   "text": "Public charge points in the UK numbered 25,000 in 2020, 29,600 in 2021, 37,100 in 2022, 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024. Rapid and ultra-rapid chargers were 19% of public charge points in 2024. Plug-in cars made up 25% of new car registrations in 2024. In 2030 the census expects 145,000 public charge points."
  },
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
  }
 ]
}
```
