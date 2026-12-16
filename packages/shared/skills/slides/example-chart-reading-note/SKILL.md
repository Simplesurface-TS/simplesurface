---
name: example-chart-reading-note
description: A chart that makes the point, with a side panel telling the reader how to read it. Use when the facts hold a real series (four or more comparable points) and the point is a trend, a crossing or a gap.
when: A chart that makes the point, with a side panel telling the reader how to read it. Use when the facts hold a real series and the point is a trend, a crossing or a gap.
words: 90-140
ground: light
---

# Chart with a reading note

What makes it work: the chart takes three fifths of the width and has one coloured bar, the one the title talks about.
The side column first says how to read the chart (what each bar is, what it leaves out), then gives two findings with
their figures, so the chart is not left to speak for itself. The threshold the title names is stated in words beside
the chart, because the kit cannot draw a reference line yet.

## Label

```label
Utilisation
```

## Title

```title
Rapid-charger utilisation <em>doubled in three years</em> and passed break-even in 2024
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <div data-chart="c1" style="height:440px"></div>
  </div>
  <div class="ss-col" style="flex:2">
    <div class="ss-panel">
      <p class="ss-kicker">How to read it</p>
      <p class="ss-follow">Each bar is the average share of hours that public rapid chargers were in use, across the whole UK network. A site breaks even at about <b>{A2:n5}</b>, so only the last bar clears it.</p>
    </div>
    <div>
      <p class="ss-kicker">The trend</p>
      <p><b>Up {pp A2:n1 A2:n4} points since 2021,</b> <span class="ss-follow">with every year higher than the one before, while the network itself grew {A1:n6} in 2024 alone.</span></p>
    </div>
    <div>
      <p class="ss-kicker">The caveat</p>
      <p><b>An average, not a site.</b> <span class="ss-follow">Roadside bays run well above it and town-centre bays below it, so the crossing says the market pays, not that every site will.</span></p>
    </div>
  </div>
</div>
```

## Charts

```charts
[
  {
    "id": "c1",
    "w": 680,
    "h": 440,
    "type": "column",
    "title": "Average utilisation of rapid chargers",
    "series": [
      {
        "points": [
          { "label": "2021", "value": { "ref": "A2:n1" } },
          { "label": "2022", "value": { "ref": "A2:n2" } },
          { "label": "2023", "value": { "ref": "A2:n3" } },
          { "label": "2024", "value": { "ref": "A2:n4" } }
        ]
      }
    ],
    "focus": "2024"
  }
]
```

## Sample facts

<!-- facts: A1 A2 -->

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
  }
 ]
}
```
