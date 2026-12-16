/** The voice area's quick-win outputs (see harness.ts): the ack, round, so-far, answer and check, and the chips' length. */
import type { AreaHarness } from "./harness.js";
import { composeVoice } from "./voice-probe.js";

export const harness: AreaHarness = {
  area: "voice",
  compose: composeVoice,
  readAtSite: {
    // The chips Moe writes with its answer: splitChips reads the length per answer (chips.test drives it).
    "setting:voice.replies_line_chars": {
      file: "moe-next/chips.ts",
      reads: ["chars: chipChars()"],
    },
  },
};
