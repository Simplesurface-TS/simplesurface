/** One name for the button, the offer lines and the briefing's kind words (see harness.ts). */
import { composeOffer } from "./offer-probe.js";
import type { AreaHarness } from "./harness.js";

export const harness: AreaHarness = {
  area: "offer",
  compose: composeOffer,
  readAtSite: {},
};
