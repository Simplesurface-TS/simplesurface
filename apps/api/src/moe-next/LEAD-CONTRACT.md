# Release #73 — Moe as research lead + the Document Engine

This is the ONE contract for the release.
Shared shapes: `packages/shared/src/validation/moe-lead.ts` (+ `nudge` on `filingSchema` in `smart-update.ts`).
Design docs (kept outside this repository):
`MOE-RESEARCH-LEAD.md`, `DOC-ENGINE.md`, `SLIDES-PLAN.md`. Approved mock-ups (same folder): `moe-lead-flow.html`
(the session) and `slides-flow.html` (the offer and slides).
Where this contract and a design doc differ, this contract wins. Where the mock-up shows copy, use it word for word.

## 1. The names (use them in code, comments and reports)

| Name         | What it is                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lead         | Moe, the research lead.                                                                                                                                                                                                                                                                                                                                                                                   |
| Briefing     | What the workspace tells Moe each turn, built by the server: FILES, REPORT, PLAN, ATTENTION, CANVAS, THREAD (MOE-RESEARCH-LEAD.md §2). ~700 tokens, cap 1,200. Appended to the one system message after the role and rules (some open models refuse a second system message).                                                                                                                             |
| Role         | The short role text that replaces Moe's rulebook (MOE-RESEARCH-LEAD.md §2, word for word, 123 words). EVIDENCE/CITATIONS and ANSWER FORMAT rules stay.                                                                                                                                                                                                                                                    |
| Ack          | The rapid first response: one sentence within ~1 s saying what Moe is about to do. SSE `run:ack`. Fastest open model available on our hosts; not saved as an answer.                                                                                                                                                                                                                                      |
| Lead line    | The one quiet place under an answer: filed line (Added to … · Show · Undo), at most one nudge, 0–2 next questions.                                                                                                                                                                                                                                                                                        |
| Nudge        | One of `nudgeKindSchema`. Produced as a structured field of the existing filing call; code applies the budget.                                                                                                                                                                                                                                                                                            |
| Nudge budget | At most one nudge per answer. Kinds other than next questions: once per four answers. A declined nudge of the same kind+subject never returns in the thread. Silent while a question is pending, on a detour kept in the chat, when nothing was found, after a short follow-up (< 8 words; the make-file offer is the exception), and while exploring (except one `report_reoffer` after 4 more answers). |
| Offer        | `FileOffer`: one suggested format, price and balance, at most two questions with answers picked, "Word or Excel instead".                                                                                                                                                                                                                                                                                 |
| Sub-agent    | One per file, per format: reads a snapshot of the report, loads its skills, plans; code builds the bytes and checks every figure against the snapshot. Contract `DocumentAgent` (DOC-ENGINE.md §3). Not a swarm.                                                                                                                                                                                          |
| Skills       | `packages/shared/skills/<format>/<skill>/SKILL.md`, loaded by code (a4's `findSkillsRoot` loader), `AGENT.md` per format.                                                                                                                                                                                                                                                                                 |
| Job runner   | `file_jobs` table + `lib/file-jobs.ts`: heartbeat 15 s, stale → failed with nothing charged, Stop, 1.5× quote hard stop, ONE charge line only when done.                                                                                                                                                                                                                                                  |
| Card         | The finished file back in the chat, from the job (live and after reload).                                                                                                                                                                                                                                                                                                                                 |

## 2. Screen per moment (what is on screen; everything else is gone)

| Moment                          | On screen                                                                                                                                                                                                                                                                                                                      | Gone                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Idle, new thread                | One code-written opening line in Moe's voice naming the workspace files ("Three files here: A, B, C. Ask about them, or anything."). No starter chips.                                                                                                                                                                         | The old welcome line and its starter chips.    |
| Question sent                   | The Ack in the activity-line slot, then the existing activity line (searches, reads), then the answer.                                                                                                                                                                                                                         | —                                              |
| Moe asks (aim, clash, off-plan) | Answer; the question as plain 13px text; 2–3 pill answers; aim also has "Or say it in your own words."                                                                                                                                                                                                                         | Byline links, next links, nudge.               |
| Answer, filed                   | Answer; lead line: "Added to **Suppliers** · table · Show · Undo" (the part by its title, 12 Nov); optional nudge (one sentence + one link or two pills); 0–2 next questions as links that FILL the composer (never send).                                                                                                     | Button row.                                    |
| Answer, not filed               | Answer; next questions or nothing.                                                                                                                                                                                                                                                                                             | Button row, "Create simple.doc".               |
| Byline                          | "Moe" name line; on hover/focus of the answer (always shown at ≤640px and on touch): "Copy · Put on canvas · Add to report" (Add to report only when the answer has no filed line).                                                                                                                                            | —                                              |
| Nudge: make a file              | Retired: Moe offers no file unasked (C12, in CHARACTER.md).                                                                                                                                                                                                                                                                    | —                                              |
| Offer                           | Under Moe's line: what the file is with the report's title ("Excel of the report's figures (<Report title>)"), price + balance, units, two questions with answers picked (pills), Make … · Not now. Blocked offers show the plain reason and the right buttons (Add funds · Not now; Make slides from 3 parts · Keep working). | The "Create slides" window and toolbar button. |
| Job running                     | Lead-line slot: "Making your slides · <step>" with the steps from the job, and a Stop link. The analyst keeps chatting.                                                                                                                                                                                                        | —                                              |
| Card                            | "<Report title> — slides · 12 slides · Charged 19¢ · Open · Download"; flags under it; "from the report at 10:42" when the report changed. Word/Excel/PDF: "free".                                                                                                                                                             | —                                              |
| Stopped / failed                | "The slides stopped before they finished. Nothing was charged." Try again · Why.                                                                                                                                                                                                                                               | —                                              |

Canvas: the canvas tools are offered on every chat turn, open or closed (C5; `moe-next/situation.ts` CANVAS_TOOLS).

## 3. API

- Run request gains `workspace: MoeWorkspaceFacts` (web → orchestrator). SSE gains `run:ack` (`RunAck`).
- `POST /moe/file` response (`Filing`) gains `nudge`. `next` now comes from the briefing-aware filing call (the
  analyst's questions + the report map), never the old planner fields.
- Thread state (`moe_file_state`) gains `nudges: NudgeRecord[]`. `POST /moe/file/:filingId/answer` gains
  `{kind:"nudge", choice:"accepted"|"declined"}`.
- `POST /moe/files/offer` → `FileOffer`; `POST /moe/files/jobs` → `FileJob` (402/409/422 with plain `message`);
  `GET /moe/files/jobs/:jobId` → `FileJob`; `POST /moe/files/jobs/:jobId/stop` → `FileJob`.
- Chat segments persisted on the assistant message: `{type:"file_offer", offerId}` and `{type:"file_job", jobId}`;
  the web hydrates them by GET.
- Moe's tool `make_file {format?, what, sources?, assumptions?, outline?, reader?, title?, edit?}`: creates one card
  (runs nothing) and returns the card as it renders, or why there is none. What it does and needs is said once, in
  its own description (`prompt:make-file.SPEC`, C4); an identical call makes no second card (`lib/file-jobs.ts`
  placeOffer). `MAKE_FILE_SPEC` and `makeFileTool(deps)` live in `apps/api/src/document-agents/make-file.ts`.

## 4. Formats in this release

| Format     | How                                                                                                                                                                                                                                                              | Price           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| PowerPoint | the slide maker (`slide-maker/`, 13 Oct) as a `DocumentAgent` on the job runner: one slide plan, a preview and a PowerPoint from it                                                                                                                              | 6¢ + 2¢ a slide |
| Word       | `writers/docx.ts` as a `DocumentAgent` (no model)                                                                                                                                                                                                                | free            |
| Excel      | new writer: Figures sheet (part · sentence · value · unit · period · source [n] · link), one sheet per table, Sources sheet; formulas only over in-sheet cells with cached values; blue inputs / black formulas; every number cell traces to a figure (no model) | free            |
| PDF        | only if the document server's conversion call exists (confirm in code); else not offered                                                                                                                                                                         | free            |

Format suggestion (code rule, `suggestFileFormat` in `moe-lead.ts`, read by `document-agents/offer.ts offerFormat`):
when make_file names no format for a simpledoc's file, recommendation/decision aim → slides; overview/brief → Word;
"figures"/comparisons/≥3 tables → Excel. It never offers a file on its own: Moe offers none unasked (C12, in
CHARACTER.md).

## 5. Removed in this release (owner)

| What                                                                                                                                                                                                                                                           | Owner |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Button row under answers; "Create simple.doc" under answers; old welcome + chips; "Create slides" toolbar button and window (`make-deck-button.tsx`, `lib/deck-make.ts`); `lib/deck-builds-store.ts` (→ file jobs store)                                       | C     |
| `CANVAS_RULE`, the canvas description "any list … belongs in a table"; the user-profile paragraph in `MOE.brief`; planner `next`/`nextPartQuestion`/`nextPartQuestionFallback`; suggestion chips server code (`update/suggestions.ts`, `GET /moe/suggestions`) | A     |
| `lib/deck-jobs.ts` and GCS job JSON (→ job runner); `routes/documents/deck.ts` (→ `/moe/files`)                                                                                                                                                                | B1    |
| `writers/xlsx.ts` stub (→ real writer); `writers/pdf.ts` stub (→ real or removed)                                                                                                                                                                              | B2    |
| moe_admin_config.default_message column: unused since #73; drop in the next migration. (The admin greeting, `GET /moe/config`, `GET/PUT /admin/moe/config` and the seed are removed.)                                                                          | A     |

## 8. The chat window (added 8 Oct after the M3 walk; Joshua: "Let's get this right!")

Built straight into the real chat on local; no mock-ups. Where §2 says pills, §8 wins: every choice is a text link.
Joshua's rules: no walls of text; Moe's thinking, tools and helpers clearly apart from the answer, and thinking never
leaves the chat unless the analyst select-copies it; the fast model phrases the progress lines ("a little extra latency
for good, understandable text"); show what each run cost "but don't overwhelm; the user should be able to work calmly
in between runs".

Facts it is built on: a turn takes 20–48 s and 13–15¢ at provider prices; today the screen says "Working…" the whole
time because the live handler ignores `activity` frames (only the reattach branch wires `onActivity`); the answer
arrives whole after the citation check; no reasoning reaches the client.

### 8.1 Screen per moment

| Moment           | On screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sent             | The Ack in the working strip's line (as today).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Working          | The working strip above the answer slot: ONE live line (the narrator's phrasing of the current round, else the raw fact line) and under it one muted counter `12 sources · 3 pages read · 0:18`. Click the strip → the step list (chronological facts, one muted line each, icon + verb + count). No growing log by default. Last step before the answer: `Checking 18 claims against their sources`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Answer arrives   | The strip folds into one muted line, height kept so nothing jumps: `Worked 37s · 10 searches, 4 pages · 13¢` (unmetered: `13¢ · not charged`). Click → the steps. The answer is the only full-contrast text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Under the answer | The chips Moe wrote as the last part of its answer (one fenced `chips` block, `moe-next/chips.ts`; guidance `prompt:agent.CHIPS`): either "Reply with" (`reply_with`, two or three replies the analyst could send to what Moe just asked; a click sends one) or "Next steps" (`next_questions`, follow-ups in the analyst's voice, with at most one `make` step that turns the answer into something: add to the simpledoc, a deck, a spreadsheet; a click sends one, and the simpledoc step does what "Add to simpledoc" does), never both, none when the block is missing or malformed. The next steps are chips in one wrapping row, like "Reply with" (20 Nov); code leaves out a make step the turn has no tool for and a question that repeats the analyst's message or a heading of the answer (`tidyChips`). A filed line shows the filing call's own next questions instead (same voice sentence, `NEXT_QUESTION_VOICE`). No "Other questions" refresh. Every choice (Moe's questions, aim, nudge, offer answers) is a text link; picked = ink-dark, no underline, ✓. No pills anywhere. |
| Chips            | Numbers stay (they map to the report's sources). Adjacent markers group into one chip showing the count. Hover/focus card: publisher (site) · year, title, the claim it supports, the check's words (supported / partly supported / Moe's reasoning), Open. No "quoted sentence" (we don't track which passage was cited).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Offer            | Look options show 3–4 colour swatches beside each name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Slides running   | One line: `Writing slide 7 of 15 · Market size` (else the agent's named step with a count). No tint, no thumbnails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Reload           | The done line and its steps come back with the message (persisted); the live line never does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Never in the strip: model names, raw tool names, raw reasoning. The strip's text is not part of Copy, Add to report,
Put on canvas or filing material.

### 8.2 Answer shape (Moe's ANSWER FORMAT rules)

Lead with the point in one to three sentences; then a short list, a table or a figure; default under ~250 words unless
the analyst asks for depth; a table when 3+ items are compared on 2+ measures; one conclusion, never "Bottom line",
"the practical takeaway" or a second summary; hedge once where the doubt is, not "roughly" on every figure.

### 8.3 Shapes (lane S owns the shared changes; lane W codes against them with mocks)

- `activity` frame (`types/moe-studio.ts`) gains `stepId: string` and `kind: "round"|"search"|"read"|"calc"|"check"|"image"|"file"|"canvas"|"note"`, `count?: number`. When a round's tool calls are issued the server sends one `kind:"round"` step (`stepId` `r<n>`, `label` = the raw fact line, e.g. `Searching German capsule sales 2024; reading statista.com`). Tool results keep their steps (cleaned labels, no tool names).
- New SSE `activity:phrased {runId, stepId, text}`: the narrator's line for a `round` step. May never arrive; the raw line stands.
- New SSE `run:summary {runId, elapsedMs, searches, reads, sources, claims, priceUsd, charged, steps}` sent before `run:completed`. `steps`: `{kind, text}[]`, max 40, facts only. `priceUsd`: what the run cost at our prices (the charged amount when metered; else provider cost through the same pricing as file offers). Persisted on the assistant message and returned with it in history, so the done line survives a reload.
- `Source` (web_search output and history) gains `site: string|null` (publisher host, e.g. `statista.com`; kept at minting).
- Chips (moe-chips, 22 Oct; replaces `POST /moe/file/next-questions` and `POST /moe/file/replies`, both removed): `run.ts` takes the last `chips` block out of Moe's answer (`splitChips`, `checkChips`: exactly one of `reply_with` / `next_questions`, strings of at most `setting:voice.replies_line_chars`, at most `setting:voice.max_replies`). The orchestrator saves them on the thread state before `run:completed` (`saveAnswerChips`: `answerReplies` or `answerNext`, never both; none clears both). The web reads them with one `GET /moe/file/thread/:threadId` after the answer, and on reload. No model call of its own.
- `offerQuestionSchema` gains `swatches?: Record<string, string[]>` (option → 3–4 hex colours), filled for the Look question from `decks/engine/catalog/treatments.js`.
- `FileJob` gains `progress?: {done: number, total: number, label?: string}` (slides: per slide, label = the slide's title).

### 8.4 Narrator (`apps/api/src/moe-next/narrate.ts`, lane S)

DeepSeek V4 Flash on Together, reasoning off (same host setup as `ack.ts`), ≤40 output tokens, 1.5 s timeout, one
call per round when its tool calls are issued. Input: the question, the round's tool calls (name + args), the first ~800
characters of the round's reasoning. Output: one present-tense line ≤14 words saying what Moe is doing and why. It
describes only calls that happened, in the work's own words (the character brief), and shows no figure or name the actions do not hold (`cleanRoundLine`). Cost
into `turnTrace`. Failure or timeout: nothing sent.

### 8.5 Other server changes (lane S)

- Thinking never leaves the chat: strip an unclosed `<think>` (everything after it) and a lone `</think>` (everything before it) in `llm.ts`.
- Latency: earlier messages, files, canvas block and earlier sources load in parallel with each other and with the plan step; log `sinceRunStartMs` of the first activity, the ack and the first text.
- The answer still arrives whole after the citation check (decided 8 Oct: unchecked text would show unchecked chips).
- An answer the analyst has seen never changes (12 Nov, staging thread a44793f8: a finished answer at 5¢ was replaced
  40 s later at 10¢). The voice's re-flow runs before any of the answer is sent or saved (only when code finds its
  layout broken); there is no `answer:reflowed` event any more, and the done line prices the whole turn once.
- No model judges an answer done or not done after it is written (Joshua, 12 Nov). The after-answer check (the chat
  voice's `check` moment) and its correction round are gone: on staging, 4 to 12 Nov, 90 of their 130 corrections were
  the check wrong, and each cost the analyst about 35 s. Rows written before then (`check` "answer check" / "not done",
  `correction` "correction round", `model` "voice.check") stay on old records, unmapped on the Bench map.
- Nor does code hold the answer back for a check of the ask's parts before it is written. A coverage step (the
  planner naming the parts of the ask, code tracking each against the turn's sources and actions, and sending an
  answer back once for a part not found or an action not done) ran on staging on 13 Nov and was taken out the same day:
  its term matching called parts found in the turn's sources "not found", an outline card waiting on the analyst's
  sign-off was sent back as "not done", and each false send-back cost a second answer (regression set, 13 Nov). Moe's
  own answer stands; what it could not find it says in its own words.
- A model step that spends its whole output allowance thinking and writes nothing (finish "length", no text) never
  fails the turn: the rest of the turn thinks less (low effort, thinking off on Together and OpenRouter), and the
  answer's write gets one more attempt with a line saying why (staging 12 Nov, threads 0cc7bc20 and 5599a288).
- What a model writes that is not an answer never reaches the analyst (`moe-next/answer-hygiene.ts`): a tool call
  written as DSML text runs as the tool call it names; any other tool-call markup is taken out, and a reply that is
  only that, or only working notes,
  is no answer (Moe is asked again); a lead of notes ("I have what I need.") is taken off; the loop's and the filing's
  own words ("tool budget", "search budget", "tool rounds", "source check") are said in the analyst's.

### 8.6 Report writing (lane R)

`packages/shared/skills/report/writing-standard/SKILL.md` + `packages/shared/skills/report/AGENT.md`: the craft of figures and
tables in a report (figures copied exactly, one unit style per section, no computed multiples, shares or growth rates
the material doesn't state; comparisons as tables with citations in the rows). How the writer sounds is the character
brief (`packages/shared/skills/chat/CHARACTER.md`, the makers' slice), loaded in `writerSystem` beside the standard
(covers filing, `/update`, new documents). Code guards on writer output: every figure in a source, table rows kept,
citations linked, one title; a section that mixes scales or currencies is logged (`mixedUnits`).

### 8.7 Lanes (from `feat/moe-lead` at the commit that adds this section)

- **S — server** (`worktrees/moe-chat-s`, `feat/moe-chat-s`): `apps/api/src/moe-next/{agent,run,llm,tools,ack,narrate}.ts`, `apps/api/src/routes/moe/{orchestrator,harness-turn,persistence,file}.ts` (file.ts: the next-questions route only) and the route that returns a thread's messages (for the persisted summary), new `apps/api/src/moe-next/filing/next-questions.ts`, `apps/api/src/document-agents/**`, `apps/api/src/lib/file-jobs.ts`, `apps/api/src/decks/**` (progress + swatches only), `packages/shared/src/**` for §8.3, their tests.
- **W — web** (`worktrees/moe-chat-w`, `feat/moe-chat-w`): `apps/web/components/workspace/{moe-prompt,moe-live-activity}.tsx`, `apps/web/components/moe/**`, `apps/web/components/citation/**`, `apps/web/lib/{moe-run,run-status-format,api-filing,api-files,file-jobs-store,money-format,message-segments}.ts`, their tests. Also removes the dead chat UI listed in §8.8.
- **R — report writing** (`worktrees/moe-chat-r`, `feat/moe-chat-r`): `packages/shared/skills/report/**`, `apps/api/src/moe-next/update/**`, `apps/api/src/moe-next/filing/{aim,engine}.ts`, their tests.

### 8.8 Removed with the revamp (lane W unless noted)

In `moe-prompt.tsx` and its lib files: the tool status row and the streaming bar (driven by `tool_call:started`/`errored`/`run:retry`, which the server never sends); the `onTextDelta` preview; the connector consent card and plumbing; the plan cards (scoping, stage checkpoint, trailing-stage notice, coverage chip, plan-refused) with their handlers and components; "Search unavailable" and the `ok:false`/`deep_read` branch; the `read_pdf` handler and file-ref merge; the missing-key flow and `InlineKeyCapture`; the context-usage chip; the credit-blocked toast; `runSourcesRef`, `sentToCanvas`/`sentToDoc`; `MoeLiveActivity` (→ the working strip); `formatRunStatus`; the reattach-only `onActivity` (wired live instead); the dead cases in `lib/moe-run.ts` and labels in `run-status-format.ts`; `pdf` in `file-words.ts`; all pills (`PILL`, `PILL_ON`, `PILL_OFF`). Each removal with its tests. Anything else found dead: list it in the report, don't remove it.

## Appendix F: Filing, add-first (the filing contract of 7 Oct, folded in on 8 Oct)

Decided by Joshua on 7 Oct. The approved mock-up is the spec for look and wording.

**The job.** The analyst explores in the chat. Moe builds the report from that exploration:

- It files what the analyst finds into the right part.
- It marks new material in the margin until the analyst has looked.
- It asks only when a choice is really theirs.

The analyst leads. Moe follows what the analyst digs into, and offers one gentle way back when they leave the plan.

This replaces the preview card (`/update` → proposal → Accept/Skip → Apply). The engine stays: `planUpdate` (planner, writers, guards, outline), `applyUpdate`, section ops, sources merge and versions. Shared types: `packages/shared/src/validation/smart-update.ts`, Part 3. The block attribute is `FILING_ATTR = "moeFiling"`, defined in `packages/simpledoc/src/ids.ts` and `nodes.ts`.

### Behaviour (what the analyst sees)

1. **No report yet (14 Oct).** Nothing asks what the report is for. The first filing the analyst asks for makes the
   report then and there: "Add to report" (or /update) under the answer's own title, Moe's `put_in_report` under the
   title Moe gives (else the analyst's words). A contents list Moe writes with `put_in_report` (`content`) becomes the
   report's parts, each `## n · Title` with the body "To come", with no model call.
   - When a simple.doc is open, it becomes the thread's report and its outline is the plan ("Add to report", /update).
   - Moe's `put_in_report` in a chat with no simpledoc of its own while another is open beside it (11 Nov): Moe judges
     whether the work belongs there, and says so in `which_simpledoc`: `"open"` files into the open one (material on its
     subject), `"new"` starts a new simpledoc for this chat, titled for the work (a new piece of work on another
     subject). When Moe can't tell, it asks the analyst once ("add it to <open> or start a new simpledoc?"). Code only
     verifies: with neither said, nothing is filed and Moe is told both choices. This is "stay on topic, or branch off".
     The DOCX card is then of the chat's simpledoc; a simpledoc the analyst attaches to the message is the one its
     DOCX is made from.
   - Branching off in the same chat (11 Nov, Joshua: no one-simpledoc-per-chat rule): `"new"` in a chat that already
     has its own simpledoc starts a new one, titled for the work, and the chat follows it. The thread state's
     `documentId` points at the newest; "add that", Add to simpledoc, /update, charts, the DOCX and the briefing all use
     it. `"new"` again in the turn that started one goes on into it. Every filing keeps its own `documentId`, so Show
     and Undo under an earlier filing still act on the earlier simpledoc. On the switch, `consumedThroughSeq` stays
     (what was filed into the earlier one is never filed again; what comes after goes into the new one) and
     `offPlanMuted` is lifted (it was about the earlier one's plan); `nudges`, `facts` and the chips are the chat's and
     stay. The briefing's REPORT block names the newest, and in one line up to 3 earlier simpledocs of the chat by
     title (`prompt:briefing.BLOCKS` `report_earlier`); PLAN's "Last added to" and the taken-back count read the
     newest only. Going back to file into an earlier one from the same chat is not offered (the button and /update file
     into the newest): Moe says to open it and ask in a new chat beside it, where `"open"` files into it.
   - A new simpledoc's title is short and names the work: Moe's `title`, else a short cut of the material's first
     heading or first sentence; never the analyst's request or question. Its first part never repeats that title
     (the planner sees the title and is told once; code then names the part from what it adds).
   - Whether to file is Moe's call (11 Nov): no word test refuses `put_in_report`. The ask words the analyst's message held (`rule:asks.REPORT_WORDS`) go on the Bench's record of the call; none is a warning there, never a refusal. A DOCX is made from the simpledoc, so asking for one ("write a one-page brief and give it to me as a .docx") asks for the simpledoc too: in the same turn Moe puts the material in (`content`, or an earlier answer; `"this"` is filed only after the answer, too late for the offer), then offers the DOCX card. The "Add to simpledoc" button and /update still name their ask on the request (`POST /moe/file` `not_asked` is that request check, not a word test).
2. **After each answer** (thread has a report and isn't exploring), the web calls `POST /moe/file`.
   - While it runs, the chat shows a quiet line under the answer: "Adding to the report…".
   - It then shows one quiet line: "Added to **1 · Market size** · how the estimates differ · Show · Undo". With several entries it lists each `where`, and each one jumps to its spot.
   - Nothing fits and nothing is new: no line at all.
   - Nothing was filed for a reason that matters (empty balance, a model error): one quiet line with the reason and "Try again".
3. **Where things go:**
   - Into an existing part: append. Never replace the analyst's text.
   - Into a planned part whose body is only "To come": replace the placeholder.
   - A planned subsection: `outline.ts` rules (exact planned title, level and place).
   - Material already in the report is not filed again. Added to a part, a sentence, list item or table row the part
     already has word for word is left out (`guards.ts` dropRepeatedUnits), and the filed line counts them.
   - A sentence with a figure no source supports is not filed. The answer in the chat already shows it.
4. **The one interruption: a real conflict.** This means the same measure, the same unit and the same year (`guards.ts` rules).
   - That change is held. Everything else in the filing is still written.
   - The chat asks the question in plain words with three answers: "$3.20, the newer figure", "Keep $3.90" and "Give both, with dates".
   - The answer applies at once:
     - `incoming` replaces the figure in that sentence or table cell (code).
     - `existing` writes nothing.
     - `both` appends the incoming sentence beside the existing one (code).
   - An unanswered question stays answerable; it never blocks later filings.
5. **Off the plan (a detour).** The planner reports material that fits no part.
   - Only when the previous filing was not already off-plan, the chat shows one line ("Water use isn't part of the report's plan yet.") with three answers:
     - "Add it as a part": a new `## n · <suggestedTitle>` before Sources, filed with the detour's material.
     - "Keep it in the chat": no offer again until a filing lands in the plan.
     - "Back to the report": put `nextPart.question` in the composer. Never send it.
   - Moe never refuses and never labels the question. While exploring it stays quiet, except the one report re-offer.
6. **"Add to report"** under any answer files that answer (`forceMessageId`), even off-plan, into the best-fitting part or a new part. This is how the analyst says "this matters".
7. **Next.** 0–2 follow-up questions come from the same planner call, at no extra model call. They go deeper on what the analyst's latest question pursued, or start an empty part.
   - Shown as plain links under the filed line: "You may want next: …".
   - Clicking one puts it in the composer. It never sends.
   - An answer that was not filed, or whose filing gave none, shows the chips Moe wrote with it (§8.3): its next questions, or "Reply with" when Moe asked something. No fast-model call and no "↻ Other questions".
8. **In the report:**
   - Every top-level block a filing writes carries `moeFiling=<filing id>`.
   - The editor marks those blocks in the margin: a soft amber wash plus a 3px amber rule on the left.
   - Hovering a marked block (or focusing it with the keyboard) offers Keep, Remove and Sources.
   - The toolbar shows "N new since you last looked · Mark as seen", plus a plan bar: "k of n parts have material".
   - Keep, Mark as seen, or typing inside a marked block clears its attribute.
   - Sources shows "From the chat answer at 10:42 · sources [n] …" (`GET /moe/file/:id`).
9. **Undo** (on the filed line) removes exactly the blocks carrying that filing's id. A placeholder part it filled goes back to "To come". An answered conflict figure goes back to the old text if that sentence is unchanged; if it isn't, the line says "That part changed since; use the version list".
   - Undo never restores a whole-document version, because that would lose later filings and the analyst's typing.
   - The version saved before each filing stays in the version list.
10. **One at a time per thread.** Filings queue, and the next question never waits for a filing.

**Removed from the default chat UI:** the proposal card and the suggestion chips. Keep their code; just don't render them. `/update` stays in the slash menu as "Add everything from this chat to the report". It runs the same filing with all unfiled answers. The "Update report" button under an answer becomes "Add to report".

### API (`apps/api/src/routes/moe/file.ts`; engine in `apps/api/src/moe-next/filing/`)

| Route                             | Body / params         | Returns                                                                          |
| --------------------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `POST /moe/file`                  | `FileRequest`         | `Filing` (201), or 200 with `{ filing: null }` when exploring or nothing to file |
| `GET /moe/file/:filingId`         |                       | `Filing` plus `{ answerAt, sourceNs, sources }` for the Sources popover          |
| `POST /moe/file/:filingId/answer` | `FilingAnswerRequest` | the updated `Filing`                                                             |
| `POST /moe/file/:filingId/undo`   |                       | the updated `Filing` (`undone: true`), or 409 `{ reason }`                       |
| `GET /moe/file/thread/:threadId`  |                       | `ThreadReportState` (with `answerNext`)                                          |

**Storage and access:**

- Filings are stored as thread tool calls (`moe_messages.tool_calls`, name `moe_file`), the same way proposals are.
- Material = answers since the last filing, or since the last `/update` apply.
- The thread's report and exploring flag go in the same store (a `moe_file_state` tool call). No migration. The
  report is the newest simpledoc the chat files into (branching off, 11 Nov); each filing names its own.
- Access is the same as `/moe/update` (thread owner plus document editor).
- Billing is the same `billingGate` and `meterAndSettle`. One filing is about $0.003–0.01, using `UPDATE_MODEL` (glm-5.3-flash).

**Writing:**

- Section ops get an optional `mark?: string`. Every top-level block an op inserts gets `moeFiling=mark` (in `packages/simpledoc/src/sections.ts`).
- Appends re-read the section hash just before writing, so an append never fails as "changed" because the analyst typed elsewhere in the section.
- A replace (placeholder fill, or a figure update) keeps the hash check.

### Ownership (one builder per row; the rest is read-only for them)

| Builder      | Owns                                                                                                                                                                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F-api**    | `apps/api/src/moe-next/filing/**`, `apps/api/src/routes/moe/file.ts` (+ registration), the planner prompt additions in `moe-next/update/prompts.ts` + `engine.ts` (offPlan, next, nothing-fits, placeholder), `packages/simpledoc/src/sections.ts` (`mark`), tests                                                   |
| **F-editor** | the margin marks, hover tools, "N new · Mark as seen", plan bar, edit-clears-mark plugin: `apps/web/components/workspace/simpledoc/**` (new files preferred), `apps/web/lib/api-filing.ts` (shared with F-chat: F-chat creates it, F-editor adds `getFiling`)                                                        |
| **F-chat**   | the chat side: aim question, "Adding to the report…", filed line, question, off-plan offer, next links, "Add to report", filing queue, hiding the card and chips: `apps/web/components/moe/filing/**` (new), the smallest possible edits in `moe-prompt.tsx` and `use-smart-update.ts`, `apps/web/lib/api-filing.ts` |

Shared types (Part 3) and the attribute are the lead's. If one needs to change, message the lead.
