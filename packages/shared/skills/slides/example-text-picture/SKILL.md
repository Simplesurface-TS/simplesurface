---
name: example-text-picture
description: The point in words on the left, one picture beside it on the right. Use when the reader gains from seeing the thing the slide is about (a site, a product, a process, a scene) and the proof is two or three short claims with their figures.
when: The point in words on the left and one picture beside it. Use when the reader gains from seeing the thing (a site, a product, a process) and the proof is two or three short claims.
words: 70-130
ground: light
---

# Words beside a picture

What makes it work: the left three fifths carry the argument, a kicker, three short claims each with its figure, and
the takeaway; the right two fifths are one picture that shows the thing the claims are about, so the reader sees it
before reading about it. The picture illustrates; it never carries a figure, a chart or a label, and the slide makes its
point without it. Its caption says what it shows in plain words. Code puts the picture in the slot: write the slot
empty, with the id your slide was given.

## Label

```label
The site
```

## Title

```title
The Leeds forecourt can host <em>eight rapid bays without a new grid connection</em>
```

## Body

```html
<div class="ss-row" style="height:440px">
  <div class="ss-col" style="flex:3">
    <p class="ss-kicker">Why this site first</p>
    <div>
      <h3>It already has the supply.</h3>
      <p class="ss-follow">Its existing connection carries {A7:n1} of spare capacity, enough for the first phase.</p>
    </div>
    <hr class="ss-rule">
    <div>
      <h3 class="ss-key">It sits on the busiest route we serve.</h3>
      <p class="ss-follow">About {A7:n2} vehicles pass it each day, more than at any other site we run.</p>
    </div>
    <hr class="ss-rule">
    <div>
      <h3>The land is ours.</h3>
      <p class="ss-follow">No lease to agree, so the bays can open within the year of approval.</p>
    </div>
  </div>
  <div class="ss-col" style="flex:2">
    <figure class="ss-picture" data-picture="p_00000001" style="height:400px"></figure>
    <p class="ss-caption">A forecourt with rapid chargers under a canopy, as the first phase would look.</p>
  </div>
</div>
```

## Charts

```charts
[]
```

## Sample facts

<!-- facts: A7 -->

```facts
{
 "sources": [
  {
   "id": "A7",
   "title": "Forecourt portfolio review",
   "publisher": "Forecourt portfolio review",
   "text": "The Leeds forecourt's grid connection has 1.2 MW of spare capacity. About 18,000 vehicles pass the site each day, the most of any site in the portfolio. The site is freehold."
  }
 ]
}
```
