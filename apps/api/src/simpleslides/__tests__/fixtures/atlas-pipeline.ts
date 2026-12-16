/**
 * fix-walk-1207 B: the 7 Dec walk's Atlas pipeline page (atlas-batteries slide 10), rebuilt from its PPTX text: four
 * content-sized stage cards in a row, then two callouts in a strip. fit.ts laid the row's cards out equal; the browser
 * sizes them by their words, and the narrowest card's extra lines pushed the callouts under the foot rule.
 */
export function atlasPipelineHtml(card3: string): string {
  const card = (k: string, h: string, p: string, n: string, cls = "") =>
    `<div class="ss-card${cls}"><span class="ss-icon ss-icon-zap"></span><p class="ss-kicker">${k}</p><h3>${h}</h3><p>${p}</p><p>${n}</p></div>`;
  const cards = [
    card(
      "Announced",
      "Project disclosed",
      "An intention to develop capacity. Inclusion records prospective supply. The project must still pass approvals and construction.",
      "Included in Ember’s pipeline"
    ),
    card(
      "Permitted",
      "Approval secured",
      "The project has passed permitting. Capacity stays prospective until the battery is built and operating.",
      "Included in Ember’s pipeline"
    ),
    card(
      "Construction",
      "Installation underway",
      card3,
      "Included in Ember’s pipeline",
      " ss-dark"
    ),
    card(
      "Operational",
      "Battery in service",
      "Commissioned capacity forms the operational fleet. At this point a project becomes installed market capacity.",
      "Operational fleet"
    ),
  ].join("");
  const panels = `<div class="ss-panel"><p class="ss-kicker">What pipeline size means</p><p>Pipeline coverage spans several delivery stages. Ember includes announced, permitted and construction-stage projects, each at a different distance from operation.</p></div><div class="ss-panel"><p class="ss-kicker">Contracted visibility</p><p>EU grid-scale storage awards improved visibility in 2025. Contracted projects still have to reach operation before adding to the installed fleet.</p></div>`;
  return `<div class="ss-row">${cards}</div><div class="ss-strip"><div class="ss-row">${panels}</div></div>`;
}
export const ATLAS_PIPELINE_TITLE =
  "Project pipelines show potential supply; delivery determines operational capacity.";
/** The walk's card 3 (the narrowest card, which sets the row's height), and the shorter one of the first repro. */
export const WALK_CARD3 =
  "1.56 GW of battery power capacity was already under construction in Germany.";
