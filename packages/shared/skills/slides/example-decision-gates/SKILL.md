---
name: example-decision-gates
description: The recommendation as the decision it asks for: what to approve now, what to hold, and the gate that releases each held step. Use when the reader is a board, committee or minister and the slide is the recommendation.
when: The recommendation as the decision it asks for: what to approve now, what to hold, and the gate that releases each held step. Use when the reader decides.
words: 150-210
ground: light
---

# Decision with gates

What makes it work: a table a board can vote from. Each row is one step, its verdict (approve or hold) and the gate that
releases a held step, with the figure that sets the gate. The verdict chips are the only colour in the table. A dark card
beside it states the ask in one sentence, so the slide ends on the vote, not on a list of findings handed back undone.

## Label

```label
The decision
```

## Title

```title
Approve the first phase now, and <em>release the rest on evidence</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <table class="ss-table">
      <thead>
        <tr><th>Step</th><th>Verdict</th><th>Gate that releases it</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><b>Phase one</b><br><span class="ss-muted">{A6:n4} sites with a ready supply</span></td>
          <td><span class="ss-chip ss-good">Approve</span></td>
          <td>None: funded today at {A6:n5}.</td>
        </tr>
        <tr>
          <td><b>Phase two</b><br><span class="ss-muted">the other major-road sites</span></td>
          <td><span class="ss-chip ss-watch">Hold</span></td>
          <td>Phase one sites above {A2:n5} utilisation for two quarters, and a firm grid date for each new site.</td>
        </tr>
        <tr>
          <td><b>Town-centre sites</b></td>
          <td><span class="ss-chip ss-watch">Hold</span></td>
          <td>Bay earnings closer to roadside levels: {A2:n13} a bay in 2024, against {A2:n12}.</td>
        </tr>
        <tr>
          <td><b>Grant bid</b><br><span class="ss-muted">Rapid Charging Fund</span></td>
          <td><span class="ss-chip ss-good">Approve</span></td>
          <td>Bid for sites where the upgrade is uneconomic; the fund offers up to {A7:n4}.</td>
        </tr>
        <tr>
          <td><b>Van fleet contracts</b></td>
          <td><span class="ss-chip ss-good">Pilot</span></td>
          <td>One regional fleet signed on phase one sites before any depot build.</td>
        </tr>
      </tbody>
    </table>
    <div class="ss-panel">
      <p class="ss-kicker">What would change our mind</p>
      <p class="ss-follow">Phase one sites below break-even after two quarters, or a rival price cut that the shop uplift cannot cover. Either sends phase two back to this board before any spend.</p>
    </div>
  </div>
  <div class="ss-col" style="flex:1">
    <div class="ss-card ss-dark">
      <p class="ss-kicker">The ask today</p>
      <p class="ss-lede"><b>Approve phase one: {A6:n4} sites for {A6:n5}.</b></p>
      <p class="ss-follow">Phase two returns to this board with a year of results, or does not return.</p>
    </div>
  </div>
</div>
```

## Sample facts

<!-- facts: A2 A6 A7 -->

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

