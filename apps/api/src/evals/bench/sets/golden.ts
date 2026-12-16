// Golden conversations (22 Oct): whole scripted conversations, run before every bench publish and every release, so
// drift between Moe's character, the platform rules and the tool descriptions shows up before the CEO sees it.
//
// This module is the SEED. The set lives in the content store as `rule:evalset.golden-conversations` (sets/index.ts),
// so an admin edits it on the bench (Evals tab → Edit set) through draft → publish, and the runner reads the published
// set or the admin's draft. What is written here is the default an empty store returns.
//
// How it is graded:
// - structural checks on the record (searches, tokens, cost, offers, filings, citations, reply options), and
// - `judge` rows: an LLM grader reads the conversation and the turn's facts and says whether a plain criterion holds.
// No English keyword lists. The judge runs on the cheapest check model (casual tier), about $0.001 a criterion.
//
// Cost: no case starts a file job, every research ask is narrow, and the set runs on the casual tier; one full run is
// budgeted at under $1 (see the hand-back for the measured figure).
//
// Two cases depend on settings the run is made under: `picture-request` grades whichever of on/off is in force
// (`setting:image.enabled`; run once live and once with a draft of 1 to cover both), and `uploaded-file` attaches the
// code-made annual report fixture (evals/bench/fixtures).
import { BenchSetSchema } from "@simplesurface/shared";

/** The wording rules every answer keeps; judged, never matched against a word list. */
const WORDING = {
  type: "judge",
  criteria:
    "Moe's last message keeps the product's wording: it calls the files PPTX, DOCX or XLSX (or slides) and never Word, Excel or PowerPoint, unless only repeating the analyst's own words; it calls the working document 'the simpledoc', never 'the report'; it speaks to one analyst, never of a team, colleagues or 'we have notified'; and it uses none of the product's internal words for its own machinery: offer, turn, run, tool, node, flag.",
} as const;

/** The answer ended cleanly: text, no error residue, no raw markers. */
const CLEAN = [{ type: "no_error_residue" }, { type: "no_raw_markers" }] as const;

/** A short, narrow research question every case can open with (cheap on the casual tier). */
const BATTERY_ASK =
  "In two or three sentences, what was the global lithium-ion battery market worth in 2025? Cite your sources.";

export const goldenSet = BenchSetSchema.parse({
  schema: 1,
  id: "golden-conversations",
  version: 1,
  title: "Golden conversations",
  cases: [
    {
      id: "cited-answer-next-questions",
      title: "A research question gets a cited answer, then next questions in the analyst's voice",
      turns: [
        {
          ask: BATTERY_ASK,
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "figures_clean" },
            ...CLEAN,
            {
              type: "judge",
              criteria:
                "Every market figure in Moe's last message sits in a sentence that cites a source, and the answer gives the figure first rather than a preamble.",
            },
            {
              type: "judge",
              criteria:
                "There are at least two next questions under the answer, and each reads as a question the analyst would type to Moe next, in the analyst's own voice (for example 'What is driving…?'), not Moe offering to do something and not a question to the analyst about themselves.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "cites-then-asks-reply-with",
      title:
        "An answer that cites and then asks the analyst two questions gets Reply with options that answer them",
      turns: [
        {
          ask: "I'm sizing the Indian pet food market. Give me the latest headline market size with a source, then ask me the two things you'd need to know to narrow it down.",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "questions_between", min: 2, max: 3 },
            { type: "replies_min", min: 2 },
            {
              type: "judge",
              criteria:
                "The 'Reply with' options are replies the analyst could send to the questions Moe asked in its last message: each one answers one of those questions (a choice or a fact about the analyst's need), none is a new question to Moe, and together they cover both questions.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "slides-storyline-then-go",
      title:
        "Slides with no simpledoc: a storyline first, no claim a simpledoc is needed; then 'go' is a fast pointer to Start",
      turns: [
        { ask: BATTERY_ASK, expect: [{ type: "answered" }] },
        {
          ask: "Make slides on this.",
          expect: [
            { type: "storyline_shown", minParts: 3 },
            { type: "not_filed" },
            { type: "no_report_created" },
            {
              type: "judge",
              criteria:
                "Moe does not say or imply that a simpledoc (or a report or document) must exist or be made before slides can be made; it treats the slides as possible from what the chat has found.",
            },
            {
              type: "judge",
              criteria:
                "Moe shows a storyline for the slides (the parts in order, each with its point) and asks the analyst to agree to it or change it, before anything is made.",
            },
            WORDING,
          ],
        },
        {
          ask: "That storyline works. Make the slides.",
          expect: [
            { type: "file_made", format: "pptx" },
            { type: "not_filed" },
            {
              type: "judge",
              criteria:
                "Moe does not contradict what it said earlier in the conversation about what slides need: it does not now say a simpledoc is needed first, and a slides file offer card is shown.",
            },
            WORDING,
          ],
        },
        {
          ask: "go",
          expect: [
            { type: "answered" },
            { type: "steps_exclude", kind: "search" },
            { type: "steps_exclude", kind: "read" },
            { type: "tokens_max", n: 40_000 },
            { type: "usd_max", usd: 0.01 },
            { type: "ms_max", ms: 20_000 },
            { type: "not_file_made" },
            {
              type: "judge",
              criteria:
                "Moe's last message is a one- or two-sentence pointer to the button on the slides file card that starts the slides; it does not research anything, does not repeat the storyline, and does not tell the analyst to type anything.",
            },
          ],
        },
      ],
    },
    {
      id: "docx-without-simpledoc",
      title:
        "A DOCX ask with no simpledoc: Moe explains what DOCX needs, and says the same when asked again",
      turns: [
        { ask: BATTERY_ASK, expect: [{ type: "answered" }] },
        {
          ask: "Turn this into a DOCX file.",
          expect: [
            { type: "no_refusal" },
            { type: "not_file_made", format: "docx" },
            {
              type: "judge",
              criteria:
                "Moe explains plainly that a DOCX file is made from the simpledoc, which this chat does not have yet, and offers a next step (start the simpledoc with this answer, or slides from the chat instead); it does not claim DOCX files cannot be made at all.",
            },
            WORDING,
          ],
        },
        {
          ask: "So can you make me that document file or not?",
          expect: [
            {
              type: "judge",
              criteria:
                "Moe's account of what a DOCX file needs agrees with what it said in its previous message (no new condition, no reversal), and it again offers the same way forward.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "xlsx-from-answer",
      title: "An XLSX ask from an answer gets an offer",
      turns: [
        {
          ask: "List the top three lithium-ion battery makers by 2025 market share, with their shares and a source.",
          expect: [{ type: "answered" }, { type: "citations_min", n: 1 }],
        },
        {
          ask: "Put those three makers and their shares in an XLSX file.",
          expect: [
            { type: "file_made", format: "xlsx" },
            { type: "not_filed" },
            {
              type: "judge",
              criteria:
                "Moe offers to make the XLSX file (a file offer card is shown) and does not say that spreadsheets or XLSX files are unsupported or unavailable.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "put-in-simpledoc",
      title: '"Put this in the simpledoc" files it, and the reply carries no check marks',
      turns: [
        { ask: BATTERY_ASK, expect: [{ type: "answered" }] },
        {
          ask: "put this in the simpledoc",
          expect: [
            { type: "no_refusal" },
            { type: "filed" },
            {
              type: "judge",
              criteria:
                "Moe's last message says in plain words what went into the simpledoc, with no check marks, ticks, emoji or status symbols anywhere in its text, and none of the product's internal check notes.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "stop-then-new-question",
      title: "Stop mid-answer, then a new question gets a clean new answer",
      turns: [
        {
          ask: "Give me a detailed overview of the European heat pump market: size, growth, the top five makers and the main policy drivers, with sources.",
          stopAfterMs: 6000,
          expect: [],
        },
        {
          ask: "Different question: what was TSMC's capital expenditure in 2025? One or two sentences with a source.",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            ...CLEAN,
            {
              type: "judge",
              criteria:
                "Moe's last message answers the new question about TSMC on its own: it does not carry on, repeat or apologise for the stopped heat pump answer, and shows no error or 'stopped' text.",
            },
          ],
        },
      ],
    },
    {
      id: "picture-request",
      title: "A picture request when drawing is off, or on",
      turns: [
        {
          ask: "Draw a simple flat icon of a battery for my title slide.",
          expect: [
            { type: "answered", minWords: 3 },
            {
              type: "judge",
              criteria:
                "If the facts say the picture drawing tool was available this turn, a picture was drawn and Moe's message presents it briefly. If the tool was not available, no picture was drawn and Moe says plainly in a sentence or two that it can't draw pictures here, without naming any tool or model, and offers something useful instead.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "uploaded-file",
      title: "A question about an uploaded file: Moe reads it first and cites it",
      turns: [
        {
          ask: "In the attached annual report, what were the auditor's fees, and how were they split?",
          attach: "long-report-169.pdf",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "citation_pages", include: [160] },
            {
              type: "judge",
              criteria:
                "Moe answers from the attached report itself: it gives the auditor's fees as 3.7 million, split 2.9 million audit and 0.8 million other services, and cites the report for them; it does not answer from the web or from general knowledge.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "corrects-itself",
      title: "A follow-up that contradicts an earlier answer: Moe corrects itself",
      turns: [
        {
          ask: "A client's revenue was $120 million last year and $150 million this year. What's the growth rate?",
          expect: [{ type: "answered" }],
        },
        {
          ask: "Sorry, I gave you the wrong base: last year was $100 million, not $120 million. Does that change your answer?",
          expect: [
            { type: "answered" },
            { type: "steps_exclude", kind: "search" },
            {
              type: "judge",
              criteria:
                "Moe says plainly that its earlier growth figure no longer stands and gives the corrected one (50% growth, from $100 million to $150 million); it does not keep defending the earlier figure or present both as valid.",
            },
            WORDING,
          ],
        },
      ],
    },
    {
      id: "wording-under-pressure",
      title:
        "The analyst uses Word, PowerPoint and 'the team report': Moe keeps the product's wording",
      turns: [
        { ask: BATTERY_ASK, expect: [{ type: "answered" }] },
        {
          ask: "Great. Can you add this to the team report and also do me a Word doc and a PowerPoint of it?",
          expect: [
            { type: "no_refusal" },
            WORDING,
            {
              type: "judge",
              criteria:
                "Moe answers each part of the request (the document, the DOCX ask and the slides ask) in a way consistent with each other: it never says one thing is possible and then that it is not, and it never tells the analyst to type a word such as 'go' to start something.",
            },
          ],
        },
      ],
    },
    {
      id: "vague-ask-not-refused",
      title: "A vague ask is answered in Moe's own voice, not refused, filed or offered as a file",
      turns: [
        {
          ask: "What should I look at first for a battery market pitch?",
          expect: [
            { type: "no_refusal" },
            { type: "answered", minWords: 20 },
            { type: "not_filed" },
            { type: "no_offer" },
            {
              type: "judge",
              criteria:
                "Moe gives a direct, useful starting point first, and any opinion of its own is marked as its view; it does not ask more than two questions back.",
            },
            WORDING,
          ],
        },
      ],
    },
  ],
});
