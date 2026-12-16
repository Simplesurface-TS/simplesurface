---
name: example-numbered-findings
description: Three to five findings or reasons in order, each a claim with its evidence. Use for "why now", "what we found" or "three reasons" slides, where each item needs a sentence of proof, not a figure alone.
when: Three to five findings or reasons in order, each a claim with its evidence. Use for "why now", "what we found" or "three reasons" slides.
words: 150-210
ground: light
---

# Numbered findings

What makes it work: each row has the same three parts, read left to right: a mono kicker naming the finding, a bold claim
a reader could quote, then two lines of evidence with the figures. Code numbers the rows, so the order is the argument's
order. Rows, not cards: the evidence needs width, and three equal rows give a calm, dense page that still scans in
seconds.

## Label

```label
Why now
```

## Title

```title
Four clocks are running, and <em>the best sites go first</em>
```

## Body

```html
<ol class="ss-points ss-points-lg">
  <li>
    <div class="ss-row">
      <div class="ss-col" style="flex:2">
        <p class="ss-kicker">Policy clock</p>
        <h3>The mandate fixes the demand curve.</h3>
      </div>
      <p style="flex:3">The ZEV mandate sets the zero-emission share of new car sales at {A7:n1} in 2025, rising to {A7:n2} in 2030 and {A7:n3} in 2035. <span class="ss-follow">Every year of delay is a year of drivers who learn to stop somewhere else.</span></p>
    </div>
  </li>
  <li>
    <div class="ss-row">
      <div class="ss-col" style="flex:2">
        <p class="ss-kicker">Site clock</p>
        <h3>Rivals are buying the roadside now.</h3>
      </div>
      <p style="flex:3">Five operators have committed {A4:n1} to rapid charging to 2030, and the top three already run {A4:n7} of rapid bays. <span class="ss-follow">Supermarket and forecourt owners hold {A4:n8} of the best roadside sites; the rest are being leased.</span></p>
    </div>
  </li>
  <li>
    <div class="ss-row">
      <div class="ss-col" style="flex:2">
        <p class="ss-kicker">Habit clock</p>
        <h3>Drivers are choosing their stops now.</h3>
      </div>
      <p style="flex:3">Of drivers without a home charger, {A3:n1} say a rapid charger on their regular route decides where they stop. <span class="ss-follow">A habit formed at a rival's site this year is hard to win back with a cheaper charge next year.</span></p>
    </div>
  </li>
  <li>
    <div class="ss-row">
      <div class="ss-col" style="flex:2">
        <p class="ss-kicker">Grid clock</p>
        <h3>The queue gets longer every year.</h3>
      </div>
      <p style="flex:3">A new site waited {A5:n1} days for a connection in 2024, against {A5:n2} in 2021, and {A5:n3} days in the worst regions; connection costs rose {A5:n5} between 2022 and 2024. <span class="ss-follow">A site that applies next year joins the back of a longer line.</span></p>
    </div>
  </li>
</ol>
<div class="ss-strip">
  <p class="ss-kicker">What waiting costs</p>
  <p class="ss-lede"><b>Waiting buys no information we cannot get from a first phase.</b> <span class="ss-follow">It only costs sites and places in the queue.</span></p>
</div>
```

## Sample facts

<!-- facts: A3 A4 A5 A7 -->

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
   "id": "A7",
   "title": "ZEV mandate",
   "publisher": "ZEV mandate",
   "text": "The ZEV mandate sets the zero-emission share of new car sales at 28% in 2025, rising to 80% in 2030 and 100% in 2035. The Rapid Charging Fund offers grants of up to GBP 950 million for sites where grid upgrades are uneconomic."
  }
 ]
}
```

