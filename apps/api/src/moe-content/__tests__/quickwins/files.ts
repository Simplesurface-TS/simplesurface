/** The files area's quick-win outputs: the slide maker's counts, prompts' framing lines, checks and words (see harness.ts). */
import { composeFiles } from "./files-probe.js";
import type { AreaHarness } from "./harness.js";

const MAKE = "slide-maker/make.ts";
const CHECKS = "slide-maker/checks.ts";

export const harness: AreaHarness = {
  area: "files",
  compose: composeFiles,
  // The maker's limits act inside its model calls (a whole slide set run on a model); the checks' tolerance and total
  // rule act on a laid-out set's sums and repeated figures; the mend's passes on a slide over its words many times over.
  readAtSite: {
    // simpleslides (slice 1): the HTML deck path runs only behind its Bench switch, and no fixture composes it.
    "setting:slides.simpleslides": {
      file: "simpleslides/switch.ts",
      reads: ["simpleslidesSetting() === 1"],
    },
    // Slides with pictures (23 Nov): read where the maker and the plan ask how many, and where Moe's picture is asked for.
    "setting:slides.pictures.enabled": {
      file: "simpleslides/pictures.ts",
      reads: ["if (slidePicturesOn() !== 1) return 0;"],
    },
    "setting:slides.pictures.max_per_deck": {
      file: "simpleslides/pictures.ts",
      reads: ["const n = Math.floor(slidePicturesMax());"],
    },
    "prompt:slides.PICTURE": {
      file: "simpleslides/picture-draw.ts",
      reads: ["const prompt = fill(picturePrompt(), { what: a.what.trim().slice(0, 600) });"],
    },
    "setting:slides.simpleslides_tokens": {
      file: "simpleslides/make.ts",
      reads: ["const tokens = htmlTokens();"],
    },
    "prompt:slides.WRITE": {
      file: "simpleslides/make.ts",
      reads: ["fill(writePrompt(), {"],
    },
    // simpleslides step B: the plan, the batches, the roles' effort, the deck's time and its cap.
    "prompt:slides.PLAN": {
      file: "simpleslides/plan.ts",
      reads: ["fill(planPrompt(), { deck_storyline:"],
    },
    // 3.5.16: a long deck's openers and summary, read where code adds their rows and where each line is filled.
    "prompt:slides.LONG_DECK": {
      file: "simpleslides/long-deck.ts",
      reads: ["title: longDeckLines().summary_title,", "const l = longDeckLines();"],
    },
    "prompt:slides.PLAN_LINES": {
      file: "simpleslides/plan.ts",
      reads: ["const l = planLines();", "planLines().fix"],
    },
    "setting:slides.plan_tokens": {
      file: "simpleslides/plan.ts",
      reads: ["tally.ask(msgs, planTokens(), opts)"],
    },
    "setting:slides.plan_digest_chars": {
      file: "simpleslides/plan.ts",
      reads: ["factsDigest(facts, planDigestChars())"],
    },
    "setting:slides.effort_plan": {
      file: "simpleslides/plan.ts",
      reads: ["effort: planEffort()"],
    },
    "setting:slides.effort_write": {
      file: "simpleslides/make.ts",
      reads: ["write: { model: models.write, effort: writeEffort() }"],
    },
    // 3.5.1: read inside the look's and the editor's model calls (simpleslides-look-effort.test.ts checks them).
    "setting:slides.effort_look": {
      file: "simpleslides/switch.ts",
      reads: ["const e = effortOrNone(effortLook());"],
    },
    "setting:slides.effort_edit": {
      file: "simpleslides/switch.ts",
      reads: ["const e = effortOrNone(effortEdit());"],
    },
    // Deck latency PR 2 (27 Nov): the deck saved as written, before its finishing step.
    "setting:slides.early_open": {
      file: "simpleslides/make.ts",
      reads: ["if (deps.onWritten && earlyOpenOn()) {"],
    },
    "setting:slides.batch_size": {
      file: "simpleslides/make.ts",
      reads: ["batchesOf(rows.length, batchSize())"],
    },
    "setting:slides.simpleslides_time_base_ms": {
      file: "simpleslides/switch.ts",
      reads: ["timeBase() + timePerPage() * Math.max(1, pages)"],
    },
    "setting:slides.simpleslides_time_per_page_ms": {
      file: "simpleslides/switch.ts",
      reads: ["timeBase() + timePerPage() * Math.max(1, pages)"],
    },
    "setting:slides.simpleslides_cap_cents.casual": {
      file: "simpleslides/switch.ts",
      reads: ["capCents[tier]() / 100"],
    },
    "setting:slides.simpleslides_cap_cents.serious": {
      file: "simpleslides/switch.ts",
      reads: ["capCents[tier]() / 100"],
    },
    // simpleslides (17 Nov): the editor and how long a deck takes.
    "prompt:slides.EDIT": {
      file: "simpleslides/edit.ts",
      reads: ["[editPrompt(), ...(style ? [style] : []), RETURN_SHAPE]"],
    },
    // 28 Nov (live walk S6): the editor's line for slides whose title the analyst wrote, read when one is asked.
    "prompt:slides.EDIT_OWN_TITLE": {
      file: "simpleslides/edit.ts",
      reads: ["`${editOwnTitle()}\\n\\n${json}`"],
    },
    // 28 Nov (PRD 3.5.19): words a page holds, read when a brief is asked in pages.
    "setting:docx.page_words": {
      file: "document-agents/brief-pages.ts",
      reads: ["pages * pageWords()"],
    },
    // 28 Nov (PRD 3.5.2): the storyline block in Moe's brief (the agent golden composes it whole).
    "prompt:agent.STORYLINE": {
      file: "moe-next/agent.ts",
      reads: ["${moeStoryline()}"],
    },
    // 28 Nov (PRD 3.5.18): what Moe hears when its headings are not the analyst's own list.
    "prompt:put-in-report.OWN_CONTENTS": {
      file: "routes/moe/put-in-report.ts",
      reads: ["fill(OWN_CONTENTS(), { changes: driftWords(drift) })"],
    },
    "setting:slides.edit.casual": {
      file: "simpleslides/edit.ts",
      reads: ["editOn[tier]() === 1"],
    },
    "setting:slides.edit.serious": {
      file: "simpleslides/edit.ts",
      reads: ["editOn[tier]() === 1"],
    },
    "setting:slides.edit_tokens": {
      file: "simpleslides/edit.ts",
      reads: ["editMessages(batch), editTokens()"],
    },
    "setting:slides.edit_batch": {
      file: "simpleslides/edit.ts",
      reads: ["Math.round(editBatch())"],
    },
    "setting:slides.expect_per_slide_ms": {
      file: "simpleslides/switch.ts",
      reads: ["expectPerSlide() * Math.max(1, slides)"],
    },
    "setting:slides.change_base_ms": {
      file: "lib/file-jobs.ts",
      reads: ["changeBaseMs: changeBaseMs()"],
    },
    "setting:slides.change_per_slide_ms": {
      file: "lib/file-jobs.ts",
      reads: ["changePerSlideMs: changePerSlideMs()"],
    },
    // simpleslides step D: the look, its lines, its fix rounds, its allowance and its time.
    "prompt:slides.LOOK_REVIEW": {
      file: "simpleslides/look.ts",
      reads: ["fill(lookReview(), { deck_look:"],
    },
    "prompt:slides.LOOK_LINES": {
      file: "simpleslides/look.ts",
      reads: ["const l = lookLines();", "lookLines().hard_fix"],
    },
    "setting:slides.fix_rounds.casual": {
      file: "simpleslides/look.ts",
      reads: ["Math.round(fixRoundsOf[tier]())"],
    },
    "setting:slides.fix_rounds.serious": {
      file: "simpleslides/look.ts",
      reads: ["Math.round(fixRoundsOf[tier]())"],
    },
    "setting:slides.look_tokens": {
      file: "simpleslides/look.ts",
      reads: ["lookMessages(d, part), lookTokens()"],
    },
    "setting:slides.look_time_ms": {
      file: "simpleslides/make.ts",
      reads: ["Math.min(writeEnd, now) + lookTimeMs()"],
    },
    "prompt:slides.WRITE_LINES": {
      file: "simpleslides/make.ts",
      reads: ["const l = pageLines();", "pageLines().fix"],
    },
    "prompt:slides.WRITE_CHECKS": {
      file: "simpleslides/assemble.ts",
      reads: ["const w = checkLines();"],
    },
    "copy:slides.BUILD_LINES": {
      file: "simpleslides/make.ts",
      reads: ["const words = buildLines();"],
    },
    // G2: the outline card's deck type line (an open deck card on the HTML path; no fixture composes one).
    "copy:slides.DECK_TYPE_LINES": {
      file: "lib/file-jobs.ts",
      reads: ["const w = deckTypeLines();"],
    },
    // G2: the claim check's value units are the shared unit table's, plus any the Bench adds here.
    "rule:slides.VALUE_UNITS": {
      file: "slide-maker/claims.ts",
      reads: ["[...unitSpellings(VALUE_KINDS), ...valueUnits()]"],
    },
    // simpleslides G1 (18 Nov): the hints' triggers and thresholds, the foot's limit and the line chart's axis.
    "rule:slides.QUALIFIERS": {
      file: "simpleslides/hints.ts",
      reads: ["qualifierPatterns(qualifiers())"],
    },
    "rule:slides.JOINING": { file: "simpleslides/hints.ts", reads: ["joiningPattern(joining())"] },
    "rule:slides.VAGUE_LABELS": {
      file: "simpleslides/hints.ts",
      reads: ["wholePattern(vagueLabels())"],
    },
    "rule:slides.NOT_COUNTED": {
      file: "simpleslides/hints.ts",
      reads: ["wholePattern(notCounted())"],
    },
    "rule:slides.TITLE_COUNTS": {
      file: "simpleslides/hints.ts",
      reads: ["titleCountWords().test(title)"],
    },
    "rule:slides.META": { file: "simpleslides/hints.ts", reads: ["metaWords()"] },
    "rule:slides.PROCESS_NOTES": {
      file: "simpleslides/hints.ts",
      reads: ["processNoteWords()"],
    },
    // fix-chart-density-2: the units of time a chart's figures are counted in, and a thin chart's threshold.
    "rule:slides.DURATION_UNITS": {
      file: "simpleslides/hints.ts",
      reads: ["durationSet(durationUnits())"],
    },
    "setting:slides.thin_chart_points": {
      file: "simpleslides/assemble.ts",
      reads: ["thin.points < minChartPoints()"],
    },
    "setting:slides.title_words": {
      file: "simpleslides/assemble.ts",
      reads: ["const maxWords = titleWordsMax();"],
    },
    "setting:slides.empty_band_pct": {
      file: "simpleslides/assemble.ts",
      reads: ["fit.band > maxBand() * fit.box"],
    },
    "setting:slides.card_ink_pct": {
      file: "simpleslides/assemble.ts",
      reads: ["fit.hollow < minCardInk()"],
    },
    "prompt:slides.LOOK_HINTS": {
      file: "simpleslides/look.ts",
      reads: ["fill(lookHints().hints, {"],
    },
    "setting:slides.source_limit": {
      file: "simpleslides/assemble.ts",
      reads: ["Math.min(all.length, sourceLimit())"],
    },
    "setting:slides.line_zero": { file: "simpleslides/assemble.ts", reads: ["lineZero()"] },
    // simpleslides editing (phase 0): a change to a stored deck (routes, no fixture composes it).
    "copy:slides.CHANGE_LINES": {
      file: "routes/documents/simpleslides.ts",
      reads: ["fill(changeLines()[line], vars)", "fill(changeLines().restored, {"],
    },
    // A simpleslides deck changed by asking runs on a stored deck and its kit, which no fixture composes.
    "prompt:slides.CHANGE": {
      file: "simpleslides/change.ts",
      reads: ["fill(changePrompt(), { change: x.ask! })"],
    },
    "copy:slides.SIMPLE_CHANGE": {
      file: "simpleslides/change.ts",
      reads: ["const t = simpleChangeLines();"],
    },
    // chat-copy-1: what a slide change can do, read under the writer's change turn (and make_file's edit, a spec).
    "prompt:slides.CHANGE_REACH": {
      file: "simpleslides/change.ts",
      reads: ["const r = changeReach();"],
    },
    // chat-copy-1: a writer's reason on its way to the change card, which no fixture composes.
    "rule:slides.CODE_WORDS": {
      file: "simpleslides/change-reach.ts",
      reads: ["const words = codeWords()"],
    },
    // Decks S4: a change to a deck runs on a stored file (a plan and its pptx), which no fixture composes.
    "prompt:slides.EDIT_FROM_FILE": {
      file: "slide-maker/edit.ts",
      reads: ["fill(fromFile(), { text: t.current.join"],
    },
    "prompt:slides.EDIT_NEW_SLIDE": {
      file: "slide-maker/edit.ts",
      reads: ["fill(newSlide(), { ask: t.change })"],
    },
    // Walk 5 Nov: a changed slide's typed sentences, an asked figure left out, and its fix round's last line.
    "prompt:slides.EDIT_LINES": {
      file: "slide-maker/edit.ts",
      reads: ["const lines = editLines();", "editLines().repair"],
    },
    "copy:slides.EDIT_FIGURE_NOT_SHOWN": {
      file: "slide-maker/edit.ts",
      reads: ["fill(figureNotShown(), {"],
    },
    // Walk 5 Nov, Check B: a change declined naming the ask, and a figure the slide already showed named once.
    "copy:slides.EDIT_NOT_HELD": {
      file: "slide-maker/edit.ts",
      reads: ["fill(changeNotHeld(), {"],
    },
    "copy:slides.KEPT_FIGURE": {
      file: "slide-maker/edit.ts",
      reads: ["const w = keptFigure();"],
    },
    // An added slide salvaged as a new deck's is: declined only when nothing stands, else its line when drawn as text.
    "copy:slides.EDIT_ADD_LINES": {
      file: "slide-maker/edit.ts",
      reads: ["fill(addLines().nothing, {", "fill(addLines().as_text, {"],
    },
    // Walk 5 Nov, Check A: the change card names each slide as the newest saved file shows it.
    "copy:slides.CARD_SLIDE": {
      file: "document-agents/deck-edit.ts",
      reads: ["const w = cardSlide();"],
    },
    // Phase 1 S6: a researched row's quiet note, read where the card's rows are read (no fixture composes a card).
    "copy:slides.OUTLINE_NOTE": {
      file: "document-agents/row-material.ts",
      reads: ["out.push(outlineNote().figures);"],
    },
    // 23 Nov: research's wording beside a signed-off title or one sentence, read where the card's rows are read.
    "copy:slides.SIGNED_OFF": {
      file: "document-agents/row-material.ts",
      reads: ["fill(signedOffWords().row, { title: retitled })"],
    },
    "prompt:slides.EDIT_WORDS": {
      file: "slide-maker/prompts.ts",
      reads: ["const w = EDIT_WORDS();"],
    },
    "setting:slides.add_digest_chars": { file: "slide-maker/edit.ts", reads: ["addDigestChars()"] },
    "copy:slides.EDITED_LINE": {
      file: "document-agents/deck-edit.ts",
      reads: ["const w = editedLine();"],
    },
    "setting:slides.max_rounds": { file: MAKE, reads: ["const roundsMax = maxRounds();"] },
    "setting:slides.parallel": { file: MAKE, reads: ["slidesParallel()"] },
    "setting:slides.digest_chars": { file: MAKE, reads: ["const digestMax = digestChars();"] },
    "setting:slides.section_tokens": { file: MAKE, reads: ["section: sectionTokens()"] },
    "setting:slides.fill_tokens": { file: MAKE, reads: ["const fillMax = fillTokens();"] },
    "setting:slides.render_batch": { file: MAKE, reads: ["const batch = renderBatch();"] },
    "setting:slides.reasoning_room": { file: MAKE, reads: ["maxTokens * reasoningRoom()"] },
    "setting:slides.time_cap_ms": { file: MAKE, reads: ["timeCap() + timePerSlide() * pages"] },
    "setting:slides.time_per_slide_ms": {
      file: MAKE,
      reads: ["timeCap() + timePerSlide() * pages"],
    },
    "setting:slides.hard_stop_ms": { file: MAKE, reads: ["timeCapMs(pages) + hardStop()"] },
    "setting:slides.max_slides_per_call": {
      file: MAKE,
      reads: ["const perCall = maxSlidesPerCall();"],
    },
    "setting:slides.figure_tolerance_bp": {
      file: CHECKS,
      reads: ["const tolerance = figureTolerance() / 10_000;"],
    },
    "rule:slides.TOTAL": { file: CHECKS, reads: ["const total = totalRule();"] },
    // cover.txt pins the cover with it, but the layout prints the kicker in capitals, so a draft's marker can't be found.
    "copy:slides.COVER_KICKER": { file: MAKE, reads: ["const kicker = coverKicker();"] },
    // C3b: a change card's new slide with nothing behind it, read where the change's rows are read (deckMaterial).
    "copy:slides.CHANGE_FLAG": {
      file: "document-agents/deck-material.ts",
      reads: ['card === "change" ? changeFlag() : outlineFlag()'],
    },
    // Read only when a deck lost what it is made from between Start and the build: not in the composed probe.
    "copy:slides.DECK_LINES": { file: "document-agents/pptx.ts", reads: ["deckLines()"] },
    "setting:slides.mend_passes": {
      file: "slide-maker/mend.ts",
      reads: ["const passes = mendPasses();"],
    },
  },
};
