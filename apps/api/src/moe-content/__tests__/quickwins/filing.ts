/** The filing area's quick-win outputs (see harness.ts): the asks guards, put_in_report, the filing engine. */
import { composeAsks } from "./asks-probe.js";
import { composeEngine } from "./filing-engine-probe.js";
import { composePlanner } from "./filing-planner-probe.js";
import { composePut } from "./filing-put-probe.js";
import type { AreaHarness } from "./harness.js";

export const harness: AreaHarness = {
  area: "filing",
  compose: async () => ({
    ...composeAsks(),
    ...(await composePut()),
    ...(await composePlanner()),
    ...(await composeEngine()),
  }),
  // The lead's and the next questions' chat digest is read inside the routes' handlers (two reads).
  readAtSite: {
    // R10: read as a new simpledoc is named with no title and no heading (routes/moe/__tests__/put-in-report.test.ts).
    "copy:put-in-report.UNTITLED": {
      file: "moe-next/put-in-report.ts",
      reads: ["firstHeading(input.markdown) || UNTITLED()"],
    },
    // F1: read as a new simpledoc's title is checked (routes/moe/__tests__/put-in-report.test.ts runs it).
    "setting:put-in-report.near_title_pct": {
      file: "routes/moe/simpledoc-match.ts",
      reads: ["nearPct: number = nearTitlePct()"],
    },
    // edit_simpledoc (moe-next/edit-simpledoc.ts, asks.ts): each key is read where its words are used.
    "prompt:edit-simpledoc.SPEC": {
      file: "moe-next/edit-simpledoc.ts",
      reads: ["withSpecTexts(EDIT_SIMPLEDOC_SPEC, specWords())"],
    },
    "prompt:edit-simpledoc.LINE": {
      file: "moe-next/edit-simpledoc.ts",
      reads: ["const w = LINE();", "editLines = (): EditLines => LINE()"],
    },
    "setting:edit-simpledoc.look_chars": {
      file: "moe-next/edit-simpledoc.ts",
      reads: ["linesFor(input.json, indexes, lookChars())"],
    },
    "copy:edit.LINE": { file: "moe-next/edit-simpledoc.ts", reads: ["const c = CHAT_LINE();"] },
    "copy:edit.NOUNS": { file: "moe-next/edit-simpledoc.ts", reads: ["const n = NOUNS();"] },
    "copy:edit.HOVER": { file: "moe-next/edit-simpledoc.ts", reads: ["({ ...HOVER() })"] },
    "prompt:quotes.SIMPLEDOC_PASSAGE": {
      file: "routes/moe/harness-turn.ts",
      reads: ['place.kind === "simpledoc" ? simpledocPassage().from : words.from'],
    },
    // 3.5.12: read as a slide's passage is written for Moe (routes/moe/__tests__/slides-passage.test.ts runs it).
    "prompt:quotes.SLIDES_PASSAGE": {
      file: "routes/moe/harness-turn.ts",
      reads: ["fill(slidesPassage().from", "fill(slidesPassage().means"],
    },
    "setting:file.lead_chat_chars": {
      file: "routes/moe/file.ts",
      reads: ["maxChars: leadChatChars()"],
    },
    // A map past 40,000 characters needs a report of hundreds of sections: read where the map is built.
    "setting:update.map_chars": {
      file: "moe-next/update/prompts.ts",
      reads: ["budget: number = mapChars()", "filingMapChars() : mapChars()"],
    },
  },
};
