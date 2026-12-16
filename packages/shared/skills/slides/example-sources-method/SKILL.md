---
name: example-sources-method
description: What the deck read, what each source supports, and what could not be confirmed. Use as the last or second-to-last page of any deck a reader may act on or check.
when: What the deck read, what each source supports, and what could not be confirmed. Use as the last or second-to-last page of any deck a reader may act on or check.
words: 160-220
ground: light
---

# Sources and what we could not confirm

What makes it work: each source is listed once with what it supports in this deck, so a reader can see which claim rests
on which source. Code numbers the list. Beside it, a "could not confirm" panel names the gaps plainly and a short method
note says how figures were checked. Saying what is missing is what makes the rest believable.

## Label

```label
Sources and method
```

## Title

```title
What we read, and <em>what we could not confirm</em>
```

## Body

```html
<div class="ss-row">
  <div class="ss-col" style="flex:3">
    <ol class="ss-points">
      <li><b>Charge Point Census 2025</b> <span class="ss-muted">· network size 2020 to 2024, the rapid share and the 2030 outlook</span></li>
      <li><b>Rapid Charging Economics Review</b> <span class="ss-muted">· utilisation, break-even, prices, site costs and bay earnings</span></li>
      <li><b>Fleet and Driver Survey 2025</b> <span class="ss-muted">· route choice, time on site, shop spend, van fleet plans</span></li>
      <li><b>Operator Investment Tracker</b> <span class="ss-muted">· operators' commitments and their share of rapid bays</span></li>
      <li><b>Grid Connections Study</b> <span class="ss-muted">· connection waits by year and region, and their cost</span></li>
      <li><b>Forecourt portfolio review</b> <span class="ss-muted">· our sites, their supply, the first phase's cost, fuel and shop trends</span></li>
      <li><b>ZEV mandate</b> <span class="ss-muted">· the zero-emission share of new car sales to 2035</span></li>
    </ol>
  </div>
  <div class="ss-col" style="flex:2">
    <div>
      <div class="ss-card ss-tint">
        <p class="ss-kicker">Could not confirm</p>
        <p>Utilisation for forecourt sites alone, as against all rapid sites; the survey's sample size by region; operators' plans past 2030; and any network operator's firm date for a new connection.</p>
        <p class="ss-follow">Slides that lean on these say so in their notes.</p>
      </div>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Method</p>
      <p class="ss-follow">Every figure on a slide is placed by code from the source named under it. Growth rates and shares are calculated from those figures, never typed.</p>
    </div>
    <div class="ss-panel">
      <p class="ss-kicker">Data cut-off</p>
      <p class="ss-follow">Year end 2024 for every series; the census outlook and the mandate run to 2030 and 2035.</p>
    </div>
  </div>
</div>
```

## Sample facts

<!-- facts: A1 -->

```facts
{
 "sources": [
  {
   "id": "A1",
   "title": "Charge Point Census 2025",
   "publisher": "Charge Point Census 2025",
   "text": "Public charge points in the UK numbered 25,000 in 2020, 29,600 in 2021, 37,100 in 2022, 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024. Rapid and ultra-rapid chargers were 19% of public charge points in 2024. Plug-in cars made up 25% of new car registrations in 2024. In 2030 the census expects 145,000 public charge points."
  }
 ]
}
```
