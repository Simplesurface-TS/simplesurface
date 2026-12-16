/**
 * The chat voice (moe-next/voice.ts) and the turn box's claim test (check-claims.ts coveringFact) from fixed fixtures: every moment's call as the host is asked it (its material, token allowance, temperature and time limit), what
 * code makes of fixed replies, and code's checks on fixed phrases. The model call is scripted; no paid call. Taken on
 * the code before its numbers, rules and words moved to the store.
 */
import type { CallOpts, CallResult } from "../../../moe-next/llm.js";
import {
  cleanAck,
  cleanRoundLine,
  cleanSofar,
  needsReflow,
  plainSofar,
  strayName,
  voiceAnswer,
  voiceRound,
  voiceSofar,
  voiceStart,
} from "../../../moe-next/voice.js";
import { coveringFact, type DoneFact, type TurnFacts } from "../../../moe-next/check-claims.js";
import { json } from "./harness.js";

/** Deterministic text of exactly `n` characters, words of `word` and spaces. */
const text = (n: number, word = "word"): string => {
  let s = "";
  while (s.length < n) s += `${word} `;
  return s.slice(0, n);
};
/** A plain sentence of exactly `n` characters, starting with a capital and ending with a full stop. */
const sentence = (n: number): string => `Looking ${text(n - 9, "here")}`.slice(0, n - 1) + ".";

type Seen = {
  model?: string;
  maxTokens: number;
  temperature?: number;
  timeoutMs?: number;
  json?: boolean;
  user: string;
};

/** A scripted call: records what the host was asked, answers `content`. */
function scripted(content: string | ((o: CallOpts) => string), fail?: (o: CallOpts) => boolean) {
  const seen: Seen[] = [];
  const call = async (o: CallOpts): Promise<CallResult> => {
    if (fail?.(o)) throw new Error("host 503");
    const user = o.messages.find((m) => m.role === "user");
    seen.push({
      ...(fail ? { model: o.model } : {}),
      maxTokens: o.maxTokens ?? -1,
      temperature: o.temperature,
      timeoutMs: o.timeoutMs,
      json: o.json,
      user: typeof user?.content === "string" ? user.content : JSON.stringify(user?.content),
    });
    return {
      message: { role: "assistant", content: typeof content === "string" ? content : content(o) },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 1,
      inTok: 1,
      cachedTok: 0,
      outTok: 1,
      thinkTok: 0,
      usd: 0,
    };
  };
  return { seen, call };
}

/** Collects every reason a check gives (the voice's `why`). */
const reasons = () => {
  const all: string[] = [];
  return { all, why: (r: string) => void all.push(r) };
};

const ENV = ["MOE_VOICE", "VOICE_PROVIDER", "GROQ_API_KEY"] as const;

async function withEnv<T>(
  env: Partial<Record<(typeof ENV)[number], string>>,
  fn: () => Promise<T>
) {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

// ─────────────────────────── the voice's line checks ───────────────────────────

const ACK_MATERIAL =
  'WORKSPACE\nFiles: "Supplier RFI.docx". No report yet.\n\nQUESTION\nHow big is the cold chain market in India and China? Use 2024.';

const LINES = [
  "I'll size the cold chain market in India.",
  "Checking what make_file can do here.",
  "Filing it with put_in_report next.",
  "**Sizing** the market now.",
  "Sizing it: # Heading here",
  "- a list line",
  "Looking at Chinese suppliers first.",
  "Checking the BWP numbers.",
  "Checking the EU numbers.",
  "Sizing the 45% share of India.",
  "Sizing the 2024 market in India.",
  "Reading Supplier RFI.docx now.",
  sentence(150),
  sentence(160),
  sentence(161),
  sentence(200),
  sentence(201),
  sentence(260),
  sentence(300),
  sentence(301),
  sentence(330),
  '"Looking at this."',
  "<think>hidden</think>Looking at the market.",
  "",
];

function composeLines(): Record<string, string> {
  const rows = LINES.map((line) => {
    const ack = reasons();
    const round = reasons();
    const sofar = reasons();
    return {
      line,
      ack: cleanAck(line, ACK_MATERIAL, ack.why, ["Supplier RFI.docx", "Pod prices.xlsx"]),
      ackWhy: ack.all,
      round: cleanRoundLine(line, ACK_MATERIAL, round.why, {
        titles: ["Supplier RFI.docx", "Pod prices.xlsx"],
        given: "search: cold chain India",
      }),
      roundWhy: round.all,
      sofar: cleanSofar(line, ACK_MATERIAL, sofar.why),
      sofarWhy: sofar.all,
    };
  });
  const names = [
    ["Looking at Chinese suppliers.", "China"],
    ["Looking at Chinese suppliers.", "Chin"],
    ["Then Europe and Asia.", "European and asian markets"],
    ["Then Europe and Asia.", "Eur"],
    ["Checking the BWP numbers.", ""],
    ["Checking the Rs figures.", ""],
    ["Checking the EU and the UAE.", ""],
    ["Reading Vaillant and Bosch.", "vaillant only"],
    ["Reading Vaillant and Bosch.", "vail bosc"],
    ["Then India. Then Indonesia.", "india"],
  ].map(([line, given]) => ({ line, given, stray: strayName(line!, given!) }));
  return {
    "lines.txt": json({
      rows,
      names,
    }),
  };
}

// ─────────────────────────── the code lines ───────────────────────────

function composeCodeLines(): Record<string, string> {
  const runs = [
    { searches: 0, reads: 0 },
    { searches: 1, reads: 0 },
    { searches: 2, reads: 1 },
    { searches: 0, reads: 3 },
    { searches: 7, reads: 12 },
    { searches: 3, reads: 2 },
  ];
  const para = (n: number) => `${text(n - 1, "plain")}.`;
  const reflow = [
    ["short and fine", "Sales rose in 2024. China grew."],
    ["run-on", "Sales rose.China grew."],
    ["paragraph 900", para(900)],
    ["paragraph 901", para(901)],
    ["paragraph 1000", para(1_000)],
    ["list item 901", `Intro.\n\n- ${para(899)}`],
    ["list item 902", `Intro.\n\n- ${para(900)}`],
    ["two lines 950", `${para(470)}\n${para(479)}`],
  ].map(([name, md]) => ({ name, needsReflow: needsReflow(md!) }));
  return {
    "code-lines.txt": json({
      plainSofar: runs.map((r) => [r, plainSofar(r)]),
      reflow,
    }),
  };
}

// ─────────────────────────── each moment's call ───────────────────────────

const QUESTION = `How big is the cold chain market in India? ${text(1_400, "india")}`;
const SUMMARY = `Files: "Supplier RFI.docx". ${text(1_600, "file")}`;

async function composeCalls(): Promise<Record<string, string>> {
  return withEnv({}, async () => {
    const out: Record<string, unknown> = {};

    const ack = scripted("Looking at the cold chain market in India.");
    const started = await voiceStart({
      question: QUESTION,
      summary: SUMMARY,
      files: ["Supplier RFI.docx"],
      call: ack.call,
    });
    const ackOff = scripted("Checking make_file first.");
    const startedOff = await voiceStart({ question: "Hi", summary: "", call: ackOff.call });
    out.start = { seen: ack.seen, result: started.ack, dropped: startedOff.dropped ?? null };

    const round = scripted(sentence(161));
    const rounded = await voiceRound({
      question: QUESTION,
      calls: [
        { name: "search", args: { query: text(420, "cold chain") } },
        { name: "read", args: { url: "https://example.com/report" } },
      ],
      titles: [text(240, "Title"), "Short title"],
      recent: ["one", "two", "three", "four"],
      files: [],
      call: round.call,
    });
    out.round = { seen: round.seen, result: rounded.line, dropped: rounded.dropped ?? null };

    const facts = Array.from({ length: 50 }, (_, i) =>
      i % 7 === 0
        ? `search: query "${text(260, `q${i}`)}"; results 6`
        : i % 3 === 0
          ? `read: Page ${i}`
          : `worked out: ${i} * 2 = ${i * 2}`
    );
    const sofar = scripted('{"line":"Searched and read pages so far.","used":["f1","f2"]}');
    const sofared = await voiceSofar({
      question: QUESTION,
      facts,
      sources: 7,
      call: sofar.call,
    });
    out.sofar = { seen: sofar.seen, result: sofared };

    const broken = `Sales rose.China grew. ${text(1_800, "sales")}.`;
    const answer = scripted((o) => {
      const md = String(o.messages[1]!.content).replace(/^MOMENT: answer\n\n/, "");
      return md.replace("rose.China", "rose. China");
    });
    const reflowed = await voiceAnswer({ markdown: broken, call: answer.call });
    const wall = scripted("unchanged");
    const walled = await voiceAnswer({ markdown: text(30_000, "wall"), call: wall.call });
    out.answer = {
      seen: [...answer.seen, ...wall.seen].map((s) => ({ ...s, user: s.user.length })),
      result: reflowed,
      wall: { text: walled.text, reason: walled.reason },
    };

    return { "calls.txt": json(out) };
  });
}

// ─────────────────────────── the check's claims ───────────────────────────

/** A fact set as the turn box's claim test reads it: each typed fact with its line. */
const facts = (done: DoneFact[]): TurnFacts => ({ lines: done.map((d) => d.line), done });

/** The claim test's fact sets: a filing, an open or offered card, a report, blocks and pictures (check-claims.ts). */
const FACTS = {
  filedParagraph: facts([
    {
      of: "filing",
      line: "filed a paragraph in 2 · Market",
      shapes: new Set(["text"]),
      parts: ["2"],
    },
    { of: "report", line: 'report: the simpledoc "Heat pumps", 4 parts' },
  ]),
  // C4b: a workbook card still open covers an ask for one (a workbook made on an earlier turn no longer does).
  openWorkbook: facts([
    { of: "file", line: 'open card: XLSX workbook "Pod prices"', format: "xlsx" },
  ]),
  offeredSlides: facts([
    { of: "file", line: "make_file: offered slides (6)", format: "pptx" },
    { of: "report", line: 'report: the simpledoc "Heat pumps", 4 parts' },
  ]),
  madeThisTurn: facts([
    {
      of: "filing",
      line: "filed a table and a list in 3 · Prices; new part 4 · Outlook",
      shapes: new Set(["table", "list", "parts"]),
      parts: ["3", "4"],
    },
    { of: "file", line: "make_file: offered DOCX file", format: "docx" },
    { of: "report_made", line: 'report: the simpledoc "Cold chain", made this turn' },
    { of: "report", line: 'report: the simpledoc "Cold chain", made this turn' },
  ]),
  filedText: facts([
    {
      of: "filing",
      line: "filed text in 1 · Intro",
      shapes: new Set(["text", "parts"]),
      parts: ["1"],
    },
  ]),
  // The canvas and pictures (H1): a table placed and a picture drawn onto the canvas; and a filed table, which never
  // stands in for one on the canvas.
  onCanvas: facts([
    { of: "canvas", line: "place_on_canvas ×1", kinds: ["table"] },
    { of: "canvas", line: "generate_image ×1", kinds: ["image"] },
    { of: "image", line: "generate_image ×1", onCanvas: true },
  ]),
  canvasRefused: facts([
    { of: "filing", line: "filed a table in 2 · Market", shapes: new Set(["table"]), parts: ["2"] },
  ]),
  // Edit walk, 4 Nov: a change card offered covers a change asked of the deck, never a new deck.
  changeCard: facts([
    { of: "deck_change", line: 'make_file: offered a change to the deck "Cold chain"' },
  ]),
  nothing: facts([]),
};

const ITEMS = [
  "the spreadsheet",
  "an excel model",
  "the workbook",
  "the slides deck",
  "a powerpoint",
  "the presentation",
  "a word document",
  "the docx",
  "add a table to the report",
  "add the rows",
  "a summary paragraph",
  "the text in part 2",
  "a sentence in section 1",
  "a bullet list",
  "a bullet list in the report",
  "the contents outline",
  "the headings",
  "a new part",
  "share the report",
  "put the report in the workspace",
  "update the report",
  "file it in the report",
  "the report",
  "report file",
  "the report itself",
  "a new document",
  "a simple doc",
  "report the size",
  "section 3 of the report",
  "part 3",
  "the outline in part 3",
  "added to the report",
  "a chart",
  "the table on the canvas",
  "put it on the canvas",
  "the cover image",
  "the image on the canvas",
  "slide 2 takeaway line not changed",
  "add one more slide to the deck",
  "make me a deck",
];

function composeClaims(): Record<string, string> {
  const covering = ITEMS.map((item) => ({
    item,
    ...Object.fromEntries(
      Object.entries(FACTS).map(([name, facts]) => [name, coveringFact(item, facts)])
    ),
  }));
  return {
    "claims.txt": json({ covering }),
  };
}

export async function composeVoice(): Promise<Record<string, string>> {
  return {
    ...composeLines(),
    ...composeCodeLines(),
    ...(await composeCalls()),
    ...composeClaims(),
  };
}
