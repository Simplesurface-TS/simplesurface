/**
 * The slide maker (brief 13 Oct): one slide plan, two outputs (the preview in Moe's panel and the PowerPoint), made
 * from the facts the analyst can trace. See make.ts for the steps.
 */
export { makeSlides, SLIDE_STEPS, defaultSlideModel } from "./make.js";
export { editSlide } from "./edit.js";
export { readFacts, factsFromBriefing } from "./facts.js";
export { PPTX_MIME } from "./pptx.js";
export type * from "./types.js";
