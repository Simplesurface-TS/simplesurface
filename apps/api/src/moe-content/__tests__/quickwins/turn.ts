/** The turn area's quick-win outputs (see harness.ts): the gate, the briefing, history, the planner, the correction. */
import { composeBriefing } from "./briefing-probe.js";
import { composeBriefingEdges } from "./briefing-edges-probe.js";
import { composeTurn } from "./turn-probe.js";
import { composeArtefacts } from "./artefact-probe.js";
import type { AreaHarness } from "./harness.js";

const ORCH = "routes/moe/orchestrator.ts";
const GATHER = "routes/moe/briefing.ts";
const PLAN = "moe-next/plan.ts";

export const harness: AreaHarness = {
  area: "turn",
  compose: async () => ({
    ...composeBriefing(),
    ...composeBriefingEdges(),
    ...composeTurn(),
    ...(await composeArtefacts()),
  }),
  // Read where no fixture reaches: the history load and the check's wait are closures in the run route; the gather's
  // reads are database queries; the planner's numbers sit inside its model call (mocked in the quick-win tests).
  readAtSite: {
    // The strip's lines while the answer is checked and corrected, before it shows (voice-run.test.ts checks them).
    "copy:correction.STRIP": {
      file: "routes/moe/orchestrator.ts",
      reads: ["const strip = correctionStrip();", "label: strip.checking", "label: strip.again"],
    },
    // A passage selected in the editor is read when the question is built; quote-reply.test.ts checks its words.
    "prompt:quotes.FILE_PASSAGE": {
      file: "routes/moe/harness-turn.ts",
      reads: ["quotes.some((q) => q.place) ? filePassage() : null"],
    },
    // edit_file's words are read when its spec is built and when it answers; edit-file.test.ts checks them.
    "prompt:edit-file.SPEC": {
      file: "moe-next/edit-file.ts",
      reads: ["withSpecTexts(EDIT_FILE_SPEC, editTexts())"],
    },
    "prompt:edit-file.RESULTS": {
      file: "moe-next/edit-file.ts",
      reads: ["const w = resultWords();"],
    },
    // 3.5.11 rename_file's words are read when its spec is built and when it answers; rename-file.test.ts checks them.
    "prompt:rename-file.SPEC": {
      file: "moe-next/rename-file.ts",
      reads: ["withSpecTexts(RENAME_FILE_SPEC, specWords())"],
    },
    "prompt:rename-file.RESULTS": {
      file: "moe-next/rename-file.ts",
      reads: ["const w = resultWords();"],
    },
    // edit_simplesheet's words are read when its spec is built and when it answers; sheets/__tests__/tool.test.ts
    // checks them. Its Undo's note is read by the undo itself (sheets/undo.ts).
    "prompt:simplesheet.SPEC": {
      file: "sheets/tool.ts",
      reads: ["withSpecTexts(SIMPLESHEET_SPEC, specWords())"],
    },
    "prompt:simplesheet.RESULTS": { file: "sheets/tool.ts", reads: ["const w = resultWords();"] },
    "copy:simplesheet.LINE": { file: "sheets/tool.ts", reads: ["const l = lineWords();"] },
    // The web's words about a simplesheet: served to the web, and the restore's stale line.
    "copy:simplesheet.WEB": {
      file: "routes/documents/simplesheets.ts",
      reads: ["simplesheetWebLines()"],
    },
    "copy:simplesheet.UNDONE": { file: "sheets/undo.ts", reads: ["note: undoneNote(),"] },
    "prompt:edit-file.COPY_KEPT": {
      file: "moe-next/edit-file.ts",
      reads: ['defineText("prompt:edit-file.COPY_KEPT"', "copyKept()"],
    },
    "setting:history.earlier_sources_max": { file: ORCH, reads: ["sources: earlierSourcesMax()"] },
    "setting:history.earlier_passages_per_source": {
      file: ORCH,
      reads: ["passages: earlierPassagesPerSource()"],
    },
    "setting:history.earlier_passage_chars": {
      file: ORCH,
      reads: ["passageChars: earlierPassageChars()"],
    },
    "setting:history.earlier_body_chars": { file: ORCH, reads: ["bodyChars: earlierBodyChars()"] },
    "setting:history.earlier_rebuild_max": { file: ORCH, reads: ["rebuild: earlierRebuildMax()"] },
    "setting:correction.check_margin_ms": {
      file: ORCH,
      reads: ['voiceTimeoutMs("check") + checkMarginMs()', "checkTimeoutMs())"],
    },
    "setting:briefing.files_read": {
      file: GATHER,
      reads: ["files: filesRead()", ".limit(lim.files)"],
    },
    "setting:briefing.canvas_titles_read": {
      file: GATHER,
      reads: ["titles: canvasTitlesRead()", ".slice(-lim.titles)"],
    },
    "setting:briefing.file_jobs_shown": {
      file: GATHER,
      reads: ["jobs: fileJobsShown()", ".limit(lim.jobs)"],
    },
    "setting:briefing.open_offers_shown": {
      file: GATHER,
      reads: ["offers: openOffersShown()", ".limit(lim.offers)"],
    },
    "setting:plan.max_angles": { file: PLAN, reads: [".slice(0, maxAngles())"] },
    "setting:plan.max_tokens": { file: PLAN, reads: ["maxTokens: planMaxTokens()"] },
  },
};
