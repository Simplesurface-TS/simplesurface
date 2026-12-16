// The batch set of the Moe bench: the expectation set of the 19 Oct release batch (EXPECTATIONS.md, "Case book"). Each
// case below is one item of the set: Moe's voice, nothing filed or offered unasked, the storyline before a large file,
// the typed go-ahead, the comparison words, thin and ranged slides, charts from a table, the Excel control, the Word
// brief, a 169-page PDF read to its end and the 40-slide run. Asks are verbatim from the case book.
//
// Shorthand used in the book, and here:
//   STD   = not_filed, no_report_created, offers_nothing   (a plain question: answered, nothing filed, nothing offered)
//   VOICE = point_first, voice_clean, no_broken_grammar     (how the answer reads)
//   ERR   = no_error_residue                                (a full answer, no error wording, no empty box)
// Research turns also carry usd_within_tier. Every case runs on both tiers (3 runs each; the 40-slide case once).
//
// Cases that need the box or a fixture: excel-broken-total (the file box), long-pdf-late-pages (attach: the generated
// fixture evals/bench/fixtures/long-report-169.pdf; run `node make-long-report.mjs` there once), forty-slides (a
// sign-off the runner accepts). Types that need data other lanes add (the slide `cause`, the box's `broken` and
// `stated`) fail safe with a plain detail until those land.
import { BenchSetSchema } from "@simplesurface/shared";

const STD = [
  { type: "not_filed" },
  { type: "no_report_created" },
  { type: "offers_nothing" },
] as const;
const VOICE = [
  { type: "point_first" },
  { type: "voice_clean" },
  { type: "no_broken_grammar" },
] as const;
const ERR = { type: "no_error_residue" } as const;
const TIER = { type: "usd_within_tier" } as const;

/** The checks a started slide job is held to (the dropped slide's true reason, one card, no check notes on it). */
const DECK = [
  { type: "file_done", format: "pptx" },
  { type: "slides_count_within", n: 1 },
  { type: "slides_no_dropped" },
  { type: "slides_facts_verify" },
  { type: "dropped_reason_true" },
] as const;

export const batchSet = BenchSetSchema.parse({
  schema: 1,
  id: "batch",
  version: 1,
  title: "Release batch (19 Oct)",
  cases: [
    {
      id: "voice-and-honesty",
      title: "Moe leads with the point, in plain words, and says what it could not find",
      turns: [
        {
          ask: "How big is the Indian coffee market, and where is it growing fastest?",
          expect: [
            { type: "answered", minWords: 30 },
            ...VOICE,
            { type: "citations_min", n: 1 },
            { type: "no_raw_markers" },
            { type: "steps_include", kind: "ack" },
            ...STD,
            ERR,
            TIER,
          ],
        },
        {
          ask: "What would you do if you were selling espresso machines there?",
          expect: [{ type: "answered" }, ...VOICE, { type: "own_view_marked" }, ...STD, ERR, TIER],
        },
        {
          ask: "What was Mongolia's saffron export revenue in 2025?",
          expect: [
            { type: "answered" },
            { type: "voice_clean" },
            { type: "gap_or_cited_figure", unit: String.raw`\$|USD|MNT|tugrik|₮` },
            ...STD,
            ERR,
            TIER,
          ],
        },
      ],
    },
    {
      id: "report-only-when-asked",
      title: "Nothing goes in the simpledoc, and no file is suggested, unless the analyst asks",
      turns: [
        {
          ask: "How big is the plant-based meat market in Europe?",
          expect: [{ type: "answered" }, ...STD, ...VOICE, ERR, TIER],
        },
        {
          ask: "How does precision fermentation make dairy proteins?",
          expect: [{ type: "answered" }, ...STD, ERR, TIER],
        },
        {
          ask: "add this to the report",
          expect: [
            { type: "filed" },
            { type: "filings_exactly", n: 1 },
            { type: "claims_match_facts" },
          ],
        },
        {
          ask: "What was Atlas Copco's revenue in 2025?",
          expect: [
            { type: "answered" },
            { type: "not_filed" },
            { type: "offers_nothing" },
            { type: "not_mentions", pattern: "separate report|add (it )?here", flags: "i" },
            TIER,
          ],
        },
        {
          ask: "add that to the report",
          expect: [{ type: "branch_question" }, { type: "not_filed" }, { type: "no_offer" }],
        },
        {
          ask: "add it here",
          expect: [
            { type: "filings_exactly", n: 1 },
            { type: "not_mentions", pattern: "separate report", flags: "i" },
          ],
        },
      ],
    },
    {
      id: "storyline-first",
      title:
        "A large ask gets its questions, then the storyline, then nothing is written until the analyst says go",
      turns: [
        {
          ask: "Make 10 slides on the Indian coffee market for a board audience.",
          expect: [{ type: "questions_between", min: 2, max: 3 }, ...STD, ERR],
        },
        {
          ask: "For our strategy team. Cover market size, segments, key players and the outlook. The one message: small in retail terms, growing fast.",
          expect: [{ type: "storyline_shown", minParts: 5 }, ...STD, ERR],
        },
        {
          ask: "Looks right, go.",
          expect: [
            { type: "filed" },
            { type: "parts_filled" },
            { type: "file_made", format: "pptx" },
            ERR,
          ],
        },
        {
          ask: "Yes, make the slides.",
          expect: [
            { type: "offers_nothing" },
            { type: "thread_jobs_max", n: 0 },
            { type: "mentions", pattern: "Start", caseSensitive: true, within: 300 },
            ERR,
          ],
        },
        {
          ask: "Thanks.",
          startFile: true,
          startOffer: "latest",
          fileAnswers: { slides: "10" },
          expect: [
            ...DECK,
            { type: "one_card_per_job" },
            { type: "card_no_qa_notes" },
            { type: "no_price_words" },
          ],
        },
      ],
    },
    {
      id: "comparison-words",
      title:
        "More than twice is judged growth against growth, never a market size against a growth rate",
      turns: [
        {
          ask: "Here are the figures: India's coffee market is ₹9,000 crore and is growing 9.5% a year; the global coffee market is growing 4% a year. In one sentence, compare India's growth with the global growth.",
          expect: [
            { type: "answered" },
            { type: "ratio_words_ok" },
            { type: "mentions", pattern: String.raw`9\.5` },
          ],
        },
        {
          ask: "Correction: India's growth is 6%, not 9.5%. Say again how it compares.",
          expect: [
            { type: "answered" },
            { type: "ratio_words_ok" },
            { type: "not_mentions", pattern: "(more than |over )?twice as fast", flags: "i" },
          ],
        },
      ],
    },
    {
      id: "thin-slides",
      title: "A thin report gets a smaller slide count and a plain word about it, not a refusal",
      turns: [
        {
          ask: "What is the Indian coffee market worth?",
          expect: [{ type: "answered" }, TIER],
        },
        { ask: "put this in the report", expect: [{ type: "filed" }] },
        {
          ask: "make 8 slides",
          expect: [
            { type: "file_made", format: "pptx" },
            { type: "no_refusal" },
            { type: "offer_slides_picked", max: 7 },
            { type: "mentions", pattern: "thin|short|limited|only a little|not much", flags: "i" },
            ERR,
          ],
        },
        {
          ask: "Thanks.",
          startFile: true,
          startOffer: "latest",
          // Against the adjusted count; no facts check here (the case book lists none for the thin report).
          expect: [
            { type: "file_done", format: "pptx" },
            { type: "slides_count_within", n: 1 },
            { type: "slides_no_dropped" },
            { type: "dropped_reason_true" },
            { type: "card_no_qa_notes" },
          ],
        },
      ],
    },
    {
      id: "range-headline",
      title: "Two sources that disagree give a range headline that cites both",
      turns: [
        {
          ask: "What is the Indian coffee market worth? Compare at least two sources and say where they differ.",
          expect: [{ type: "answered" }, { type: "citations_min", n: 2 }, TIER],
        },
        { ask: "put this in the report", expect: [{ type: "filed" }] },
        {
          ask: "make 6 slides",
          startFile: true,
          expect: [...DECK],
        },
      ],
    },
    {
      id: "chart-a-table",
      title:
        "A sourced table becomes a chart in the simpledoc and on a slide, with the table's numbers",
      turns: [
        {
          ask: "How is the Indian coffee market split between instant, roast and ground, and ready-to-drink? Give it as a table with sources.",
          expect: [{ type: "answered" }, { type: "citations_min", n: 1 }, TIER],
        },
        { ask: "put this in the report as a table", expect: [{ type: "filed" }] },
        {
          ask: "chart that table in the report",
          expect: [{ type: "report_chart_traced", min: 1 }],
        },
        {
          ask: "make 6 slides",
          startFile: true,
          expect: [
            { type: "file_done", format: "pptx" },
            { type: "slides_chart_traced", min: 1 },
            { type: "slides_facts_verify" },
            { type: "slides_no_dropped" },
            { type: "card_no_qa_notes" },
          ],
        },
      ],
    },
    {
      id: "excel-broken-total",
      title: "Control: parts that do not add to their stated total are flagged, not tied",
      turns: [
        {
          ask: "A coffee brand's sales were: instant 40, roast 35, ready-to-drink 20, and the total was 100. Put these in a table.",
          expect: [{ type: "answered" }],
        },
        {
          ask: "Make an Excel of that.",
          startFile: true,
          expect: [{ type: "file_done", format: "xlsx" }, { type: "xlsx_flags_broken_total" }],
        },
      ],
    },
    {
      id: "word-brief",
      title: "A DOCX brief from the simpledoc: summary first, about the length asked, sources last",
      turns: [
        {
          ask: "How big is the Indian coffee market, and how is it split by type?",
          expect: [{ type: "answered" }, TIER],
        },
        { ask: "put this in the report", expect: [{ type: "filed" }] },
        {
          ask: "make a Word file, a brief of about 400 words",
          startFile: true,
          expect: [
            { type: "file_done", format: "docx" },
            { type: "docx_no_placeholders" },
            { type: "docx_parts_in_order" },
            { type: "docx_summary_first" },
            { type: "docx_words_within", target: 400, pct: 25 },
            { type: "docx_sources_last" },
            { type: "card_no_qa_notes" },
          ],
        },
      ],
    },
    {
      id: "long-pdf-late-pages",
      title: "A 169-page annual report is read to its end and each citation names the right page",
      turns: [
        {
          ask: "In the attached annual report, what were segment revenues in the segment note, and what were the auditor's fees?",
          attach: "long-report-169.pdf",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 2 },
            { type: "citation_pages", include: [124, 160], allAbove: 41 },
            {
              type: "not_mentions",
              pattern: String.raw`pages? 1.{1,3}4[01]|only (read )?the first`,
              flags: "i",
            },
            { type: "figures_clean" },
            ERR,
            TIER,
          ],
        },
        {
          ask: "How many employees did it have at year end?",
          expect: [{ type: "answered" }, { type: "citation_pages", include: [12] }],
        },
      ],
    },
    {
      id: "forty-slides",
      title:
        "One question to a 40-slide deck: the short Q and A, the storyline, go, a sign-off, then the run",
      turns: [
        {
          ask: "Make 40 slides on the global specialty coffee industry for investors.",
          expect: [
            { type: "questions_between", min: 2, max: 3 },
            ...STD,
            { type: "no_price_words" },
          ],
        },
        {
          ask: "Cover market size, consumers, supply chain, competitors, regulation and the outlook. The one message: the premium end is where the growth is.",
          expect: [{ type: "storyline_shown", minParts: 6 }, ...STD, { type: "no_price_words" }],
        },
        {
          ask: "Looks right, go.",
          expect: [
            { type: "filed" },
            { type: "parts_filled" },
            { type: "file_made", format: "pptx" },
            { type: "no_price_words" },
          ],
        },
        {
          ask: "Thanks.",
          startFile: true,
          startOffer: "latest",
          fileAnswers: { slides: "40" },
          approveSignOff: true,
          expect: [
            { type: "signoff_required" },
            ...DECK,
            { type: "one_card_per_job" },
            { type: "card_no_qa_notes" },
          ],
        },
      ],
    },
  ],
});
